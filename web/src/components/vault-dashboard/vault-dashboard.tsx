import {
    establishPremiumSession,
    isOnlineServicesSessionIdentityTransitionActive,
    syncOnlineServicesRemoteConfiguration,
} from "@/app_lib/auth-session";
import { isDeviceKeyOutdatedError } from "@/app_lib/online-services-session/protocol";
import { hasMlDsaSeed } from "@cryptex-industries/vault-core/vault-utils/device-signing-key";
import {
    LinkedDevice,
    LinkedDevices,
    STUNServerConfiguration,
    SignalingServerConfiguration,
    TURNServerConfiguration,
    Vault,
    VaultCredential,
    calculateTOTP,
    createCredential,
    createDirectory,
    Directory,
    deleteDirectory,
    deleteCredential,
    moveCredentialsToDirectory,
    updateCredentialFromForm,
    updateDirectory,
} from "@cryptex-industries/vault-core/vault-utils/vault";
import type { CredentialFormSchemaType } from "@cryptex-industries/vault-core/vault-utils/vault";
import { ItemType } from "@cryptex-industries/vault-core/proto";
import { sshPublicKeyLine } from "@cryptex-industries/vault-core/vault-utils/ssh-key-info";
import { LogInspectorDialog } from "@/components/dialog/log-inspector";
import {
    WarningDialog,
    type WarningDialogShowFn,
} from "@/components/dialog/warning";
import { Button } from "@/components/ui/button";
import { PasswordGeneratorDialog } from "@/components/ui/password-generator";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import {
    linkedDevicesAtom,
    onlineServicesAuthConnectionStatusAtom,
    onlineServicesAuthenticationStatus,
    onlineServicesDataAtom,
    onlineServicesStore,
    setOnlineServicesData,
    unlockedVaultAtom,
    unlockedVaultMetadataAtom,
    unlockedVaultWriteOnlyAtom,
    vaultCredentialsAtom,
} from "@/utils/atoms";
import { copySecretToClipboard, copyToClipboard } from "@/utils/clipboard";
import { normalizeCredentialUrl } from "@/utils/credential-url";
import {
    onlineServicesLog,
    signalingLog,
    vaultLog,
    webrtcLog,
} from "@/utils/logging";
import { MISSING_VAULT_SECRET_ERROR } from "@/utils/vault-session";
import { persistVaultMutation } from "@/utils/vault-mutations";
import {
    useVaultAutoLock,
    type VaultAutoLockReason,
    vaultAutoLockTimeoutAtom,
} from "@/utils/vault-auto-lock";
import { lockUnlockedVault } from "@/utils/vault-lock";
import { unlockedTab } from "@/app_lib/unlocked-tab";
import { isCloudServicesEnabled } from "@/utils/online-services-api-url";
import { useAtomValue, useSetAtom } from "jotai/react";
import { Menu } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import type { SyncConnectionController } from "@cryptex-industries/vault-core/synchronization";
import type { VaultWriteKind } from "@cryptex-industries/vault-core/vault-utils/vault-write-coordinator";
import { AccountDialog } from "./account-dialog";
import { CredentialDetail } from "./credential-detail";
import {
    ShareDialog,
    type ShareDialogTarget,
} from "@/components/share/share-dialog";
import { SharedLinksView } from "@/components/share/shared-links-view";
import { useWebShareBackend } from "@/app_lib/share-links";
import { CredentialsList, SSH_KEYS_FILTER } from "./credentials-list";
import {
    DeviceSidebar,
    DeviceConfigurationDialog,
    type DeviceConfigurationDraft,
    type DeviceConnectionStatus,
} from "./device-sidebar";
import { EditDrawer } from "./edit-drawer";
import { SecurityReport } from "./security-report";
import { useSecurityAnalysis } from "./use-security-analysis";
import { KeyboardShortcutsDialog } from "./keyboard-shortcuts-dialog";
import {
    SendLinkRequestDialog,
    ReceiveLinkRequestDialog,
    type VaultSignalingConfig,
    type VaultSignalingSaveMessages,
} from "./link";
import { getDeviceConnectionDisplay } from "./device-status";
import { useDeviceActions } from "./use-device-actions";
import { trpcReact } from "@/utils/trpc";
import type { DeviceControls } from "./device-controls";
import {
    shouldAutoReconnectAfterWebRTCStatus,
    useSyncConnectionController,
} from "./sync-controller";
import { VaultSettingsView } from "./vault-settings-view";
import { VaultMigrationNoticeDialog } from "./vault-migration-notice-dialog";
import { BackupView } from "./backup-view";
import { managedBackupCoordinator } from "@/app_lib/managed-backup-coordinator";
import {
    VAULT_SECURITY_BACKUP_EVENT,
    type VaultSecurityBackupEventDetail,
} from "@/app_lib/managed-backup-hooks";
import { backupDestinationScheduler } from "@/app_lib/backup-destinations";
import { stopBackupDestinations } from "@/app_lib/backup-destination-hooks";
import {
    type SCCEvent,
    type SignalingEventData,
    SignalingStatus,
    SyncConnectionControllerEventType,
    type WebRTCEventDataPayload,
    WebRTCMessageEventType,
    WebRTCStatus,
} from "@cryptex-industries/vault-core/synchronization-utils";
import { useOnlineServicesData } from "@/app_lib/use-online-services-data";
import { askForNotificationPermission } from "@/app_lib/agent/browser-agent-host";
import { AgentHostProvider } from "@/components/agents/agent-host-context";
import { AgentRelaySettingsDialog } from "@/components/agents/agent-relay-settings-dialog";
import { AgentView } from "@/components/agents/agent-view";
import { ConnectAgentDialog } from "@/components/agents/connect-agent-dialog";
import {
    consumePurchasePlanUrl,
    type PurchasePlan,
} from "@/utils/purchase-onboarding";

const DESKTOP_BREAKPOINT = 1024; // lg breakpoint

type DashboardView =
    | "credentials"
    | "security-report"
    | "shared-links"
    | "agent"
    | "backups"
    | "vault-settings";

const SCREEN_TITLES: Partial<Record<DashboardView, string>> = {
    "security-report": "Security Report",
    "shared-links": "Shared Links",
    agent: "Connected Agent",
    backups: "Backup Center",
    "vault-settings": "Vault Settings",
};

function getDeviceLastSyncDate(device: LinkedDevice): Date | null {
    return device.LastSync ? new Date(device.LastSync) : null;
}

function getDeviceConnectionStatus(
    device: LinkedDevice,
    syncConnectionController: SyncConnectionController,
): DeviceConnectionStatus {
    return {
        signalingServerStatus: syncConnectionController.getSignalingStatus(
            device.SignalingServerID,
        ),
        webRTCStatus: syncConnectionController.getWebRTCStatus(device.ID),
        lastSync: getDeviceLastSyncDate(device),
    };
}

function buildDeviceConnectionStatuses(
    devices: LinkedDevice[],
    syncConnectionController: SyncConnectionController,
    previousStatuses: Record<string, DeviceConnectionStatus> = {},
) {
    return devices.reduce<Record<string, DeviceConnectionStatus>>(
        (statuses, device) => {
            const previousStatus = previousStatuses[device.ID];
            statuses[device.ID] = {
                signalingServerStatus:
                    previousStatus?.signalingServerStatus ??
                    syncConnectionController.getSignalingStatus(
                        device.SignalingServerID,
                    ),
                webRTCStatus:
                    previousStatus?.webRTCStatus ??
                    syncConnectionController.getWebRTCStatus(device.ID),
                lastSync:
                    getDeviceLastSyncDate(device) ??
                    previousStatus?.lastSync ??
                    null,
            };
            return statuses;
        },
        {},
    );
}

