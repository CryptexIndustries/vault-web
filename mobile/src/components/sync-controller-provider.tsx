import {
    createContext,
    useContext,
    useEffect,
    useRef,
    useState,
    type ReactNode,
} from "react";
import { useAtomValue } from "jotai";
import { AppState } from "react-native";
import NetInfo from "@react-native-community/netinfo";
import AsyncStorage from "@react-native-async-storage/async-storage";
import type {
    SyncConnectionController,
    SyncQueueResult,
} from "@cryptex-industries/vault-core/synchronization";
import {
    SignalingStatus,
    SyncConnectionControllerEventType,
    WebRTCMessageEventType,
    WebRTCStatus,
    type SCCEvent,
    type SignalingEventData,
} from "@cryptex-industries/vault-core/synchronization-utils";
import { watchSyncRecords } from "@cryptex-industries/vault-core/sync-operations";
import { Vault } from "@cryptex-industries/vault-core/vault-utils/vault";
import { ONLINE_SERVICES_SELECTION_ID } from "@cryptex-industries/vault-core/consts";
import { createSyncConnectionController } from "@/components/sync-controller";
import {
    getUnlockedVault,
    onlineServicesStore,
    onlineServicesDataAtom,
    linkedDevicesAtom,
    vaultStore,
    unlockedVaultAtom,
} from "@/utils/atoms";
import {
    ensureFreshOnlineServicesSession,
    syncOnlineServicesRemoteConfiguration,
} from "@/app_lib/auth-session";
import { managedBackupCoordinator } from "@/app_lib/managed-backup-coordinator";
import { backupDestinationScheduler } from "@/app_lib/backup-destinations";
import { isCloudServicesEnabled } from "@/utils/online-services-api-url";
import { getVaultSessionGeneration } from "@/utils/vault-session";
import { onlineServicesLog } from "@/utils/logging";
import {
    isAutoLockDue,
    subscribeVaultTimeoutChanges,
    vaultTimeoutRemainingMs,
} from "@/utils/session-timeout";
import { vaultLockStateAtom } from "@/utils/vault-lock";
import { registerActiveSyncController } from "@/utils/active-sync-controllers";

export const AUTO_CONNECT_KEY = "cryptex:auto-connect-sync";
export type DeviceConnectionStatus = {
    signalingServerStatus: SignalingStatus;
    webRTCStatus: WebRTCStatus;
    lastSync: Date | null;
};
type SyncQueueState = {
    active: boolean;
    all: boolean;
    total: number;
    done: number;
    stopRequested: boolean;
    results: Record<string, SyncQueueResult>;
};

type SyncRuntime = {
    controller: SyncConnectionController;
    connectionStatuses: Record<string, DeviceConnectionStatus>;
    connectedDeviceCount: number;
    syncQueue: SyncQueueState;
    runSyncQueue: (deviceIds: string[], all?: boolean) => Promise<void>;
    stopSyncQueue: () => void;
};

const SyncControllerContext = createContext<SyncRuntime | null>(null);