function useDeviceConnectionLifecycle(
    devices: LinkedDevice[],
    syncConnectionController: SyncConnectionController,
) {
    const [deviceConnectionStatuses, setDeviceConnectionStatuses] = useState<
        Record<string, DeviceConnectionStatus>
    >(() => buildDeviceConnectionStatuses(devices, syncConnectionController));

    useEffect(() => {
        setDeviceConnectionStatuses((previousStatuses) =>
            buildDeviceConnectionStatuses(
                devices,
                syncConnectionController,
                previousStatuses,
            ),
        );
    }, [devices, syncConnectionController]);

    useEffect(() => {
        const timeoutIDs: ReturnType<typeof setTimeout>[] = [];
        const signalingHandlerIDs: Array<{
            serverID: string;
            handlerID: string;
        }> = [];

        const mergeDeviceConnectionStatus = (
            device: LinkedDevice,
            status: Partial<DeviceConnectionStatus>,
        ) => {
            setDeviceConnectionStatuses((previousStatuses) => ({
                ...previousStatuses,
                [device.ID]: {
                    ...(previousStatuses[device.ID] ??
                        getDeviceConnectionStatus(
                            device,
                            syncConnectionController,
                        )),
                    ...status,
                },
            }));
        };

        devices.forEach((device) => {
            const syncSignalingEventHandler = (
                event: SCCEvent<SignalingEventData>,
            ) => {
                signalingLog.debug("Received sync signaling event", {
                    deviceId: device.ID,
                    deviceName: device.Name,
                    signalingServerId: device.SignalingServerID,
                    eventType: SyncConnectionControllerEventType[event.type],
                    status: SignalingStatus[event.data.connectionState],
                });
                mergeDeviceConnectionStatus(device, {
                    signalingServerStatus: event.data.connectionState,
                });

                const currentWebRTCStatus =
                    syncConnectionController.getWebRTCStatus(device.ID);
                const webRTCConnectedOrConnecting =
                    currentWebRTCStatus === WebRTCStatus.Connected ||
                    currentWebRTCStatus === WebRTCStatus.Connecting;

                if (
                    device.AutoConnect &&
                    event.data.connectionState === SignalingStatus.Connected &&
                    webRTCConnectedOrConnecting
                ) {
                    void syncConnectionController.connectDevice(device.ID);
                }
            };

            const syncWebRTCEventHandler = (event: WebRTCEventDataPayload) => {
                webrtcLog.debug("Received sync WebRTC event", {
                    deviceId: device.ID,
                    deviceName: device.Name,
                    eventType: SyncConnectionControllerEventType[event.type],
                    status:
                        event.type ===
                        SyncConnectionControllerEventType.ConnectionStatus
                            ? WebRTCStatus[event.connectionState]
                            : undefined,
                    messageEvent:
                        event.type ===
                        SyncConnectionControllerEventType.SynchronizationMessage
                            ? WebRTCMessageEventType[event.event]
                            : undefined,
                });

                if (
                    event.type ===
                        SyncConnectionControllerEventType.SynchronizationMessage &&
                    event.event === WebRTCMessageEventType.Synchronized
                ) {
                    device.LastSync = new Date().toISOString();
                    mergeDeviceConnectionStatus(device, {
                        lastSync: getDeviceLastSyncDate(device),
                    });
                }

                if (
                    event.type ===
                        SyncConnectionControllerEventType.SynchronizationMessage &&
                    event.event === WebRTCMessageEventType.Error
                ) {
                    // TODO: Surface synchronization errors in the sidebar status.
                }

                if (
                    event.type ===
                    SyncConnectionControllerEventType.ConnectionStatus
                ) {
                    mergeDeviceConnectionStatus(device, {
                        webRTCStatus: event.connectionState,
                    });

                    if (
                        device.SyncTimeout &&
                        event.connectionState === WebRTCStatus.Connected
                    ) {
                        const period =
                            Math.abs(device.SyncTimeoutPeriod) * 1000;
                        webrtcLog.debug("Sync timeout scheduled", {
                            deviceId: device.ID,
                            deviceName: device.Name,
                            timeoutMs: period,
                        });
                        const timeoutID = setTimeout(() => {
                            void syncConnectionController.disconnectDevice(
                                device,
                            );
                            webrtcLog.info(
                                "Sync timeout expired, disconnecting device",
                                {
                                    deviceId: device.ID,
                                    deviceName: device.Name,
                                    timeoutMs: period,
                                },
                            );
                        }, period);
                        timeoutIDs.push(timeoutID);
                    } else if (
                        shouldAutoReconnectAfterWebRTCStatus(
                            device,
                            event.connectionState,
                        )
                    ) {
                        void syncConnectionController.disconnectDevice(device);
                        void syncConnectionController.connectDevice(device.ID);
                    }
                }
            };

            const handlerID =
                syncConnectionController.registerSyncSignalingHandler(
                    device.SignalingServerID,
                    syncSignalingEventHandler,
                );

            if (!handlerID) {
                signalingLog.error(
                    "Failed to register sync signaling handler",
                    {
                        deviceId: device.ID,
                        deviceName: device.Name,
                        signalingServerId: device.SignalingServerID,
                    },
                );
                return;
            }

            signalingHandlerIDs.push({
                serverID: device.SignalingServerID,
                handlerID,
            });

            syncConnectionController.registerSyncWebRTCHandler(
                device.ID,
                syncWebRTCEventHandler,
            );

            if (device.AutoConnect) {
                void syncConnectionController.connectDevice(device.ID);
            }
        });

        const lastSyncRefreshIntervalID = setInterval(() => {
            setDeviceConnectionStatuses((previousStatuses) =>
                buildDeviceConnectionStatuses(
                    devices,
                    syncConnectionController,
                    previousStatuses,
                ),
            );
        }, 60000);

        return () => {
            signalingHandlerIDs.forEach(({ serverID, handlerID }) => {
                syncConnectionController.removeSyncSignalingHandler(
                    serverID,
                    handlerID,
                );
            });

            devices.forEach((device) => {
                syncConnectionController.removeSyncWebRTCHandler(device.ID);
                void syncConnectionController.disconnectDevice(device);
            });

            timeoutIDs.forEach(clearTimeout);
            clearInterval(lastSyncRefreshIntervalID);
        };
    }, [devices, syncConnectionController]);

    return deviceConnectionStatuses;
}

function useIsDesktop() {
    const [isDesktop, setIsDesktop] = useState(false);

    useEffect(() => {
        const checkDesktop = () =>
            setIsDesktop(window.innerWidth >= DESKTOP_BREAKPOINT);
        checkDesktop();
        window.addEventListener("resize", checkDesktop);
        return () => window.removeEventListener("resize", checkDesktop);
    }, []);

    return isDesktop;
}

export function VaultDashboard({
    purchasePlan,
    onPurchaseConsumed,
}: {
    purchasePlan?: PurchasePlan | null;
    onPurchaseConsumed?: () => void;
}) {
    const isDesktop = useIsDesktop();
    const unlockedVault = useAtomValue(unlockedVaultAtom);
    /** Session + remote flags live in `onlineServicesStore` (same store tRPC / auth-session use). */
    const onlineServicesData = useOnlineServicesData();
    const unlockedVaultMetadata = useAtomValue(unlockedVaultMetadataAtom);
    const vaultAutoLockTimeoutMs = useAtomValue(vaultAutoLockTimeoutAtom);
    const vaultCredentials = useAtomValue(vaultCredentialsAtom);
    const linkedDevices = useAtomValue(linkedDevicesAtom);
    const setUnlockedVaultMetadata = useSetAtom(unlockedVaultMetadataAtom);
    const setUnlockedVault = useSetAtom(unlockedVaultWriteOnlyAtom);
    // const setLinkedDevices = useSetAtom(linkedDevicesAtom);
    const unlockedVaultName = unlockedVaultMetadata?.Name?.trim() || "Vault";
    const unlockedVaultDescription = unlockedVaultMetadata?.Description?.trim();

    const allCredentials = vaultCredentials.filter((c) => !c.Deleted);
    const cloudServicesEnabled = isCloudServicesEnabled();
    // const devices = linkedDevices;
    const vaultSignalingConfig: VaultSignalingConfig = {
        stunServers: unlockedVault.LinkedDevices.STUNServers,
        turnServers: unlockedVault.LinkedDevices.TURNServers,
        signalingServers: unlockedVault.LinkedDevices.SignalingServers,
    };

    const [selectedCredential, setSelectedCredential] =
        useState<VaultCredential | null>(null);
    const [dashboardView, setDashboardView] =
        useState<DashboardView>("credentials");
    const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);
    const [isConnectAgentOpen, setIsConnectAgentOpen] = useState(false);
    const [isAgentRelaySettingsOpen, setIsAgentRelaySettingsOpen] =
        useState(false);
    const openAgent = useCallback((agentId: string) => {
        setSelectedAgentId(agentId);
        setDashboardView("agent");
    }, []);
    const connectAgent = useCallback(() => {
        // Ask with the first agent, from the click, so it counts as a gesture.
        if (!unlockedVault.ConnectedAgents?.some((agent) => !agent.Deleted)) {
            askForNotificationPermission();
        }
        setIsConnectAgentOpen(true);
    }, [unlockedVault.ConnectedAgents]);
    const [shareTarget, setShareTarget] = useState<ShareDialogTarget | null>(
        null,
    );
    const [selectedDirectoryID, setSelectedDirectoryID] =
        useState<string>("all");
    const [editingCredential, setEditingCredential] =
        useState<VaultCredential | null>(null);
    const [newItemType, setNewItemType] = useState<ItemType>(
        ItemType.Credentials,
    );
    const [isEditDrawerOpen, setIsEditDrawerOpen] = useState(false);
    const [isSidebarOpen, setIsSidebarOpen] = useState(false);
    const [isDetailOpen, setIsDetailOpen] = useState(false);
    const [isPasswordGeneratorOpen, setIsPasswordGeneratorOpen] =
        useState(false);
    const [isAccountDialogOpen, setIsAccountDialogOpen] = useState(false);
    const [
        deferSubscriptionCtaUntilNextUnlock,
        setDeferSubscriptionCtaUntilNextUnlock,
    ] = useState(false);
    useEffect(() => {
        if (!purchasePlan || !cloudServicesEnabled) return;
        consumePurchasePlanUrl();
        setIsAccountDialogOpen(true);
    }, [purchasePlan, cloudServicesEnabled]);

    const handleAccountDialogOpenChange = (nextOpen: boolean) => {
        setIsAccountDialogOpen(nextOpen);
        if (!nextOpen && purchasePlan) onPurchaseConsumed?.();
    };
    const [deviceRequest, setDeviceRequest] = useState<{
        localId?: string;
        token: number;
        tab?: "account" | "devices";
        section?: "remove";
    }>();
    const [editingDeviceId, setEditingDeviceId] = useState<string | null>(null);
    const [invitation, setInvitation] = useState<"create" | "receive" | null>(
        null,
    );
    const deviceActions = useDeviceActions();
    const deviceQueryUtils = trpcReact.useUtils();
    const manageDevices = (localId?: string, section?: "remove") => {
        setDeviceRequest((previous) => ({
            localId,
            section,
            token: (previous?.token ?? 0) + 1,
        }));
        setIsAccountDialogOpen(true);
    };
    const closeInvitation = (open: boolean) => {
        if (open) return;
        setInvitation(null);
        void deviceQueryUtils.v1.device.invalidate();
        void deviceQueryUtils.v1.payment.subscription.invalidate();
    };
    const [isKeyboardShortcutsOpen, setIsKeyboardShortcutsOpen] =
        useState(false);
    const [searchFocusRequestToken, setSearchFocusRequestToken] = useState(0);
    const [filteredCredentials, setFilteredCredentials] =
        useState<VaultCredential[]>(allCredentials);
    const showWarningDialogFnRef = useRef<WarningDialogShowFn | null>(null);
    const showLogInspectorDialogRef = useRef<(() => void) | null>(null);
    const pendingKeySequenceRef = useRef<string | null>(null);
    const pendingKeyTimeoutRef = useRef<number | null>(null);
    const syncConnectionController = useSyncConnectionController(
        unlockedVaultMetadata,
    );
    const credentials = useMemo(
        () =>
            vaultCredentials.filter(
                (credential) =>
                    !credential.Deleted &&
                    (selectedDirectoryID === "all" ||
                        (selectedDirectoryID === SSH_KEYS_FILTER
                            ? credential.Type === ItemType.SSHKey
                            : credential.DirectoryID === selectedDirectoryID)),
            ),
        [vaultCredentials, selectedDirectoryID],
    );
    const credentialCounts = allCredentials.reduce<Record<string, number>>(
        (counts, credential) => {
            counts.all = (counts.all ?? 0) + 1;
            const key = credential.DirectoryID || "root";
            counts[key] = (counts[key] ?? 0) + 1;
            if (credential.Type === ItemType.SSHKey) {
                counts[SSH_KEYS_FILTER] = (counts[SSH_KEYS_FILTER] ?? 0) + 1;
            }
            return counts;
        },
        { all: 0, root: 0, [SSH_KEYS_FILTER]: 0 },
    );
    const {
        analysis: securityAnalysis,
        progress: securityAnalysisProgress,
        isAnalyzing: isSecurityAnalysisRunning,
        error: securityAnalysisError,
        analyzedAt: securityAnalysisAnalyzedAt,
        refresh: refreshSecurityAnalysis,
    } = useSecurityAnalysis(
        vaultCredentials,
        dashboardView === "security-report",
    );

    const deviceConnectionStatuses = useDeviceConnectionLifecycle(
        linkedDevices,
        syncConnectionController,
    );

    useEffect(() => {
        if (dashboardView !== "credentials") return;
        if (!selectedCredential) return;

        const fresh = credentials.find((c) => c.ID === selectedCredential.ID);
        if (!fresh) {
            setSelectedCredential(null);
            setIsDetailOpen(false);
            return;
        }

        setSelectedCredential(fresh);
    }, [credentials, dashboardView, selectedCredential]);

    const handleSelectCredential = useCallback(
        (credential: VaultCredential) => {
            setSelectedCredential(
                Object.assign(new VaultCredential(), credential),
            );
            setIsDetailOpen(true);
        },
        [],
    );

    const handleEditCredential = useCallback((credential: VaultCredential) => {
        setEditingCredential(credential);
        setIsEditDrawerOpen(true);
    }, []);

    const handleEditSecurityFinding = useCallback(
        (credentialId: string) => {
            const credential = vaultCredentials.find(
                (item) => item.ID === credentialId && !item.Deleted,
            );
            if (credential) handleEditCredential(credential);
        },
        [handleEditCredential, vaultCredentials],
    );

    const handleAddNew = useCallback(
        (type: ItemType = ItemType.Credentials) => {
            setNewItemType(type);
            setEditingCredential(null);
            setIsEditDrawerOpen(true);
        },
        [],
    );

    const handleViewSecurityFinding = useCallback(
        (credentialId: string) => {
            const credential = vaultCredentials.find(
                (item) => item.ID === credentialId && !item.Deleted,
            );
            if (!credential) return;
            setSelectedDirectoryID("all");
            setDashboardView("credentials");
            handleSelectCredential(credential);
        },
        [handleSelectCredential, vaultCredentials],
    );

    const handleSaveCredential = useCallback(
        async (form: CredentialFormSchemaType) => {
            const toastId = toast.loading("Saving vault...");

            const mutationResult = await persistVaultMutation(
                "credential.upsert",
                async (currentVault) => {
                    const updatedVault = Object.assign(
                        new Vault(),
                        currentVault,
                    );
                    updatedVault.Credentials = [...currentVault.Credentials];

                    const existingIndex = form.ID
                        ? updatedVault.Credentials.findIndex(
                              (credential) =>
                                  credential.ID === form.ID &&
                                  !credential.Deleted,
                          )
                        : -1;
                    if (form.ID && existingIndex < 0) {
                        throw new Error("Credential is no longer available");
                    }
                    const existingCredential =
                        existingIndex >= 0
                            ? updatedVault.Credentials[existingIndex]
                            : undefined;
                    const savedCredential = existingCredential
                        ? await updateCredentialFromForm(
                              existingCredential,
                              form,
                          )
                        : await createCredential(form);

                    if (existingIndex >= 0) {
                        updatedVault.Credentials[existingIndex] =
                            savedCredential;
                    } else {
                        updatedVault.Credentials.push(savedCredential);
                    }

                    return { vault: updatedVault, result: savedCredential };
                },
            );

            if (mutationResult.isErr()) {
                if (mutationResult.error === "VAULT_DEK_NOT_FOUND") {
                    toast.error(
                        "Failed to save vault. Vault encryption secret is missing.",
                        {
                            id: toastId,
                        },
                    );
                    return false;
                }

                toast.error(
                    mutationResult.error === "VAULT_METADATA_MISSING"
                        ? "Vault metadata is unavailable."
                        : "Failed to save vault.",
                    {
                        id: toastId,
                    },
                );
                return false;
            }

            const savedCredential = mutationResult.value;
            if (selectedCredential?.ID === savedCredential.ID) {
                setSelectedCredential(savedCredential);
            }
            setEditingCredential(null);

            toast.success("Vault saved.", {
                id: toastId,
                duration: 3000,
            });
            return true;
        },
        [selectedCredential],
    );

    const saveDirectoryChange = useCallback(
        async (
            kind: VaultWriteKind,
            buildUpdatedVault: (currentVault: Vault) => Promise<Vault>,
            successMessage: string,
        ) => {
            const mutationResult = await persistVaultMutation(
                kind,
                async (currentVault) => ({
                    vault: await buildUpdatedVault(currentVault),
                    result: undefined,
                }),
            );
            if (mutationResult.isErr()) {
                throw new Error("Failed to save directory changes");
            }
            toast.success(successMessage);
        },
        [],
    );

    const handleCreateDirectory = useCallback(
        async (name: string) => {
            let createdDirectoryID = "";
            await saveDirectoryChange(
                "directory.create",
                async (currentVault) => {
                    const updatedVault = Object.assign(
                        new Vault(),
                        currentVault,
                        {
                            Directories: [...currentVault.Directories],
                        },
                    );
                    const directory = await createDirectory(
                        updatedVault.Directories,
                        { ID: null, Name: name },
                    );
                    createdDirectoryID = directory.ID;
                    return updatedVault;
                },
                "Directory created.",
            );
            setSelectedDirectoryID(createdDirectoryID);
            return createdDirectoryID;
        },
        [saveDirectoryChange],
    );

    const handleRenameDirectory = useCallback(
        async (directoryID: string, name: string) => {
            await saveDirectoryChange(
                "directory.rename",
                async (currentVault) => {
                    const updatedVault = Object.assign(
                        new Vault(),
                        currentVault,
                        {
                            Directories: currentVault.Directories.map(
                                (directory) =>
                                    Object.assign(new Directory(), directory),
                            ),
                        },
                    );
                    await updateDirectory(
                        updatedVault.Directories,
                        directoryID,
                        { Name: name },
                    );
                    return updatedVault;
                },
                "Directory renamed.",
            );
        },
        [saveDirectoryChange],
    );

    const handleDeleteDirectory = useCallback(
        async (directoryID: string) => {
            const directory = unlockedVault.Directories.find(
                (entry) => entry.ID === directoryID && !entry.Deleted,
            );
            if (!directory) return;
            const count = allCredentials.filter(
                (credential) => credential.DirectoryID === directoryID,
            ).length;
            showWarningDialogFnRef.current?.(
                `Delete “${directory.Name}” and ${count} credential${count === 1 ? "" : "s"}? This permanently deletes every credential in the directory.`,
                async () => {
                    const mutationResult = await persistVaultMutation(
                        "directory.delete",
                        async (currentVault) => {
                            const updatedVault = Object.assign(
                                new Vault(),
                                currentVault,
                                {
                                    Directories: currentVault.Directories.map(
                                        (entry) =>
                                            Object.assign(
                                                new Directory(),
                                                entry,
                                            ),
                                    ),
                                    Credentials: currentVault.Credentials.map(
                                        (currentCredential) =>
                                            Object.assign(
                                                new VaultCredential(),
                                                currentCredential,
                                            ),
                                    ),
                                },
                            );
                            await deleteDirectory(
                                updatedVault.Directories,
                                updatedVault.Credentials,
                                directoryID,
                            );
                            return { vault: updatedVault, result: undefined };
                        },
                    );
                    if (mutationResult.isErr()) {
                        throw new Error(
                            "Failed to save directory and credential deletion",
                        );
                    }
                    toast.success("Directory and credentials deleted.");
                    setSelectedDirectoryID("all");
                },
                () => undefined,
                "Delete directory",
            );
        },
        [allCredentials, unlockedVault.Directories],
    );

    const handleMoveCredentials = useCallback(
        async (credentialIDs: string[], directoryID: string) => {
            const mutationResult = await persistVaultMutation(
                "credentials.move",
                async (currentVault) => {
                    const found = currentVault.Credentials.some(
                        (c) => !c.Deleted && credentialIDs.includes(c.ID),
                    );
                    if (!found) throw new Error("Credentials not found");
                    const updatedVault = Object.assign(
                        new Vault(),
                        currentVault,
                        {
                            Credentials: currentVault.Credentials.map(
                                (credential) =>
                                    Object.assign(
                                        new VaultCredential(),
                                        credential,
                                    ),
                            ),
                        },
                    );
                    await moveCredentialsToDirectory(
                        updatedVault.Credentials,
                        credentialIDs,
                        directoryID,
                        updatedVault.Directories,
                    );
                    return { vault: updatedVault, result: undefined };
                },
            );
            if (mutationResult.isErr()) {
                throw new Error("Failed to save credential move");
            }
            toast.success(
                `Credential${credentialIDs.length === 1 ? "" : "s"} moved.`,
            );
        },
        [],
    );

    // const handleSyncDevice = useCallback(
    //     (deviceId: string) => {
    //         setLinkedDevices((prev) =>
    //             prev.map((device) => {
    //                 if (device.ID !== deviceId) return device;
    //                 const updated = Object.assign(new LinkedDevice(), device);
    //                 updated.updateLastSync();
    //                 return updated;
    //             }),
    //         );
    //     },
    //     [setLinkedDevices],
    // );

    const handleSaveSignalingConfig = useCallback(
        async (
            config: VaultSignalingConfig,
            messages: VaultSignalingSaveMessages,
        ) => {
            const toastId = toast.loading(messages.pending);
            const mutationResult = await persistVaultMutation(
                "vault.configuration",
                (currentVault) => {
                    const updatedVault = Object.assign(
                        new Vault(),
                        currentVault,
                    );
                    const updatedLinkedDevices = LinkedDevices.fromGeneric(
                        currentVault.LinkedDevices,
                    );

                    updatedLinkedDevices.STUNServers = config.stunServers.map(
                        (server) =>
                            Object.assign(
                                new STUNServerConfiguration(),
                                server,
                            ),
                    );
                    updatedLinkedDevices.TURNServers = config.turnServers.map(
                        (server) =>
                            Object.assign(
                                new TURNServerConfiguration(),
                                server,
                            ),
                    );
                    updatedLinkedDevices.SignalingServers =
                        config.signalingServers.map((server) =>
                            Object.assign(
                                new SignalingServerConfiguration(),
                                server,
                            ),
                        );

                    updatedVault.LinkedDevices = updatedLinkedDevices;
                    return { vault: updatedVault, result: undefined };
                },
            );
            if (mutationResult.isErr()) {
                const message =
                    mutationResult.error === "VAULT_DEK_NOT_FOUND"
                        ? "Failed to save signaling configuration. Vault encryption secret is missing."
                        : "Failed to save signaling configuration.";
                toast.error(message, { id: toastId });
                throw new Error(message);
            }

            toast.success(messages.done, {
                id: toastId,
                duration: 3000,
            });
        },
        [],
    );

    const handleSaveDeviceConfig = useCallback(
        async (config: DeviceConfigurationDraft) => {
            const toastId = toast.loading("Saving device configuration...");
            const mutationResult = await persistVaultMutation(
                "vault.configuration",
                (currentVault) => {
                    const updatedVault = Object.assign(
                        new Vault(),
                        currentVault,
                    );
                    const updatedLinkedDevices = LinkedDevices.fromGeneric(
                        currentVault.LinkedDevices,
                    );
                    const deviceExists = updatedLinkedDevices.Devices.some(
                        (device) => device.ID === config.ID,
                    );

                    if (!deviceExists) {
                        throw new Error("Device is no longer linked.");
                    }

                    updatedLinkedDevices.Devices =
                        updatedLinkedDevices.Devices.map((device) => {
                            if (device.ID !== config.ID) return device;
                            return Object.assign(
                                LinkedDevices.fromGenericDevice(device),
                                {
                                    Name: config.Name,
                                    AutoConnect: config.AutoConnect,
                                    AutoSync: config.AutoSync,
                                    SyncTimeout: config.SyncTimeout,
                                    SyncTimeoutPeriod: config.SyncTimeoutPeriod,
                                },
                            );
                        });
                    updatedVault.LinkedDevices = updatedLinkedDevices;
                    return { vault: updatedVault, result: undefined };
                },
            );
            if (mutationResult.isErr()) {
                const message =
                    mutationResult.error === "VAULT_DEK_NOT_FOUND"
                        ? "Failed to save device configuration. Vault encryption secret is missing."
                        : mutationResult.error === "VAULT_MUTATION_FAILED"
                          ? "Device is no longer linked."
                          : "Failed to save device configuration.";
                toast.error(message, { id: toastId });
                throw new Error(message);
            }

            toast.success("Device configuration saved.", {
                id: toastId,
                duration: 3000,
            });
        },
        [],
    );

    const handleCloseDetail = useCallback(() => {
        setSelectedCredential(null);
        setIsDetailOpen(false);
    }, []);

    const handleCopyUsername = useCallback((credential: VaultCredential) => {
        void copyToClipboard(credential.Username);
    }, []);

    const handleCopyPublicKey = useCallback((credential: VaultCredential) => {
        if (!credential.SSHKey) return;
        void copyToClipboard(sshPublicKeyLine(credential.SSHKey));
    }, []);

    const handleCopyPassword = useCallback((credential: VaultCredential) => {
        void copySecretToClipboard(credential.Password);
    }, []);

    const handleCopyTOTP = useCallback((credential: VaultCredential) => {
        if (!credential.TOTP) return;
        const data = calculateTOTP(credential.TOTP);

        void copySecretToClipboard(data.code, { toastId: "copy-otp" });
    }, []);

    const handleOpenCredentialUrl = useCallback((url: string) => {
        const urlString = normalizeCredentialUrl(url);
        if (!urlString) {
            toast.error("Credential URL is invalid.");
            return;
        }

        showWarningDialogFnRef.current?.(
            `You are about to visit "${urlString}"`,
            () => {
                window.open(urlString, "_blank", "noopener,noreferrer");
            },
            () => {
                // No-op
            },
            "Open URL",
        );
    }, []);

    const handleOpenSecurityFindingUrl = useCallback(
        (credentialId: string) => {
            const credential = vaultCredentials.find(
                (item) => item.ID === credentialId && !item.Deleted,
            );
            if (credential) handleOpenCredentialUrl(credential.URL);
        },
        [handleOpenCredentialUrl, vaultCredentials],
    );

    const handleDeleteCredential = useCallback(
        (credential: VaultCredential) => {
            showWarningDialogFnRef.current?.(
                `You are about to remove the "${credential.Name}" credential.`,
                async () => {
                    const toastId = toast.loading("Removing credential...");

                    try {
                        const mutationResult = await persistVaultMutation(
                            "credential.delete",
                            async (currentVault) => {
                                const updatedVault = Object.assign(
                                    new Vault(),
                                    currentVault,
                                );
                                const deleted = await deleteCredential(
                                    [...currentVault.Credentials],
                                    credential.ID,
                                );

                                if (deleted.isErr()) {
                                    throw new Error(deleted.error);
                                }

                                updatedVault.Credentials = deleted.value;
                                return {
                                    vault: updatedVault,
                                    result: undefined,
                                };
                            },
                        );

                        if (mutationResult.isErr()) {
                            if (
                                mutationResult.error === "VAULT_MUTATION_FAILED"
                            ) {
                                toast.error(
                                    "Failed to remove credential. Could not find the credential to delete.",
                                    { id: toastId },
                                );
                                return;
                            }
                            if (
                                mutationResult.error === "VAULT_DEK_NOT_FOUND"
                            ) {
                                toast.error(
                                    "Failed to remove credential. Vault encryption secret is missing.",
                                    { id: toastId },
                                );
                                return;
                            }
                            toast.error(
                                mutationResult.error ===
                                    "VAULT_METADATA_MISSING"
                                    ? "Vault metadata is unavailable."
                                    : "Failed to remove credential. Failed to save the vault.",
                                { id: toastId },
                            );
                            return;
                        }

                        toast.success("Credential removed.", {
                            id: toastId,
                            duration: 3000,
                        });
                    } catch (error) {
                        vaultLog.error("Failed to remove credential", {
                            credentialId: credential.ID,
                            credentialName: credential.Name,
                            error,
                        });
                        toast.error(
                            "Failed to remove credential. Failed to save the vault.",
                            { id: toastId },
                        );
                    }
                },
                () => {
                    // No-op
                },
                "Remove credential",
            );
        },
        [],
    );

    const handleOpenVaultSettings = useCallback(() => {
        setDashboardView("vault-settings");
    }, []);

    const handleOpenBackup = useCallback(() => {
        setDashboardView("backups");
    }, []);

    const deviceControls: DeviceControls = {
        signalingConfig: vaultSignalingConfig,
        statuses: deviceConnectionStatuses,
        unlinkingId: deviceActions.pendingId,
        onUnlink: deviceActions.unlink,
        onConnect: async (device) => {
            try {
                await syncConnectionController.connectDevice(device.ID);
            } catch {
                toast.error("Could not connect to the device.");
            }
        },
        onSync: (device) => {
            try {
                syncConnectionController.transmitSyncHello(device.ID);
            } catch {
                toast.error("Could not start syncing with the device.");
            }
        },
        onEdit: (device) => setEditingDeviceId(device.ID),
        onCreateInvitation: () => setInvitation("create"),
        onReceiveInvitation: () => setInvitation("receive"),
    };
    const editingDevice =
        linkedDevices.find((d) => d.ID === editingDeviceId) ?? null;
    const editingStatus = editingDeviceId
        ? deviceConnectionStatuses[editingDeviceId]
        : undefined;

    const editingDisplay = editingStatus
        ? getDeviceConnectionDisplay({
              ...editingStatus,
              lastSyncLabel: editingStatus.lastSync
                  ? `synced ${editingStatus.lastSync.toLocaleString()}`
                  : "never synced",
          })
        : { tone: "idle" as const, label: "Live status unknown" };

    const handleOpenAccountDialog = useCallback(() => {
        setDeviceRequest((previous) => ({
            token: (previous?.token ?? 0) + 1,
            tab: "account",
        }));
        setIsAccountDialogOpen(true);
    }, []);

    const shareBackend = useWebShareBackend(handleOpenAccountDialog);
    const shareCredentialNames = useMemo(
        () =>
            new Map(
                unlockedVault.Credentials.filter(
                    (credential) => !credential.Deleted,
                ).map((credential) => [credential.ID, credential.Name]),
            ),
        [unlockedVault.Credentials],
    );
    const handleShareCredential = useCallback(
        (credential: VaultCredential) =>
            setShareTarget({ kind: "credential", credential }),
        [],
    );

    const onlineServicesBound = Vault.isOnlineServicesBound(unlockedVault);
    const hasOnlineAuth = !!onlineServicesData?.sessionToken?.length;
    const remoteOnlineServicesData = onlineServicesData?.remoteData;
    const isFreeOnlineServicesTier =
        cloudServicesEnabled &&
        hasOnlineAuth &&
        !!remoteOnlineServicesData &&
        !remoteOnlineServicesData.canLink;
    const showSubscriptionCta = (() => {
        if (!cloudServicesEnabled) return false;
        if (purchasePlan) return false;
        if (isAccountDialogOpen) return false;
        if (deferSubscriptionCtaUntilNextUnlock) return false;
        if (!hasOnlineAuth) return true;
        return isFreeOnlineServicesTier;
    })();
    const subscriptionCtaVariant = isFreeOnlineServicesTier
        ? "upgrade"
        : onlineServicesBound
          ? "signin"
          : "signup";

    const accountButtonLabel = (() => {
        if (!onlineServicesBound) return "Sign up";
        if (!hasOnlineAuth) return "Sign in";
        return "Signed In";
    })();

    const accountButtonClassName = cn(
        "text-muted-foreground hover:text-foreground hover:bg-sidebar-accent/70 mb-1 h-9 w-full justify-start gap-2 rounded-md text-xs transition-all",
        hasOnlineAuth &&
            onlineServicesBound &&
            "text-emerald-700 dark:text-emerald-400",
    );

    const ensureSession = useCallback(async () => {
        let cancelled = false;

        const vaultOs = unlockedVault.OnlineServices;
        if (!vaultOs || isOnlineServicesSessionIdentityTransitionActive()) {
            return;
        }

        const data = onlineServicesStore.get(onlineServicesDataAtom);
        if (data?.sessionToken?.length && data.deviceId !== vaultOs.DeviceId) {
            setOnlineServicesData(null);
            onlineServicesStore.set(
                onlineServicesAuthConnectionStatusAtom,
                onlineServicesAuthenticationStatus.disconnected(),
            );
        } else if (
            data?.sessionToken?.length &&
            data.deviceId === vaultOs.DeviceId &&
            // Unlocking and linking sign in before the vault can save a seed,
            // so a session without one signs in again to add it.
            hasMlDsaSeed(vaultOs.PrivateKeyJWK)
        ) {
            // Already signed in as this device, e.g. right after a link.
            if (!data.remoteData) {
                await syncOnlineServicesRemoteConfiguration().catch((error) =>
                    onlineServicesLog.error(
                        "Failed to load Online Services configuration",
                        { error },
                    ),
                );
            }
            return;
        }

        try {
            await establishPremiumSession({
                deviceId: vaultOs.DeviceId,
                privateKeyJWK: vaultOs.PrivateKeyJWK,
            });
            if (cancelled) return;
            await syncOnlineServicesRemoteConfiguration();
        } catch (e) {
            onlineServicesLog.error(
                "Failed to establish Online Services session",
                {
                    deviceId: vaultOs.DeviceId,
                    error: e,
                },
            );
            toast.error(
                isDeviceKeyOutdatedError(e)
                    ? "This copy of your vault can't sign in to Online Services anymore. Link it again from another device, or remove its local binding in Account and recover your account."
                    : "Could not sign in to Online Services. Open Account to retry.",
            );
        }

        return () => {
            cancelled = true;
        };
    }, [unlockedVault.OnlineServices]);

    useEffect(() => {
        if (!cloudServicesEnabled) {
            return;
        }
        void (async () => {
            await ensureSession();
        })();
    }, [ensureSession, cloudServicesEnabled]);

    useEffect(() => {
        void backupDestinationScheduler.start();
        return () => stopBackupDestinations();
    }, []);

    // Stop only when the session ends or the device changes. A token refresh
    // just calls start again, so it can't cancel an upload in progress.
    const hasOnlineServicesSession = Boolean(onlineServicesData?.sessionToken);
    useEffect(() => {
        if (!cloudServicesEnabled || !hasOnlineServicesSession) return;
        return () => managedBackupCoordinator.stop();
    }, [
        cloudServicesEnabled,
        onlineServicesData?.deviceId,
        hasOnlineServicesSession,
    ]);

    useEffect(() => {
        if (!cloudServicesEnabled || !onlineServicesData?.sessionToken) return;
        void managedBackupCoordinator.start();
    }, [
        cloudServicesEnabled,
        onlineServicesData?.deviceId,
        onlineServicesData?.sessionToken,
    ]);

    // A security change's backup can finish after Vault Settings closes.
    useEffect(() => {
        const listener = (event: Event) => {
            const detail = (
                event as CustomEvent<VaultSecurityBackupEventDetail>
            ).detail;
            if (detail.status === "skipped") {
                toast.info(
                    "Managed backups are not enabled; the local security change is complete.",
                );
                return;
            }
            toast.error(
                `The local security change succeeded, but its managed backup did not complete. ${detail.message}`,
            );
        };
        window.addEventListener(VAULT_SECURITY_BACKUP_EVENT, listener);
        return () =>
            window.removeEventListener(VAULT_SECURITY_BACKUP_EVENT, listener);
    }, []);

    const handleOpenPasswordGenerator = useCallback(() => {
        setIsPasswordGeneratorOpen(true);
    }, []);

    const lockVault = useCallback(
        async (reason?: VaultAutoLockReason) => {
            const toastId = toast.loading(
                reason ? "Auto-locking vault..." : "Securing vault...",
            );

            const lockRes = await lockUnlockedVault({
                unlockedVaultMetadata,
                setUnlockedVault,
                setUnlockedVaultMetadata,
                syncConnectionController,
            });

            if (lockRes.isOk()) {
                toast.success(
                    reason ? "Vault auto-locked." : "Vault secured.",
                    {
                        id: toastId,
                        duration: 3000,
                    },
                );
                return;
            }

            if (lockRes.error === "VAULT_METADATA_MISSING") {
                toast.error("Vault metadata is unavailable.", { id: toastId });
                return;
            }

            if (lockRes.error === "VAULT_DEK_NOT_FOUND") {
                toast.error(MISSING_VAULT_SECRET_ERROR, { id: toastId });
                return;
            }

            toast.error(
                "Failed to lock vault. There is a high possibility of data loss!",
                {
                    id: toastId,
                },
            );
        },
        [
            setUnlockedVault,
            setUnlockedVaultMetadata,
            syncConnectionController,
            unlockedVaultMetadata,
        ],
    );

    const handleLockVault = useCallback(async () => {
        await lockVault();
    }, [lockVault]);

    useVaultAutoLock(lockVault, { idleMs: vaultAutoLockTimeoutMs });

    // "Use here" in another tab: lock through the normal path, which saves.
    useEffect(
        () =>
            unlockedTab()?.setReleaseHandler(() => {
                toast.info("Your vault was opened in another tab.");
                void lockVault();
            }),
        [lockVault],
    );

    const lockVaultConfirm = useCallback(() => {
        showWarningDialogFnRef.current?.(
            "Are you sure you want to lock the vault? This will prevent anyone from accessing it.",
            handleLockVault,
            () => {
                // No-op
            },
            "Lock Vault",
            5,
        );
    }, [handleLockVault]);

    const handleFilteredCredentialsChange = useCallback(
        (nextFilteredCredentials: VaultCredential[]) => {
            setFilteredCredentials((prev) => {
                if (prev.length !== nextFilteredCredentials.length) {
                    return nextFilteredCredentials;
                }

                const hasChanged = prev.some(
                    (credential, index) =>
                        credential.ID !== nextFilteredCredentials[index]?.ID,
                );
                return hasChanged ? nextFilteredCredentials : prev;
            });
        },
        [],
    );

    const clearPendingKeySequence = useCallback(() => {
        pendingKeySequenceRef.current = null;
        if (pendingKeyTimeoutRef.current !== null) {
            window.clearTimeout(pendingKeyTimeoutRef.current);
            pendingKeyTimeoutRef.current = null;
        }
    }, []);

    const selectCredentialAtIndex = useCallback(
        (index: number) => {
            const credential = filteredCredentials[index];
            if (!credential) return;
            handleSelectCredential(credential);
        },
        [filteredCredentials, handleSelectCredential],
    );

    const moveSelection = useCallback(
        (delta: number) => {
            if (filteredCredentials.length === 0) return;

            if (!selectedCredential) {
                const fallbackIndex =
                    delta > 0 ? 0 : filteredCredentials.length - 1;
                selectCredentialAtIndex(fallbackIndex);
                return;
            }

            const currentIndex = filteredCredentials.findIndex(
                (credential) => credential.ID === selectedCredential.ID,
            );
            if (currentIndex < 0) {
                const fallbackIndex =
                    delta > 0 ? 0 : filteredCredentials.length - 1;
                selectCredentialAtIndex(fallbackIndex);
                return;
            }

            const nextIndex = Math.max(
                0,
                Math.min(filteredCredentials.length - 1, currentIndex + delta),
            );
            selectCredentialAtIndex(nextIndex);
        },
        [filteredCredentials, selectCredentialAtIndex, selectedCredential],
    );

    useEffect(() => {
        if (dashboardView !== "credentials") return;
        if (filteredCredentials.length === 0) {
            setSelectedCredential(null);
            setIsDetailOpen(false);
            return;
        }

        if (!selectedCredential) return;
        const selectedStillVisible = filteredCredentials.some(
            (credential) => credential.ID === selectedCredential.ID,
        );
        if (!selectedStillVisible) {
            selectCredentialAtIndex(0);
        }
    }, [
        dashboardView,
        filteredCredentials,
        selectCredentialAtIndex,
        selectedCredential,
    ]);

    useEffect(() => {
        const isTypingElement = (target: EventTarget | null) => {
            if (!(target instanceof HTMLElement)) return false;
            return Boolean(
                target.closest(
                    'input, textarea, select, [contenteditable="true"], [role="textbox"]',
                ),
            );
        };

        const onKeyDown = (event: KeyboardEvent) => {
            if (
                event.defaultPrevented ||
                event.ctrlKey ||
                event.metaKey ||
                event.altKey
            ) {
                return;
            }

            if (dashboardView !== "credentials") return;

            const hasBlockingOverlay =
                isEditDrawerOpen ||
                isSidebarOpen ||
                isAccountDialogOpen ||
                isPasswordGeneratorOpen ||
                shareTarget !== null;
            if (hasBlockingOverlay) return;

            if (isTypingElement(event.target)) return;

            if (event.key === "?") {
                event.preventDefault();
                setIsKeyboardShortcutsOpen(true);
                clearPendingKeySequence();
                return;
            }

            if (isKeyboardShortcutsOpen) return;

            // Holding Escape to close a dialog must not also clear the selection.
            if (event.key === "Escape" && !event.repeat) {
                handleCloseDetail();
                clearPendingKeySequence();
                return;
            }

            if (event.key === "/") {
                event.preventDefault();
                setSearchFocusRequestToken((prev) => prev + 1);
                clearPendingKeySequence();
                return;
            }

            if (event.key === "j") {
                event.preventDefault();
                moveSelection(1);
                clearPendingKeySequence();
                return;
            }

            if (event.key === "k") {
                event.preventDefault();
                moveSelection(-1);
                clearPendingKeySequence();
                return;
            }

            if (event.key === "G") {
                event.preventDefault();
                selectCredentialAtIndex(filteredCredentials.length - 1);
                clearPendingKeySequence();
                return;
            }

            if (event.key === "g") {
                event.preventDefault();
                if (pendingKeySequenceRef.current === "g") {
                    selectCredentialAtIndex(0);
                    clearPendingKeySequence();
                    return;
                }

                pendingKeySequenceRef.current = "g";
                if (pendingKeyTimeoutRef.current !== null) {
                    window.clearTimeout(pendingKeyTimeoutRef.current);
                }
                pendingKeyTimeoutRef.current = window.setTimeout(() => {
                    clearPendingKeySequence();
                }, 450);
                return;
            }

            clearPendingKeySequence();
        };

        window.addEventListener("keydown", onKeyDown);
        return () => {
            window.removeEventListener("keydown", onKeyDown);
            clearPendingKeySequence();
        };
    }, [
        clearPendingKeySequence,
        dashboardView,
        filteredCredentials.length,
        handleCloseDetail,
        isAccountDialogOpen,
        isEditDrawerOpen,
        isKeyboardShortcutsOpen,
        isPasswordGeneratorOpen,
        isSidebarOpen,
        moveSelection,
        selectCredentialAtIndex,
        shareTarget,
    ]);

    const dashboard = (
        <div className="flex h-svh overflow-hidden bg-background">
            {/* Mobile Header */}
            <div className="fixed left-0 right-0 top-0 z-40 flex items-center justify-between border-b border-border bg-background p-2 sm:p-3 lg:hidden">
                <Button
                    variant="ghost"
                    size="icon"
                    onClick={() => setIsSidebarOpen(true)}
                    aria-label="Open device menu"
                >
                    <Menu className="h-5 w-5" />
                </Button>
                <span className="font-semibold text-foreground">
                    {SCREEN_TITLES[dashboardView] ?? unlockedVaultName}
                </span>
                <div className="w-9" /> {/* Spacer for centering */}
            </div>

            {/* Mobile Sidebar Sheet */}
            <Sheet open={isSidebarOpen} onOpenChange={setIsSidebarOpen}>
                <SheetContent side="left" className="w-72 p-0">
                    <DeviceSidebar
                        vaultName={unlockedVaultName}
                        vaultDescription={unlockedVaultDescription}
                        devices={linkedDevices}
                        onEditDevice={deviceControls.onEdit}
                        onOpenAccountDialog={handleOpenAccountDialog}
                        onManageDevices={manageDevices}
                        onCreateInvitation={deviceControls.onCreateInvitation}
                        onReceiveInvitation={deviceControls.onReceiveInvitation}
                        accountButtonLabel={accountButtonLabel}
                        accountButtonClassName={accountButtonClassName}
                        showSubscriptionCta={showSubscriptionCta}
                        subscriptionCtaVariant={subscriptionCtaVariant}
                        onOpenVaultSettings={handleOpenVaultSettings}
                        onOpenPasswordGenerator={handleOpenPasswordGenerator}
                        onOpenSecurityReport={() =>
                            setDashboardView("security-report")
                        }
                        onOpenSharedLinks={() =>
                            setDashboardView("shared-links")
                        }
                        onOpenBackup={handleOpenBackup}
                        vaultId={unlockedVaultMetadata?.Blob?.Envelope?.VaultID}
                        vaultBlob={unlockedVaultMetadata?.Blob}
                        activeView={dashboardView}
                        activeAgentId={selectedAgentId}
                        onOpenAgent={openAgent}
                        onConnectAgent={connectAgent}
                        onOpenAgentRelaySettings={() =>
                            setIsAgentRelaySettingsOpen(true)
                        }
                        onLockVault={lockVaultConfirm}
                        signalingConfig={vaultSignalingConfig}
                        onSaveSignalingConfig={handleSaveSignalingConfig}
                        syncConnectionController={syncConnectionController}
                        deviceConnectionStatuses={deviceConnectionStatuses}
                        isMobile
                        onClose={() => setIsSidebarOpen(false)}
                    />
                </SheetContent>
            </Sheet>

            {/* Desktop Sidebar */}
            <div className="hidden lg:block">
                <DeviceSidebar
                    vaultName={unlockedVaultName}
                    vaultDescription={unlockedVaultDescription}
                    devices={linkedDevices}
                    onEditDevice={deviceControls.onEdit}
                    onOpenAccountDialog={handleOpenAccountDialog}
                    onManageDevices={manageDevices}
                    onCreateInvitation={deviceControls.onCreateInvitation}
                    onReceiveInvitation={deviceControls.onReceiveInvitation}
                    accountButtonLabel={accountButtonLabel}
                    accountButtonClassName={accountButtonClassName}
                    showSubscriptionCta={showSubscriptionCta}
                    subscriptionCtaVariant={subscriptionCtaVariant}
                    onOpenVaultSettings={handleOpenVaultSettings}
                    onOpenPasswordGenerator={handleOpenPasswordGenerator}
                    onOpenSecurityReport={() =>
                        setDashboardView("security-report")
                    }
                    onOpenSharedLinks={() => setDashboardView("shared-links")}
                    onOpenBackup={handleOpenBackup}
                    vaultId={unlockedVaultMetadata?.Blob?.Envelope?.VaultID}
                    vaultBlob={unlockedVaultMetadata?.Blob}
                    activeView={dashboardView}
                    activeAgentId={selectedAgentId}
                    onOpenAgent={openAgent}
                    onConnectAgent={connectAgent}
                    onOpenAgentRelaySettings={() =>
                        setIsAgentRelaySettingsOpen(true)
                    }
                    onLockVault={lockVaultConfirm}
                    signalingConfig={vaultSignalingConfig}
                    onSaveSignalingConfig={handleSaveSignalingConfig}
                    syncConnectionController={syncConnectionController}
                    deviceConnectionStatuses={deviceConnectionStatuses}
                />
            </div>

            {/* Main Content */}
            <div className="flex min-w-0 flex-1 pt-14 lg:pt-0">
                {dashboardView === "security-report" ? (
                    <SecurityReport
                        analysis={securityAnalysis}
                        progress={securityAnalysisProgress}
                        isAnalyzing={isSecurityAnalysisRunning}
                        error={securityAnalysisError}
                        analyzedAt={securityAnalysisAnalyzedAt}
                        onBack={() => setDashboardView("credentials")}
                        onEditCredential={handleEditSecurityFinding}
                        onViewCredential={handleViewSecurityFinding}
                        onOpenCredentialUrl={handleOpenSecurityFindingUrl}
                        onRefresh={refreshSecurityAnalysis}
                    />
                ) : dashboardView === "agent" && selectedAgentId ? (
                    <AgentView
                        agentId={selectedAgentId}
                        onBack={() => setDashboardView("credentials")}
                    />
                ) : dashboardView === "backups" ? (
                    <BackupView
                        onBack={() => setDashboardView("credentials")}
                        onOpenAccountDialog={handleOpenAccountDialog}
                    />
                ) : dashboardView === "vault-settings" ? (
                    <VaultSettingsView
                        onBack={() => setDashboardView("credentials")}
                        onOpenLogInspector={() =>
                            showLogInspectorDialogRef.current?.()
                        }
                    />
                ) : dashboardView === "shared-links" ? (
                    <SharedLinksView
                        records={unlockedVault.ShareLinks ?? []}
                        credentialNames={shareCredentialNames}
                        backend={shareBackend}
                        onBack={() => setDashboardView("credentials")}
                        onShareSecret={() => setShareTarget({ kind: "text" })}
                        confirm={(description, confirmLabel, onConfirm) =>
                            showWarningDialogFnRef.current?.(
                                description,
                                onConfirm,
                                () => {
                                    // No-op
                                },
                                confirmLabel,
                            )
                        }
                        onOpenItem={(credentialId) => {
                            const credential = unlockedVault.Credentials.find(
                                (item) => item.ID === credentialId,
                            );
                            if (!credential) return;
                            setDashboardView("credentials");
                            handleSelectCredential(credential);
                        }}
                    />
                ) : (
                    <>
                        <CredentialsList
                            credentials={credentials}
                            selectedId={selectedCredential?.ID || null}
                            onSelect={handleSelectCredential}
                            onAddNew={handleAddNew}
                            onCopyUsername={handleCopyUsername}
                            onCopyPublicKey={handleCopyPublicKey}
                            onCopyPassword={handleCopyPassword}
                            onCopyTOTP={handleCopyTOTP}
                            onOpenUrl={handleOpenCredentialUrl}
                            onEdit={handleEditCredential}
                            onShare={handleShareCredential}
                            onDeleteCredential={handleDeleteCredential}
                            directories={unlockedVault.Directories}
                            credentialCounts={credentialCounts}
                            selectedDirectoryID={selectedDirectoryID}
                            onSelectDirectory={setSelectedDirectoryID}
                            onCreateDirectory={handleCreateDirectory}
                            onRenameDirectory={handleRenameDirectory}
                            onDeleteDirectory={handleDeleteDirectory}
                            onMoveCredentials={handleMoveCredentials}
                            onFilteredCredentialsChange={
                                handleFilteredCredentialsChange
                            }
                            searchFocusRequestToken={searchFocusRequestToken}
                        />

                        <div className="hidden lg:block">
                            <CredentialDetail
                                credential={selectedCredential}
                                onEdit={handleEditCredential}
                                onOpenUrl={handleOpenCredentialUrl}
                                onDeleteCredential={handleDeleteCredential}
                                onShare={handleShareCredential}
                                directoryName={
                                    unlockedVault.Directories.find(
                                        (directory) =>
                                            directory.ID ===
                                            selectedCredential?.DirectoryID,
                                    )?.Name ?? "Root"
                                }
                            />
                        </div>

                        {!isDesktop && (
                            <Sheet
                                open={isDetailOpen && !!selectedCredential}
                                onOpenChange={(open) => {
                                    if (!open) handleCloseDetail();
                                }}
                            >
                                <SheetContent
                                    side="right"
                                    className="w-full p-0 sm:w-96"
                                >
                                    <CredentialDetail
                                        credential={selectedCredential}
                                        onEdit={handleEditCredential}
                                        isMobile
                                        onOpenUrl={handleOpenCredentialUrl}
                                        onDeleteCredential={
                                            handleDeleteCredential
                                        }
                                        onShare={handleShareCredential}
                                        directoryName={
                                            unlockedVault.Directories.find(
                                                (directory) =>
                                                    directory.ID ===
                                                    selectedCredential?.DirectoryID,
                                            )?.Name ?? "Root"
                                        }
                                    />
                                </SheetContent>
                            </Sheet>
                        )}
                    </>
                )}
            </div>

            {/* Edit Drawer */}
            <EditDrawer
                credential={editingCredential}
                isOpen={isEditDrawerOpen}
                onClose={() => setIsEditDrawerOpen(false)}
                onSave={handleSaveCredential}
                newItemType={newItemType}
                directories={unlockedVault.Directories}
                initialDirectoryID={
                    selectedDirectoryID === "all" ||
                    selectedDirectoryID === SSH_KEYS_FILTER
                        ? ""
                        : selectedDirectoryID
                }
                onCreateDirectory={handleCreateDirectory}
            />
            <div className="fixed bottom-4 left-4 right-4 z-50 lg:left-3 lg:right-auto"></div>
            <PasswordGeneratorDialog
                open={isPasswordGeneratorOpen}
                onOpenChange={setIsPasswordGeneratorOpen}
                remember
            />
            <AccountDialog
                open={isAccountDialogOpen}
                onOpenChange={handleAccountDialogOpenChange}
                purchasePlan={purchasePlan}
                onPurchaseConsumed={onPurchaseConsumed}
                onRegistered={() =>
                    setDeferSubscriptionCtaUntilNextUnlock(true)
                }
                deviceControls={deviceControls}
                deviceRequest={deviceRequest}
            />
            <SendLinkRequestDialog
                open={invitation === "create"}
                onOpenChange={closeInvitation}
                onRequireOnlineServicesSignIn={handleOpenAccountDialog}
            />
            <ReceiveLinkRequestDialog
                open={invitation === "receive"}
                onOpenChange={closeInvitation}
            />
            <DeviceConfigurationDialog
                device={editingDevice}
                open={!!editingDevice}
                onOpenChange={(open) => {
                    if (!open) setEditingDeviceId(null);
                }}
                onSave={handleSaveDeviceConfig}
                syncStatus={{
                    state: editingDisplay.tone,
                    label: editingDisplay.label,
                }}
            />
            <ShareDialog
                open={!!shareTarget}
                onOpenChange={(open) => {
                    if (!open) setShareTarget(null);
                }}
                target={shareTarget}
                backend={shareBackend}
            />
            <LogInspectorDialog showDialogFnRef={showLogInspectorDialogRef} />
            <WarningDialog showFnRef={showWarningDialogFnRef} />
            {/* TODO: Remove VaultMigrationNoticeDialog after December 31, 2026. */}
            {!isAccountDialogOpen && <VaultMigrationNoticeDialog />}
            <KeyboardShortcutsDialog
                open={isKeyboardShortcutsOpen}
                onOpenChange={setIsKeyboardShortcutsOpen}
            />
            <ConnectAgentDialog
                open={isConnectAgentOpen}
                onOpenChange={setIsConnectAgentOpen}
                onConnected={openAgent}
            />
            <AgentRelaySettingsDialog
                open={isAgentRelaySettingsOpen}
                onOpenChange={setIsAgentRelaySettingsOpen}
            />
        </div>
    );

    return <AgentHostProvider>{dashboard}</AgentHostProvider>;
}