/** One foreground lifecycle owns auth, backups, and automatic peer connections. */
export function SyncControllerProvider({ children }: { children: ReactNode }) {
    const [controller] = useState(createSyncConnectionController);
    const devices = useAtomValue(linkedDevicesAtom);
    const manualSyncActiveDevices = useRef(new Set<string>());
    const syncTimeoutIDs = useRef(
        new Map<string, ReturnType<typeof setTimeout>>(),
    );
    const [connectionStatuses, setConnectionStatuses] = useState<
        Record<string, DeviceConnectionStatus>
    >({});
    const [syncQueue, setSyncQueue] = useState<SyncQueueState>({
        active: false,
        all: false,
        total: 0,
        done: 0,
        stopRequested: false,
        results: {},
    });
    const queueActive = useRef(false);
    const queueStopRequested = useRef(false);

    useEffect(() => {
        const timeoutIDs = syncTimeoutIDs.current;
        const signalingHandlerIDs: Array<{
            serverID: string;
            handlerID: string;
        }> = [];

        setConnectionStatuses((previous) => {
            const next: Record<string, DeviceConnectionStatus> = {};
            for (const device of devices) {
                next[device.ID] = {
                    // Reconcile from the controller itself. A link merge can
                    // add the device after its first connection event fired.
                    signalingServerStatus: controller.getSignalingStatus(
                        device.SignalingServerID,
                    ),
                    webRTCStatus: controller.getWebRTCStatus(device.ID),
                    lastSync: device.LastSync
                        ? new Date(device.LastSync)
                        : (previous[device.ID]?.lastSync ?? null),
                };
            }
            return next;
        });

        for (const device of devices) {
            const mergeStatus = (partial: Partial<DeviceConnectionStatus>) => {
                setConnectionStatuses((previous) => ({
                    ...previous,
                    [device.ID]: {
                        signalingServerStatus:
                            previous[device.ID]?.signalingServerStatus ??
                            controller.getSignalingStatus(
                                device.SignalingServerID,
                            ),
                        webRTCStatus:
                            previous[device.ID]?.webRTCStatus ??
                            controller.getWebRTCStatus(device.ID),
                        lastSync:
                            previous[device.ID]?.lastSync ??
                            (device.LastSync
                                ? new Date(device.LastSync)
                                : null),
                        ...partial,
                    },
                }));
            };
            const signalingHandler = (event: SCCEvent<SignalingEventData>) => {
                mergeStatus({
                    signalingServerStatus: event.data.connectionState,
                });
            };
            const handlerID = controller.registerSyncSignalingHandler(
                device.SignalingServerID,
                signalingHandler,
            );
            if (handlerID) {
                signalingHandlerIDs.push({
                    serverID: device.SignalingServerID,
                    handlerID,
                });
            }

            controller.registerSyncWebRTCHandler(device.ID, (event) => {
                if (
                    event.type ===
                    SyncConnectionControllerEventType.ConnectionStatus
                ) {
                    mergeStatus({ webRTCStatus: event.connectionState });
                    const currentTimeout = timeoutIDs.get(device.ID);
                    if (currentTimeout) clearTimeout(currentTimeout);
                    if (
                        device.SyncTimeout &&
                        event.connectionState === WebRTCStatus.Connected &&
                        !manualSyncActiveDevices.current.has(device.ID)
                    ) {
                        timeoutIDs.set(
                            device.ID,
                            setTimeout(
                                () => void controller.disconnectDevice(device),
                                Math.abs(device.SyncTimeoutPeriod || 30) * 1000,
                            ),
                        );
                    }
                } else if (
                    event.type ===
                        SyncConnectionControllerEventType.SynchronizationMessage &&
                    event.event === WebRTCMessageEventType.Synchronized
                ) {
                    mergeStatus({ lastSync: new Date() });
                    if (!queueActive.current) {
                        setSyncQueue((current) => {
                            if (
                                current.all ||
                                current.results[device.ID] !== "Failed"
                            )
                                return current;
                            return {
                                ...current,
                                results: {
                                    ...current.results,
                                    [device.ID]: "Synced",
                                },
                            };
                        });
                    }
                }
            });
        }

        return () => {
            for (const { serverID, handlerID } of signalingHandlerIDs) {
                controller.removeSyncSignalingHandler(serverID, handlerID);
            }
            for (const device of devices) {
                controller.removeSyncWebRTCHandler(device.ID);
            }
            timeoutIDs.forEach(clearTimeout);
            timeoutIDs.clear();
        };
    }, [controller, devices]);
    useEffect(() => {
        const unregisterController = registerActiveSyncController(controller);
        const generation = getVaultSessionGeneration();
        let stopped = false;
        let running = false;
        let reachable = false;
        let configuredDevice: string | undefined;
        let sessionPauseTimer: ReturnType<typeof setTimeout> | null = null;
        const pauseConnections = () => {
            queueStopRequested.current = true;
            controller.pauseConnections();
            managedBackupCoordinator.stop();
            // Upload now in case JS is suspended next. Unlike managed backup,
            // the scheduler keeps running so a later lock can flush again.
            void backupDestinationScheduler.flushBeforeLock();
            configuredDevice = undefined;
        };
        const scheduleSessionPause = () => {
            if (sessionPauseTimer != null) clearTimeout(sessionPauseTimer);
            sessionPauseTimer = null;
            const remaining = vaultTimeoutRemainingMs();
            if (remaining == null) return;
            sessionPauseTimer = setTimeout(() => {
                sessionPauseTimer = null;
                if (isAutoLockDue()) pauseConnections();
                else scheduleSessionPause();
            }, remaining);
        };
        const active = () =>
            !stopped &&
            generation === getVaultSessionGeneration() &&
            AppState.currentState === "active" &&
            vaultStore.get(vaultLockStateAtom) === "idle" &&
            !isAutoLockDue() &&
            reachable;

        const reconcile = async () => {
            if (running || !active()) return;
            running = true;
            try {
                const vault = getUnlockedVault();
                if (
                    isCloudServicesEnabled() &&
                    Vault.isOnlineServicesBound(vault)
                ) {
                    await ensureFreshOnlineServicesSession();
                    if (!active()) return;
                    const session = onlineServicesStore.get(
                        onlineServicesDataAtom,
                    );
                    if (
                        !session?.sessionToken ||
                        session.deviceId !== vault.OnlineServices.DeviceId ||
                        (session.sessionExpiresAt ?? 0) <= Date.now()
                    ) {
                        managedBackupCoordinator.stop();
                        configuredDevice = undefined;
                        for (const device of vault.LinkedDevices.Devices) {
                            if (!active()) return;
                            if (
                                device.SignalingServerID ===
                                ONLINE_SERVICES_SELECTION_ID
                            ) {
                                await controller.disconnectDevice(device);
                            }
                        }
                        return;
                    }
                    if (configuredDevice !== session.deviceId) {
                        await syncOnlineServicesRemoteConfiguration();
                        if (!active()) return;
                        await managedBackupCoordinator.start();
                        if (!active()) return;
                        configuredDevice = session.deviceId;
                    }
                } else {
                    configuredDevice = undefined;
                    managedBackupCoordinator.stop();
                }
                const connectAll =
                    (await AsyncStorage.getItem(AUTO_CONNECT_KEY)) === "1";
                if (!active()) return;
                const devices = getUnlockedVault().LinkedDevices.Devices.filter(
                    (device) => connectAll || device.AutoConnect,
                );
                for (const device of devices) {
                    if (!active()) return;
                    await controller.connectDevice(device.ID);
                }
            } catch {
                onlineServicesLog.warn(
                    "Online Services reconnect deferred; retrying when available",
                );
            } finally {
                running = false;
            }
        };
        controller.init();
        const unsubscribeLock = vaultStore.sub(vaultLockStateAtom, () => {
            if (vaultStore.get(vaultLockStateAtom) === "locking")
                controller.pauseConnections();
        });
        const unsubscribeRecords = vaultStore.sub(
            unlockedVaultAtom,
            watchSyncRecords(
                () => vaultStore.get(unlockedVaultAtom),
                () => controller.recordsChanged(),
            ),
        );
        void backupDestinationScheduler.start();
        scheduleSessionPause();
        const timeoutSubscription =
            subscribeVaultTimeoutChanges(scheduleSessionPause);
        const networkSubscription = NetInfo.addEventListener((state) => {
            // Internet reachability probes need not succeed for LAN-only servers.
            reachable = state.isConnected === true;
            if (reachable) void reconcile();
        });
        const appSubscription = AppState.addEventListener("change", (state) => {
            if (state !== "active") {
                // No peer may retain a live sync channel while JS is suspended.
                pauseConnections();
                return;
            }
            if (!isAutoLockDue()) {
                controller.init();
                void backupDestinationScheduler.start();
                void reconcile();
            } else {
                pauseConnections();
            }
        });
        const authSubscription = onlineServicesStore.sub(
            onlineServicesDataAtom,
            () => void reconcile(),
        );
        const interval = setInterval(() => void reconcile(), 30_000);
        return () => {
            stopped = true;
            queueStopRequested.current = true;
            networkSubscription();
            appSubscription.remove();
            authSubscription();
            timeoutSubscription();
            if (sessionPauseTimer != null) clearTimeout(sessionPauseTimer);
            clearInterval(interval);
            unsubscribeLock();
            unsubscribeRecords();
            unregisterController();
            managedBackupCoordinator.stop();
            backupDestinationScheduler.stop();
        };
    }, [controller]);

    const setManualSyncActive = (deviceId: string, active: boolean) => {
        clearTimeout(syncTimeoutIDs.current.get(deviceId));
        syncTimeoutIDs.current.delete(deviceId);
        if (active) {
            manualSyncActiveDevices.current.add(deviceId);
            return;
        }

        manualSyncActiveDevices.current.delete(deviceId);
        const device = devices.find((candidate) => candidate.ID === deviceId);
        if (
            device?.SyncTimeout &&
            controller.getWebRTCStatus(deviceId) === WebRTCStatus.Connected
        ) {
            syncTimeoutIDs.current.set(
                deviceId,
                setTimeout(
                    () => void controller.disconnectDevice(device),
                    Math.abs(device.SyncTimeoutPeriod || 30) * 1000,
                ),
            );
        }
    };

    const runSyncQueue = async (requestedIds: string[], all = false) => {
        const deviceIds = [...new Set(requestedIds)];
        if (
            queueActive.current ||
            deviceIds.length === 0 ||
            AppState.currentState !== "active" ||
            isAutoLockDue()
        )
            return;
        queueActive.current = true;
        queueStopRequested.current = false;
        setSyncQueue((current) => {
            const results: SyncQueueState["results"] =
                all || current.all ? {} : { ...current.results };
            for (const id of deviceIds) results[id] = "Queued";
            return {
                active: true,
                all,
                total: deviceIds.length,
                done: 0,
                stopRequested: false,
                results,
            };
        });
        for (const id of deviceIds) setManualSyncActive(id, true);
        try {
            await controller.syncConnected(deviceIds, {
                all,
                stopped: () =>
                    queueStopRequested.current ||
                    AppState.currentState !== "active" ||
                    isAutoLockDue(),
                progress: (id, status) =>
                    setSyncQueue((current) => {
                        const results = { ...current.results, [id]: status };
                        const done = deviceIds.filter(
                            (deviceId) =>
                                results[deviceId] === "Synced" ||
                                results[deviceId] === "Failed",
                        ).length;
                        return { ...current, results, done };
                    }),
            });
        } finally {
            for (const id of deviceIds) setManualSyncActive(id, false);
            queueActive.current = false;
            setSyncQueue((current) => {
                const results = { ...current.results };
                for (const id of deviceIds) {
                    if (results[id] === "Queued") delete results[id];
                }
                return {
                    ...current,
                    active: false,
                    total: current.done,
                    stopRequested: false,
                    results,
                };
            });
        }
    };

    const stopSyncQueue = () => {
        if (!queueActive.current) return;
        queueStopRequested.current = true;
        setSyncQueue((current) => ({
            ...current,
            total: Math.min(current.total, current.done + 1),
            stopRequested: true,
        }));
    };

    const value: SyncRuntime = {
        controller,
        connectionStatuses,
        connectedDeviceCount: devices.filter(
            (device) =>
                connectionStatuses[device.ID]?.webRTCStatus ===
                WebRTCStatus.Connected,
        ).length,
        syncQueue,
        runSyncQueue,
        stopSyncQueue,
    };

    return (
        <SyncControllerContext.Provider value={value}>
            {children}
        </SyncControllerContext.Provider>
    );
}

export function useSyncRuntime(): SyncRuntime {
    const runtime = useContext(SyncControllerContext);
    if (!runtime) throw new Error("Sync runtime is outside unlocked shell");
    return runtime;
}

/** Lock UI also appears on top-level routes outside the unlocked shell. */
export function useOptionalSyncRuntime(): SyncRuntime | null {
    return useContext(SyncControllerContext);
}
