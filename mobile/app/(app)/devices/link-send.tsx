import { useEffect, useRef, useState } from "react";
import {
    AppState,
    BackHandler,
    Platform,
    Pressable,
    useWindowDimensions,
    View,
} from "react-native";
import { useIsFocused } from "expo-router/react-navigation";
import {
    Dialog,
    DialogDescription,
    DialogHeader,
} from "@/components/ui/dialog";
import { router, useLocalSearchParams } from "expo-router";
import { useAtomValue } from "jotai";
import { msg, t } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as FileSystem from "expo-file-system/legacy";
import { writeSecretTempFile } from "@/utils/secret-temp-files";
import { useSecretRelease } from "@/utils/secret-release";
import { shareSecretFile } from "@/utils/secret-share";
import QRCode from "react-native-qrcode-svg";
import { ulid } from "ulidx";
import {
    FileDown,
    Maximize2,
    Server,
    Settings,
    Settings2,
    ShieldCheck,
    X,
} from "lucide-react-native";
import * as Brightness from "expo-brightness";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";

import {
    createChunkedQRCodeFrames,
    DEFAULT_CHUNKED_QR_CYCLE_MS,
} from "@ui/lib/chunked-qr";

import { createIceCandidateDiscovery } from "@cryptex-industries/vault-core/vault-utils/ice-candidate-discovery";
import {
    LINK_CONNECT_TIMEOUT_MS,
    LinkingPackage,
} from "@cryptex-industries/vault-core/vault-utils/linking";
import {
    buildSyncKeyBundle,
    createLinkMac,
    createNonce,
    deriveAeadKey,
    linkReceiverBundleMacBytes,
    linkSenderHelloMacBytes,
    linkVaultTransferContext,
    sealAead,
    verifyLinkMac,
} from "@cryptex-industries/vault-core/vault-utils/sync-crypto";
import {
    encapsulateSyncKem,
    ensureSyncKemKeypair,
} from "@cryptex-industries/vault-core/vault-utils/post-quantum-kem";
import {
    ensureSyncSigningKeypair,
    signSyncBytes,
} from "@cryptex-industries/vault-core/vault-utils/sync-signing";
import {
    generateKeyPair,
    privateKeyJwkToString,
    publicKeyJwkToString,
} from "@cryptex-industries/vault-core/vault-utils/device-signing-key";
import {
    LinkedDevices,
    OnlineServices,
    Vault,
    packageForLinking,
} from "@cryptex-industries/vault-core/vault-utils/vault";
import {
    ensureFreshOnlineServicesSession,
    hasOnlineServicesSession,
    syncOnlineServicesRemoteConfiguration,
} from "@/app_lib/auth-session";
import * as VaultUtilTypes from "@cryptex-industries/vault-core/proto";
import * as Synchronization from "@cryptex-industries/vault-core/synchronization";
import { constructLinkPresenceChannelName } from "@cryptex-industries/vault-core/presence";
import {
    LINK_FILE_EXTENSION,
    ONLINE_SERVICES_SELECTION_ID,
} from "@cryptex-industries/vault-core/consts";
import {
    onlineServicesDataAtom,
    getUnlockedVault,
    onlineServicesStore,
    unlockedVaultAtom,
    unlockedVaultMetadataAtom,
    type OnlineServicesData,
} from "@/utils/atoms";
import { persistVaultMutation } from "@/utils/vault-mutations";
import {
    getVaultDEKFromSession,
    getVaultSessionGeneration,
    isSameActiveVaultSession,
    missingVaultSecretError,
} from "@/utils/vault-session";
import { getCachedAutoLockMinutes } from "@/utils/auto-lock-settings";
import { holdAutoLock } from "@/utils/session-timeout";
import { onlineServicesLog, signalingLog } from "@/utils/logging";
import { trpcReact } from "@/utils/trpc";
import { uint8ToBase64 } from "@cryptex-industries/vault-core/encoding";
import { hasValidServerSelections } from "@cryptex-industries/vault-core/synchronization-utils";
import { copyTextToClipboard } from "@/utils/clipboard";
import { normalizeEcJwk } from "@/utils/device-jwk";
import {
    invitationAccessIssue,
    removePendingInvitationDevice,
    type InvitationAccessIssue,
} from "@/utils/invitation-access";
import {
    causeForError,
    INVITATION_LIFETIME_MINUTES,
    LINK_LOCK_HOLD_MS,
    technicalText,
    type LinkFailure,
    type LinkFailureCause,
} from "@/utils/link-failure";
import { Screen } from "@/components/screen";
import {
    UnlockedButton,
    UnlockedDialogTitle,
    UnlockedInput,
    UnlockedLabel,
    UnlockedMenuRow,
    UnlockedText,
} from "@/components/unlocked/unlocked-ui";
import { InlineNotice } from "@/components/inline-notice";
import { InvitationHeader } from "@/components/invitation-header";
import {
    LinkingFailure,
    LinkingProgress,
    LinkNote,
    MovingBlocks,
    type LinkActivityEntry,
    type LinkStep,
} from "@/components/linking-progress";
import { showBackgroundSnackbar, useSnackbar } from "@/components/snackbar";
import { LinkOutcome } from "@/components/link-result";
import { saveDeviceConfig } from "@/components/devices/use-device-actions";
import { Switch } from "@/components/ui/switch";
import { colors } from "@/theme";

type LinkInvitation = {
    syncId: string;
    mnemonic: string;
    packageB64: string;
    stunServers: VaultUtilTypes.STUNServerConfiguration[];
    turnServers: VaultUtilTypes.TURNServerConfiguration[];
    signalingServer: VaultUtilTypes.SignalingServerConfiguration | null;
    peerOnlineServicesDeviceId: string | null;
};

type InvitationOptions = {
    signalingServerID: string;
    stunServerIDs: string[];
    turnServerIDs: string[];
    makeRoot: boolean;
};

type Phase = "idle" | "creating" | "live" | "failed" | "sent";

const SEND_PROGRESS: LinkStep[] = [
    {
        title: msg`Find the other device`,
        detail: msg`Waiting for it to answer.`,
    },
    {
        title: msg`Connect privately`,
        detail: msg`Setting up a direct, encrypted connection.`,
    },
    {
        title: msg`Check the words`,
        detail: msg`Making sure the other device has the right words.`,
    },
    {
        title: msg`Send your vault`,
        detail: msg`Encrypting the vault and sending it.`,
    },
];
const STEP = {
    waiting: 0,
    connection: 1,
    authentication: 2,
    transfer: 3,
};

const ONLINE_SERVICES_OPTIONS: InvitationOptions = {
    signalingServerID: ONLINE_SERVICES_SELECTION_ID,
    stunServerIDs: [ONLINE_SERVICES_SELECTION_ID],
    turnServerIDs: [ONLINE_SERVICES_SELECTION_ID],
    makeRoot: false,
};

const KEEP_AWAKE_TAG = "link-send";

// Back can close the screen before Online Services releases the last device slot.
let pendingOnlineCreation = Promise.resolve();
const pendingRollbacks = new Map<string, Promise<boolean>>();

function Instruction({
    number,
    children,
}: {
    number: number;
    children: string;
}) {
    return (
        <View className="flex-row items-start gap-3">
            <View className="h-[22px] w-[22px] items-center justify-center rounded-full border border-border">
                <UnlockedText className="text-[11px] text-muted-foreground">
                    {number}
                </UnlockedText>
            </View>
            <UnlockedText className="flex-1 text-sm leading-[22px]">
                {children}
            </UnlockedText>
        </View>
    );
}

function VerificationWords({ phrase }: { phrase: string }) {
    const { fontScale } = useWindowDimensions();
    return (
        // A single label keeps screen readers in word order.
        <View
            accessible
            accessibilityLabel={phrase}
            className="flex-row flex-wrap gap-y-2 rounded-md border border-border bg-secondary/40 p-3"
        >
            {phrase.split(" ").map((word, index) => (
                <View
                    key={index}
                    className="flex-row items-center"
                    style={{ width: fontScale > 1.15 ? "50%" : "33.33%" }}
                >
                    <UnlockedText className="w-[22px] text-[11px] text-muted-foreground">
                        {index + 1}
                    </UnlockedText>
                    <UnlockedText className="font-mono text-[13px] text-foreground">
                        {word}
                    </UnlockedText>
                </View>
            ))}
        </View>
    );
}

function SectionLabel({ children }: { children: string }) {
    return (
        <UnlockedText className="mb-[2px] mt-[26px] text-[10px] uppercase tracking-[1.1px] text-muted-foreground">
            {children}
        </UnlockedText>
    );
}

function RadioRow({
    title,
    selected,
    onPress,
}: {
    title: string;
    selected: boolean;
    onPress: () => void;
}) {
    return (
        <Pressable
            accessibilityRole="radio"
            accessibilityLabel={title}
            accessibilityState={{ selected }}
            onPress={onPress}
            className="min-h-[58px] flex-row items-center gap-3 border-b border-border py-3"
        >
            <View
                className={`h-[18px] w-[18px] items-center justify-center rounded-full border ${selected ? "border-primary" : "border-muted"}`}
            >
                {selected ? (
                    <View className="h-2.5 w-2.5 rounded-full bg-primary" />
                ) : null}
            </View>
            <UnlockedText className="flex-1 text-sm text-foreground">
                {title}
            </UnlockedText>
        </Pressable>
    );
}

function SwitchRow({
    title,
    subtitle,
    value,
    onValueChange,
}: {
    title: string;
    subtitle: string;
    value: boolean;
    onValueChange: (value: boolean) => void;
}) {
    return (
        <Pressable
            accessibilityRole="switch"
            accessibilityLabel={title}
            accessibilityState={{ checked: value }}
            onPress={() => onValueChange(!value)}
            className="min-h-[64px] flex-row items-center justify-between gap-3 border-b border-border py-3"
        >
            <View className="flex-1">
                <UnlockedText className="text-sm text-foreground">
                    {title}
                </UnlockedText>
                <UnlockedText className="mt-1 text-xs leading-5 text-muted-foreground">
                    {subtitle}
                </UnlockedText>
            </View>
            <Switch
                value={value}
                onValueChange={onValueChange}
                importantForAccessibility="no-hide-descendants"
                accessibilityElementsHidden
            />
        </Pressable>
    );
}

function requireLocalSyncKeyBundle(
    linkedDevices: VaultUtilTypes.LinkedDevices,
): VaultUtilTypes.SyncKeyBundle {
    if (
        !linkedDevices.SyncSigningPublicKey ||
        !linkedDevices.SyncSigningPrivateKey ||
        !linkedDevices.SyncKemPublicKey ||
        !linkedDevices.SyncKemPrivateKey
    ) {
        throw new Error(
            t`Vault sync keys are missing. Lock and unlock the vault, then try linking again.`,
        );
    }
    return buildSyncKeyBundle(
        linkedDevices.SyncSigningPublicKey,
        linkedDevices.SyncKemPublicKey,
    );
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
    return bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength,
    ) as ArrayBuffer;
}

function asUint8Array(data: unknown): Uint8Array {
    if (data instanceof ArrayBuffer) {
        return new Uint8Array(data);
    }
    if (ArrayBuffer.isView(data)) {
        return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    }
    throw new Error("Unsupported data channel payload.");
}

export default function LinkSendScreen() {
    const { t } = useLingui();
    const vault = useAtomValue(unlockedVaultAtom);
    const vaultMetadata = useAtomValue(unlockedVaultMetadataAtom);
    const onlineServicesData = useAtomValue(onlineServicesDataAtom, {
        store: onlineServicesStore,
    });
    const { connection } = useLocalSearchParams<{
        connection: "online" | "own";
    }>();
    const online = connection === "online";
    const linkedDevices = vault.LinkedDevices;
    const ownServers: InvitationOptions = {
        signalingServerID: linkedDevices.SignalingServers[0]?.ID ?? "",
        stunServerIDs: linkedDevices.STUNServers.map((server) => server.ID),
        turnServerIDs: linkedDevices.TURNServers.map((server) => server.ID),
        makeRoot: false,
    };
    const canConnect = (selected: InvitationOptions) =>
        hasValidServerSelections(
            online,
            selected.signalingServerID,
            selected.stunServerIDs,
            selected.turnServerIDs,
            linkedDevices.SignalingServers,
            linkedDevices.STUNServers,
            linkedDevices.TURNServers,
        );
    const hasOwnServers = canConnect(ownServers);
    const [chosen, setChosen] = useState<InvitationOptions | null>(null);
    const options =
        chosen && canConnect(chosen)
            ? chosen
            : online
              ? ONLINE_SERVICES_OPTIONS
              : ownServers;
    const [draft, setDraft] = useState<InvitationOptions | null>(null);

    const accessIssueFor = (data: OnlineServicesData | null) =>
        online
            ? invitationAccessIssue({
                  hasSession:
                      !!data?.sessionToken?.length &&
                      data.deviceId === vault.OnlineServices?.DeviceId,
                  permissions: data?.remoteData,
              })
            : null;
    const accessIssue = accessIssueFor(onlineServicesData);
    const permissions = onlineServicesData?.remoteData;
    const ready = canConnect(options) && !accessIssue;

    const [phase, setPhase] = useState<Phase>("idle");
    const [qrFrames, setQrFrames] = useState<string[]>([]);
    const [activeFrameIndex, setActiveFrameIndex] = useState(0);
    const [invitation, setInvitation] = useState<LinkInvitation | null>(null);
    const [linkedDeviceId, setLinkedDeviceId] = useState("");
    const [deviceName, setDeviceName] = useState("");
    const [savingName, setSavingName] = useState(false);
    const [listening, setListening] = useState(false);
    const [stopping, setStopping] = useState(false);
    const [copied, setCopied] = useState(false);
    const [refreshingAccess, setRefreshingAccess] = useState(true);
    const [failure, setFailure] = useState<
        (LinkFailure & { revoked: boolean }) | null
    >(null);
    const [sendStep, setSendStep] = useState(STEP.waiting);
    const [activity, setActivity] = useState<LinkActivityEntry[]>([]);
    const activityStartRef = useRef(0);
    const activityIdRef = useRef(0);
    const [stopDialogOpen, setStopDialogOpen] = useState(false);
    const [qrFullscreen, setQrFullscreen] = useState(false);
    const { show: notify } = useSnackbar("link-send");
    const focused = useIsFocused();

    const linkDeviceMut = trpcReact.v1.device.link.useMutation();
    const removeDeviceMut = trpcReact.v1.device.remove.useMutation();
    const setRootMut = trpcReact.v1.device.setRoot.useMutation();
    const promotedInvitations = useRef(new Set<string>());
    const completedInvitations = useRef(new Set<string>());
    const peerDeviceRef = useRef<string | null>(null);
    const vaultTransferSentRef = useRef(false);
    /** Covers invitation creation too, so Back can cancel it before the code appears. */
    const transferRef = useRef<object | null>(null);
    const teardownRef = useRef<(() => void) | null>(null);
    // Set when the user shares or copies the invitation, so leaving the app
    // to hand it over does not stop the live transfer. Cleared on return.
    const externalHandoffRef = useRef(false);
    const appActiveForTransfer = () =>
        AppState.currentState === "active" || externalHandoffRef.current;

    const rollbackPeerDevice = (deviceId: string | null) => {
        if (!deviceId || completedInvitations.current.has(deviceId))
            return Promise.resolve(true);
        const pending = pendingRollbacks.get(deviceId);
        if (pending) return pending;
        const rollback = (async () => {
            try {
                await removePendingInvitationDevice(
                    deviceId,
                    promotedInvitations.current.has(deviceId),
                    (input) => setRootMut.mutateAsync(input),
                    (input) => removeDeviceMut.mutateAsync(input),
                );
                promotedInvitations.current.delete(deviceId);
                completedInvitations.current.add(deviceId);
                return true;
            } catch (rollbackError) {
                showBackgroundSnackbar(
                    t`Couldn't cancel the invitation. Remove its device under Devices.`,
                );
                onlineServicesLog.error(
                    "Failed to roll back linked device registration",
                    { deviceId, error: rollbackError },
                );
                return false;
            } finally {
                pendingRollbacks.delete(deviceId);
            }
        })();
        pendingRollbacks.set(deviceId, rollback);
        return rollback;
    };

    const beginTransfer = () => {
        const transfer = {};
        transferRef.current = transfer;
        vaultTransferSentRef.current = false;
        return () => transferRef.current === transfer;
    };

    const teardownLiveTransfer = () => {
        // Mark inactive first: closing the channel fires its close handler,
        // which must not treat a deliberate stop as a failure.
        transferRef.current = null;
        teardownRef.current?.();
        teardownRef.current = null;
    };

    const revokeInvitation = () => {
        teardownLiveTransfer();
        const peerDeviceId = peerDeviceRef.current;
        peerDeviceRef.current = null;
        return rollbackPeerDevice(peerDeviceId);
    };

    const logActivity = (message: string) => {
        const now = Date.now();
        const startedAt = activityStartRef.current || now;
        const id = ++activityIdRef.current;
        setActivity((current) => [
            ...current,
            {
                id,
                elapsedSeconds: Math.max(
                    0,
                    Math.floor((now - startedAt) / 1000),
                ),
                message,
            },
        ]);
    };

    const resetTransferProgress = () => {
        setFailure(null);
        setListening(false);
        setSendStep(STEP.waiting);
        setActivity([]);
        activityStartRef.current = Date.now();
    };

    const failLinking = (cause: LinkFailureCause, technical: string) => {
        const revoked = !!peerDeviceRef.current;
        void revokeInvitation();
        if (revoked) setInvitation(null);
        setFailure({ cause, technical, revoked });
        setPhase("failed");
        setDraft(null);
        setQrFullscreen(false);
        logActivity(technical);
    };

    useEffect(() => {
        return () => {
            void revokeInvitation();
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps -- unmount-only teardown
    }, []);

    useEffect(() => {
        const subscription = AppState.addEventListener("change", (state) => {
            if (state === "active") {
                externalHandoffRef.current = false;
                return;
            }
            if (
                transferRef.current &&
                !vaultTransferSentRef.current &&
                !externalHandoffRef.current
            )
                failLinking(
                    "left-app",
                    t`Linking stopped while the app was in the background.`,
                );
        });
        return () => subscription.remove();
        // The handler only uses refs and state setters.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const joined = sendStep > STEP.waiting;
    const linking = phase === "creating" || phase === "live";
    useEffect(() => {
        // A lock would break the link and leave its device on the account.
        if (linking) return holdAutoLock(LINK_LOCK_HOLD_MS);
    }, [linking]);
    useEffect(() => {
        if (!linking || joined) return;
        const timer = setTimeout(
            () =>
                failLinking(
                    "unused",
                    t`No device used the invitation in time.`,
                ),
            INVITATION_LIFETIME_MINUTES * 60_000,
        );
        return () => clearTimeout(timer);
        // failLinking only uses refs and state setters.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [linking, joined]);

    useEffect(() => {
        if (!invitation) {
            setQrFrames([]);
            setActiveFrameIndex(0);
            return;
        }
        let cancelled = false;
        void createChunkedQRCodeFrames(invitation.packageB64).then((frames) => {
            if (cancelled) return;
            setQrFrames(frames);
            setActiveFrameIndex(0);
        });
        return () => {
            cancelled = true;
        };
    }, [invitation]);

    useEffect(() => {
        if (qrFrames.length <= 1) return;
        const interval = setInterval(
            () => setActiveFrameIndex((index) => (index + 1) % qrFrames.length),
            DEFAULT_CHUNKED_QR_CYCLE_MS,
        );
        return () => clearInterval(interval);
    }, [qrFrames.length]);

    const createInvitation = async (previous?: Promise<void>) => {
        const isRunning = beginTransfer();
        const sessionGeneration = getVaultSessionGeneration();
        const { signalingServerID, stunServerIDs, turnServerIDs, makeRoot } =
            options;
        resetTransferProgress();
        setPhase("creating");
        logActivity(t`Preparing sync keys…`);
        // Wait for registration and promotion to finish before rolling back.
        let registeredPeerDeviceId: string | null = null;
        let created: LinkInvitation;
        try {
            if (online) {
                await previous;
                await Promise.all(pendingRollbacks.values());
                if (!isRunning()) return;
                await ensureFreshOnlineServicesSession();
                if (!isRunning()) return;
            }

            const syncKeyResult = await persistVaultMutation(
                "vault.configuration",
                async (current) => {
                    const updated = Object.assign(new Vault(), current);
                    updated.LinkedDevices = LinkedDevices.fromGeneric(
                        current.LinkedDevices,
                    );
                    await ensureSyncSigningKeypair(updated.LinkedDevices);
                    await ensureSyncKemKeypair(updated.LinkedDevices);
                    return {
                        vault: updated,
                        result: updated.LinkedDevices,
                    };
                },
            );
            if (!isRunning()) return;
            if (syncKeyResult.isErr()) {
                throw new Error(t`Failed to prepare sync keys.`);
            }
            const linked = syncKeyResult.value;
            if (!linked.SyncSigningPublicKey || !linked.SyncKemPublicKey) {
                throw new Error(t`Sync public keys missing after generation.`);
            }

            let syncId = ulid();
            let linkedPeerOnlineServices: OnlineServices | undefined;

            if (online && vault.OnlineServices) {
                logActivity(t`Registering peer device with Online Services…`);
                const { publicKey, pqPublicKey, privateKey } =
                    await generateKeyPair();
                if (!isRunning()) return;
                // Some native WebCrypto implementations export padded base64
                // coordinates. Normalize them to the JWK-required base64url
                // form before the key is registered or put in the package.
                const publicKeyJWK = publicKeyJwkToString(
                    normalizeEcJwk(publicKey),
                );
                const privateKeyJWK = privateKeyJwkToString(
                    normalizeEcJwk(privateKey),
                );
                const ret = await linkDeviceMut.mutateAsync({
                    publicKeyJWK,
                    pqPublicKey,
                });
                syncId = ret.syncId;
                registeredPeerDeviceId = ret.deviceId;
                if (makeRoot && isRunning()) {
                    logActivity(t`Granting root access to the linked device…`);
                    // The server can grant access even if the reply never arrives.
                    promotedInvitations.current.add(ret.deviceId);
                    await setRootMut.mutateAsync({
                        id: ret.deviceId,
                        root: true,
                    });
                }
                linkedPeerOnlineServices = new OnlineServices(
                    ret.deviceId,
                    vault.OnlineServices.UserID,
                    publicKeyJWK,
                    privateKeyJWK,
                    makeRoot,
                );
            }

            if (!isRunning()) {
                await rollbackPeerDevice(registeredPeerDeviceId);
                return;
            }
            peerDeviceRef.current = registeredPeerDeviceId;

            const stunServers = linked.STUNServers.filter((server) =>
                stunServerIDs.includes(server.ID),
            );
            const turnServers = linked.TURNServers.filter((server) =>
                turnServerIDs.includes(server.ID),
            );
            const signalingServer =
                signalingServerID === ONLINE_SERVICES_SELECTION_ID
                    ? null
                    : (linked.SignalingServers.find(
                          (server) => server.ID === signalingServerID,
                      ) ?? null);

            logActivity(t`Encrypting link package…`);
            const { linkingPackage, mnemonic: words } =
                await LinkingPackage.createNewPackage({
                    SyncID: syncId,
                    OnlineServices: linkedPeerOnlineServices,
                    STUNServers: stunServers,
                    TURNServers: turnServers,
                    SignalingServer: signalingServer ?? undefined,
                    SenderKeyBundle: buildSyncKeyBundle(
                        linked.SyncSigningPublicKey,
                        linked.SyncKemPublicKey,
                    ),
                });

            if (!isRunning()) return;
            if (
                !isSameActiveVaultSession(sessionGeneration) ||
                AppState.currentState !== "active"
            ) {
                throw new Error(
                    t`Vault session expired. Unlock and try again.`,
                );
            }

            created = {
                syncId,
                mnemonic: words,
                packageB64: linkingPackage.toBase64(),
                stunServers,
                turnServers,
                signalingServer,
                peerOnlineServicesDeviceId: registeredPeerDeviceId,
            };
            setInvitation(created);
        } catch (e) {
            if (!isRunning()) {
                await rollbackPeerDevice(registeredPeerDeviceId);
                return;
            }
            peerDeviceRef.current = registeredPeerDeviceId;
            const cause = appActiveForTransfer()
                ? causeForError(e)
                : "left-app";
            if (online && cause === "unknown") {
                // Check whether the plan changed or the account hit its device limit.
                await syncOnlineServicesRemoteConfiguration().catch(
                    () => undefined,
                );
                if (!isRunning()) return;
                if (
                    accessIssueFor(
                        onlineServicesStore.get(onlineServicesDataAtom),
                    )
                ) {
                    void revokeInvitation();
                    setPhase("idle");
                    return;
                }
            }
            failLinking(cause, technicalText(e));
            return;
        }
        void startLiveTransfer(created);
    };

    useEffect(() => {
        if (phase !== "idle" || !ready || !focused) return;
        if (online)
            pendingOnlineCreation = createInvitation(pendingOnlineCreation);
        else void createInvitation();
        // Returning from server setup can make the screen ready.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [phase, ready, focused, online]);

    const startLiveTransfer = async (current: LinkInvitation) => {
        const sessionGeneration = getVaultSessionGeneration();
        const isRunning = beginTransfer();
        setStopDialogOpen(false);
        setPhase("live");

        const {
            syncId,
            mnemonic: linkSecret,
            stunServers,
            turnServers,
            signalingServer,
            peerOnlineServicesDeviceId,
        } = current;

        let signalingSetupTimeout: ReturnType<typeof setTimeout> | undefined;
        let connectTimeout: ReturnType<typeof setTimeout> | undefined;
        let signalingFailureReported = false;
        const signalingChannelReadyRef = { current: false };
        const remoteKeyBundleRef: {
            current: VaultUtilTypes.SyncKeyBundle | null;
        } = { current: null };

        const setProgress = (message: string, step?: number) => {
            if (!isRunning()) return;
            logActivity(message);
            if (step !== undefined)
                setSendStep((current) => Math.max(current, step));
        };

        try {
            if (peerOnlineServicesDeviceId) {
                await ensureFreshOnlineServicesSession();
                if (
                    !isRunning() ||
                    !isSameActiveVaultSession(sessionGeneration) ||
                    !appActiveForTransfer()
                ) {
                    throw new Error(
                        t`Vault session expired. Unlock and try again.`,
                    );
                }
                if (!hasOnlineServicesSession()) {
                    throw new Error(
                        t`Online Services session unavailable. Sign in on Account, then retry live transfer.`,
                    );
                }
            }

            setProgress(t`Opening private connection…`);
            const registered = peerOnlineServicesDeviceId !== null;
            const webRTConnection = await Synchronization.initWebRTC(
                stunServers,
                turnServers,
                registered ? { syncId } : undefined,
            );
            if (
                !isRunning() ||
                !isSameActiveVaultSession(sessionGeneration) ||
                !appActiveForTransfer()
            ) {
                webRTConnection.close();
                throw new Error(
                    t`Vault session expired. Unlock and try again.`,
                );
            }
            const webRTCDataChannel =
                webRTConnection.createDataChannel("linking");
            let connected = false;
            let iceCandidateDiscovery:
                | ReturnType<typeof createIceCandidateDiscovery>
                | undefined;

            const signalingServerConnection =
                Synchronization.initPusherInstance(signalingServer, syncId);
            const channelName = constructLinkPresenceChannelName(syncId);
            const wsChannel = signalingServerConnection.subscribe(channelName);

            const clearSignalingSetupTimeout = () => {
                if (signalingSetupTimeout !== undefined) {
                    clearTimeout(signalingSetupTimeout);
                    signalingSetupTimeout = undefined;
                }
            };

            const teardownLinkingConnections = () => {
                clearSignalingSetupTimeout();
                clearTimeout(connectTimeout);
                iceCandidateDiscovery?.cancel();
                try {
                    webRTCDataChannel.close();
                } catch {
                    // ignore
                }
                try {
                    webRTConnection.close();
                } catch {
                    // ignore
                }
                try {
                    signalingServerConnection.disconnect();
                } catch {
                    // ignore
                }
            };

            teardownRef.current = teardownLinkingConnections;

            const failActiveLinking = (
                cause: LinkFailureCause,
                technical: string,
            ) => {
                if (isRunning()) failLinking(cause, technical);
            };

            iceCandidateDiscovery = createIceCandidateDiscovery(() => {
                if (
                    teardownRef.current !== teardownLinkingConnections ||
                    !isSameActiveVaultSession(sessionGeneration) ||
                    !appActiveForTransfer() ||
                    webRTConnection.connectionState === "closed" ||
                    webRTConnection.connectionState === "connected"
                )
                    return;
                failActiveLinking(
                    "connect-failed",
                    t`Failed to generate ICE candidates.`,
                );
            });

            const reportSignalingFailure = (message: string) => {
                if (
                    signalingFailureReported ||
                    vaultTransferSentRef.current ||
                    webRTConnection.connectionState === "connected"
                ) {
                    return;
                }
                signalingFailureReported = true;
                clearSignalingSetupTimeout();
                failActiveLinking("service-unreachable", message);
            };

            signalingSetupTimeout = setTimeout(() => {
                if (
                    !signalingFailureReported &&
                    !signalingChannelReadyRef.current
                ) {
                    reportSignalingFailure(
                        t`Timed out connecting to the signaling server.`,
                    );
                }
            }, 30_000);

            webRTConnection.onconnectionstatechange = () => {
                if (webRTConnection.connectionState === "closed") {
                    iceCandidateDiscovery?.cancel();
                    return;
                }
                if (webRTConnection.connectionState === "connected") {
                    connected = true;
                    clearTimeout(connectTimeout);
                    iceCandidateDiscovery?.cancel();
                    setProgress(
                        t`Private connection established. Closing signaling…`,
                    );
                    signalingServerConnection.disconnect();
                    signalingServerConnection.unbind();
                } else if (
                    webRTConnection.connectionState === "disconnected" ||
                    webRTConnection.connectionState === "failed"
                ) {
                    if (!vaultTransferSentRef.current) {
                        failActiveLinking(
                            connected ? "connection-lost" : "connect-failed",
                            t`Private connection lost before vault transfer completed.`,
                        );
                    }
                }
            };

            webRTCDataChannel.onmessage = async (event) => {
                try {
                    const message = VaultUtilTypes.LinkReceiverKeyBundle.decode(
                        asUint8Array(event.data),
                    );
                    if (!message.ReceiverKeyBundle) return;
                    const senderBundle = requireLocalSyncKeyBundle(
                        getUnlockedVault().LinkedDevices,
                    );
                    const macValid = await verifyLinkMac(
                        linkSecret,
                        linkReceiverBundleMacBytes(
                            syncId,
                            senderBundle,
                            message.ReceiverKeyBundle,
                            message.Nonce,
                        ),
                        message.Mac,
                    );
                    if (macValid) {
                        remoteKeyBundleRef.current = message.ReceiverKeyBundle;
                        setProgress(
                            t`Receiver authenticated. Post-quantum sync key received.`,
                        );
                    }
                } catch {
                    setProgress(t`Ignored malformed link key message.`);
                }
            };

            webRTCDataChannel.onopen = async () => {
                if (
                    !isRunning() ||
                    !isSameActiveVaultSession(sessionGeneration) ||
                    !appActiveForTransfer()
                )
                    return;
                iceCandidateDiscovery?.cancel();
                setProgress(
                    t`Private channel open. Authenticating the receiving device…`,
                    STEP.authentication,
                );

                const vaultSecret = getVaultDEKFromSession();
                if (vaultSecret.isErr() || !vaultMetadata) {
                    failActiveLinking("unknown", missingVaultSecretError());
                    return;
                }

                try {
                    // The vault can change while the invitation waits.
                    const currentVault = getUnlockedVault();
                    const senderKeyBundle = requireLocalSyncKeyBundle(
                        currentVault.LinkedDevices,
                    );
                    setProgress(
                        t`Exchanging authenticated post-quantum sync keys…`,
                    );
                    const senderNonce = createNonce();
                    const senderMac = await createLinkMac(
                        linkSecret,
                        linkSenderHelloMacBytes(
                            syncId,
                            senderKeyBundle,
                            senderNonce,
                        ),
                    );
                    if (
                        !isRunning() ||
                        !isSameActiveVaultSession(sessionGeneration) ||
                        !appActiveForTransfer()
                    )
                        return;
                    webRTCDataChannel.send(
                        toArrayBuffer(
                            VaultUtilTypes.LinkSenderHello.encode({
                                Nonce: senderNonce,
                                Mac: senderMac,
                            }).finish(),
                        ),
                    );
                    setProgress(
                        t`Waiting for receiver to prove it knows the mnemonic…`,
                    );

                    const waitStartedAt = Date.now();
                    while (
                        isRunning() &&
                        !remoteKeyBundleRef.current &&
                        Date.now() - waitStartedAt < 15_000
                    ) {
                        await new Promise((resolve) => setTimeout(resolve, 50));
                    }
                    if (!isRunning()) return;

                    const remoteKeyBundle = remoteKeyBundleRef.current;
                    if (!remoteKeyBundle) {
                        failActiveLinking(
                            "unverified",
                            t`Timed out waiting for authenticated remote sync keys.`,
                        );
                        return;
                    }
                    setProgress(t`Quantum-safe sync keys exchanged.`);

                    setProgress(t`Preparing vault package…`, STEP.transfer);
                    const exportedVault = packageForLinking(
                        currentVault,
                        syncId,
                        stunServers.map((server) => server.ID),
                        turnServers.map((server) => server.ID),
                        signalingServer?.ID ?? ONLINE_SERVICES_SELECTION_ID,
                        senderKeyBundle.SyncSigningPublicKey,
                        senderKeyBundle.SyncKemPublicKey,
                    );
                    const serializedVault =
                        vaultMetadata.exportForLinking(exportedVault);

                    setProgress(
                        t`Encrypting vault for the authenticated receiver…`,
                    );
                    const { kemCiphertext, sharedSecret } = encapsulateSyncKem(
                        remoteKeyBundle.SyncKemPublicKey,
                    );
                    const transferContext = linkVaultTransferContext(
                        syncId,
                        senderKeyBundle,
                        remoteKeyBundle,
                        kemCiphertext,
                    );
                    const transferKey = await deriveAeadKey(
                        sharedSecret,
                        transferContext,
                    );
                    const sealedVault = await sealAead(
                        transferKey,
                        new Uint8Array(serializedVault),
                        transferContext,
                    );
                    const handshakeSignature = await signSyncBytes(
                        currentVault.LinkedDevices.SyncSigningPrivateKey,
                        transferContext,
                    );

                    if (
                        !isRunning() ||
                        !isSameActiveVaultSession(sessionGeneration) ||
                        !appActiveForTransfer()
                    )
                        return;

                    setProgress(t`Sending encrypted vault transfer…`);
                    webRTCDataChannel.send(
                        toArrayBuffer(
                            VaultUtilTypes.LinkVaultTransfer.encode({
                                KemCiphertext: kemCiphertext,
                                Nonce: sealedVault.nonce,
                                Ciphertext: sealedVault.ciphertext,
                                HandshakeSignature: handshakeSignature,
                            }).finish(),
                        ),
                    );
                    vaultTransferSentRef.current = true;
                    // From here on the other device can use its registration.
                    if (peerOnlineServicesDeviceId)
                        completedInvitations.current.add(
                            peerOnlineServicesDeviceId,
                        );
                    setProgress(t`Encrypted vault transfer sent.`);

                    const saveLinkedDeviceResult = await persistVaultMutation(
                        "vault.configuration",
                        (currentVault) => {
                            const updatedVault = Object.assign(
                                new Vault(),
                                currentVault,
                            );
                            updatedVault.LinkedDevices =
                                LinkedDevices.fromGeneric(
                                    currentVault.LinkedDevices,
                                );
                            const device = LinkedDevices.addLinkedDevice(
                                updatedVault.LinkedDevices,
                                t`Linked device`,
                                syncId,
                                remoteKeyBundle.SyncSigningPublicKey,
                                remoteKeyBundle.SyncKemPublicKey,
                                stunServers.map((server) => server.ID),
                                turnServers.map((server) => server.ID),
                                signalingServer?.ID,
                            );
                            device.RegisteredWithOnlineServices = registered;
                            return { vault: updatedVault, result: device.ID };
                        },
                    );
                    if (saveLinkedDeviceResult.isErr()) {
                        throw new Error(t`Failed to persist linked device.`);
                    }

                    transferRef.current = null;
                    iceCandidateDiscovery?.cancel();
                    setLinkedDeviceId(saveLinkedDeviceResult.value);
                    setDraft(null);
                    setPhase("sent");
                    // Keep the data channel alive after send. The receiver
                    // closes it after processing; navigating away also runs
                    // the normal unmount teardown.
                } catch (e) {
                    failActiveLinking(
                        vaultTransferSentRef.current
                            ? "link-not-saved"
                            : "unknown",
                        technicalText(e),
                    );
                }
            };

            webRTCDataChannel.onerror = () => {
                if (vaultTransferSentRef.current) return;
                failActiveLinking(
                    "connection-lost",
                    t`Failed to send vault data.`,
                );
            };
            webRTCDataChannel.onclose = () => {
                iceCandidateDiscovery?.cancel();
                if (vaultTransferSentRef.current) {
                    webRTConnection.close();
                    return;
                }
                webRTConnection.close();
                failActiveLinking(
                    "connection-lost",
                    t`Private channel closed early.`,
                );
            };

            webRTConnection.onicecandidate = (event) => {
                if (event.candidate) {
                    iceCandidateDiscovery?.candidateReceived();
                    wsChannel.trigger("client-link", {
                        type: "ice-candidate",
                        data: event.candidate,
                    });
                } else {
                    iceCandidateDiscovery?.gatheringCompleted();
                }
            };

            signalingServerConnection.connection.bind(
                "state_change",
                (state: {
                    current:
                        | "initialized"
                        | "connecting"
                        | "connected"
                        | "unavailable"
                        | "disconnected"
                        | "failed";
                }) => {
                    switch (state.current) {
                        case "connecting":
                            setProgress(t`Connecting to signaling server…`);
                            break;
                        case "connected":
                            setProgress(t`Connected to signaling server.`);
                            break;
                        case "failed":
                        case "unavailable":
                            reportSignalingFailure(
                                t`Could not connect to the signaling server. Check your connection settings.`,
                            );
                            break;
                        case "disconnected":
                            if (
                                webRTConnection.connectionState ===
                                    "connected" ||
                                vaultTransferSentRef.current
                            ) {
                                break;
                            }
                            reportSignalingFailure(
                                t`Lost connection to the signaling server before pairing completed.`,
                            );
                            break;
                    }
                },
            );

            signalingServerConnection.connection.bind(
                "error",
                (err: unknown) => {
                    signalingLog.error(
                        "Signaling error during device linking",
                        { channelName, syncId, error: err },
                    );
                    reportSignalingFailure(
                        t`Error while setting up private connection.`,
                    );
                },
            );

            wsChannel.bind(
                "pusher:subscription_error",
                (subStatus: unknown) => {
                    signalingLog.error(
                        "Signaling channel subscription failed",
                        {
                            channelName,
                            syncId,
                            status: subStatus,
                        },
                    );
                    reportSignalingFailure(
                        t`Failed to join the signaling channel. Check server credentials and network access.`,
                    );
                },
            );

            const connectToReceiver = async () => {
                if (!isRunning()) return;
                setProgress(
                    t`Other device found. Creating private connection…`,
                    STEP.connection,
                );
                clearTimeout(connectTimeout);
                connectTimeout = setTimeout(
                    () =>
                        failActiveLinking(
                            "connect-failed",
                            t`Couldn't connect to the other device in time.`,
                        ),
                    LINK_CONNECT_TIMEOUT_MS,
                );
                try {
                    const offer = await webRTConnection.createOffer();
                    await webRTConnection.setLocalDescription(offer);
                    wsChannel.trigger("client-link", {
                        type: "offer",
                        data: offer,
                    });
                } catch (e) {
                    failActiveLinking("connect-failed", technicalText(e));
                }
            };

            wsChannel.bind(
                "pusher:subscription_succeeded",
                (members: { count: number }) => {
                    signalingChannelReadyRef.current = true;
                    clearSignalingSetupTimeout();
                    setProgress(t`Waiting for other device…`);
                    setListening(true);
                    // On retry the other device may already be waiting.
                    if (members.count > 1) void connectToReceiver();
                },
            );

            wsChannel.bind("pusher:member_added", connectToReceiver);

            wsChannel.bind(
                "client-link",
                async (data: {
                    type: "ice-candidate" | "answer";
                    data: RTCIceCandidateInit | RTCSessionDescriptionInit;
                }) => {
                    if (data.type === "ice-candidate") {
                        await webRTConnection.addIceCandidate(
                            data.data as RTCIceCandidateInit,
                        );
                    } else if (data.type === "answer") {
                        await webRTConnection.setRemoteDescription(
                            data.data as RTCSessionDescriptionInit,
                        );
                    }
                },
            );
        } catch (e) {
            if (!isRunning()) return;
            failLinking(
                appActiveForTransfer() ? causeForError(e) : "left-app",
                technicalText(e),
            );
        }
    };

    // The package file on its way to the share sheet; a lock or leaving stops it.
    const startPackageRelease = useSecretRelease();

    const sharePackageFile = async () => {
        const release = startPackageRelease();
        const isCurrent = () =>
            release.current() && AppState.currentState === "active";
        if (!isCurrent()) {
            notify(t`Vault session expired. Unlock and try again.`);
            return;
        }
        if (!invitation?.packageB64) return;
        const parsed = LinkingPackage.fromBase64(invitation.packageB64);
        if (parsed.isErr()) {
            notify(t`Invalid package data.`);
            return;
        }
        try {
            const shared = await shareSecretFile(
                () =>
                    writeSecretTempFile(
                        LINK_FILE_EXTENSION,
                        uint8ToBase64(parsed.value.toBinary()),
                        FileSystem.EncodingType.Base64,
                    ),
                {
                    isCurrent,
                    // The share sheet takes the app out of the foreground; that
                    // trip must not count as leaving the transfer.
                    beforeShare: () => {
                        externalHandoffRef.current = true;
                    },
                    mimeType: "application/octet-stream",
                    dialogTitle: t`Share Cryptex link package`,
                },
            );
            if (shared === "unavailable")
                notify(t`Sharing is not available on this device.`);
        } catch {
            notify(t`Could not share the link package.`);
        } finally {
            // Some share sheets never leave the active state; don't keep the
            // exemption around for an unrelated trip to the background.
            if (AppState.currentState === "active")
                externalHandoffRef.current = false;
        }
    };

    const copyInvitation = async () => {
        if (!invitation?.packageB64) return;
        if (!(await copyTextToClipboard(invitation.packageB64))) {
            notify(t`Could not copy the invitation.`);
            return;
        }
        // The user is about to paste it into another app.
        externalHandoffRef.current = true;
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
    };

    const refreshAccountAccess = async () => {
        setRefreshingAccess(true);
        try {
            await ensureFreshOnlineServicesSession();
            await syncOnlineServicesRemoteConfiguration();
        } catch (error) {
            onlineServicesLog.warn("Could not refresh the account", { error });
        } finally {
            setRefreshingAccess(false);
        }
    };

    useEffect(() => {
        if (focused && accessIssue) void refreshAccountAccess();
        else setRefreshingAccess(false);
        // Refresh on focus only. A failed refresh can leave the same issue.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [focused]);

    const toggleId = (list: string[], id: string): string[] => {
        if (list.includes(id)) {
            return list.filter((entry) => entry !== id);
        }
        return [...list, id];
    };

    const stopLinking = async () => {
        // The receiver may already have the vault while we save the link.
        if (vaultTransferSentRef.current) {
            setStopDialogOpen(false);
            return;
        }
        setStopping(true);
        const revoked = await revokeInvitation();
        router.back();
        if (revoked)
            showBackgroundSnackbar(
                t`Linking cancelled. The invitation can no longer be used.`,
            );
    };

    const applyConnection = async (next: InvitationOptions) => {
        setDraft(null);
        setChosen(next);
        setPhase("creating");
        await revokeInvitation();
        setInvitation(null);
        setPhase("idle");
    };

    const retryTransfer = () => {
        // Online Services invitations are revoked on failure; others can be reused.
        if (!invitation) {
            setPhase("idle");
            return;
        }
        resetTransferProgress();
        void startLiveTransfer(invitation);
    };

    const finish = async () => {
        const name = deviceName.trim();
        if (name) {
            setSavingName(true);
            try {
                await saveDeviceConfig({ ID: linkedDeviceId, Name: name });
            } catch {
                setSavingName(false);
                notify(
                    t`Couldn't save the name. You can set it later under Devices.`,
                );
                setDeviceName("");
                return;
            }
        }
        router.dismissTo("/(app)/(tabs)/devices");
    };

    const goBack = () => {
        if (qrFullscreen) setQrFullscreen(false);
        else if (phase === "sent") void finish();
        else if (phase === "live") setStopDialogOpen(true);
        else {
            if (phase === "creating") void revokeInvitation();
            router.back();
        }
    };

    useEffect(() => {
        if (phase !== "live") return;
        void activateKeepAwakeAsync(KEEP_AWAKE_TAG).catch(() => undefined);
        return () => {
            void deactivateKeepAwake(KEEP_AWAKE_TAG).catch(() => undefined);
        };
    }, [phase]);

    // The QR is only useful until the receiver connects.
    useEffect(() => {
        if (joined) {
            setQrFullscreen(false);
            setDraft(null);
        }
    }, [joined]);

    useEffect(() => {
        if (!qrFullscreen) return;
        let previous: number | null = null;
        // Window brightness only: no system setting changes, no permission.
        const applied = (async () => {
            try {
                previous = await Brightness.getBrightnessAsync();
                await Brightness.setBrightnessAsync(1);
            } catch {
                // Brightness is a convenience; the QR still works without it.
            }
        })();
        const back = BackHandler.addEventListener("hardwareBackPress", () => {
            setQrFullscreen(false);
            return true;
        });
        return () => {
            back.remove();
            void applied
                .then(() =>
                    Platform.OS === "android"
                        ? Brightness.restoreSystemBrightnessAsync()
                        : previous !== null
                          ? Brightness.setBrightnessAsync(previous)
                          : undefined,
                )
                .catch(() => undefined);
        };
    }, [qrFullscreen]);

    const { width: windowWidth, height: windowHeight } = useWindowDimensions();
    const fullscreenQrSize = Math.min(windowWidth, windowHeight) - 48;

    // Replacing the screen starts a fresh attempt.
    const switchToOwnServers = () =>
        router.replace({
            pathname: "/(app)/devices/link-send",
            params: { connection: "own" },
        });
    const openServerSettings = () => router.push("/(app)/devices/connectivity");
    const manageServers = () => {
        // The old invitation still contains the previous server settings.
        if (phase === "failed") {
            setInvitation(null);
            setFailure((current) => current && { ...current, revoked: true });
        }
        openServerSettings();
    };

    const accessCopy: Record<
        InvitationAccessIssue,
        { title: string; message: string }
    > = {
        "signed-out": {
            title: t`Your account isn't connected`,
            message: t`Check your internet connection and try again. You can also reconnect it under Account.`,
        },
        "not-root": {
            title: t`Use your root device`,
            message: t`Only a root device of your account can add devices through Online Services. Create the invitation there instead.`,
        },
        unavailable: {
            title: t`Online Services can't add another device`,
            message: t`Your plan doesn't include linking, or you've reached its device limit. Check both under Account.`,
        },
    };

    const qrValue = qrFrames[activeFrameIndex];
    const frameNumber = activeFrameIndex + 1;
    const frameCount = qrFrames.length;

    const content = () => {
        if (phase === "sent")
            return (
                <View className="gap-6">
                    <LinkOutcome
                        tone="success"
                        title={t`Vault sent`}
                        description={t`If the other device is new, it now asks for a master password. After that the two can sync.`}
                    />
                    <View>
                        <UnlockedLabel>{t`Name the other device`}</UnlockedLabel>
                        <UnlockedInput
                            value={deviceName}
                            onChangeText={setDeviceName}
                            autoCapitalize="words"
                            placeholder={t`e.g. Laptop`}
                            accessibilityLabel={t`Name the other device`}
                            testID="link-device-name"
                            maxLength={150}
                            returnKeyType="done"
                            onSubmitEditing={() => void finish()}
                        />
                        <UnlockedText className="mt-2 text-xs leading-[18px] text-muted-foreground">
                            {t`This is how it appears under Devices.`}
                        </UnlockedText>
                    </View>
                    <UnlockedButton
                        loading={savingName}
                        onPress={() => void finish()}
                    >
                        {t`Done`}
                    </UnlockedButton>
                </View>
            );
        if (phase === "failed" && failure)
            return (
                <LinkingFailure
                    failure={failure}
                    outcome={
                        failure.cause === "link-not-saved"
                            ? undefined
                            : t`Your vault was not sent.`
                    }
                    note={
                        invitation
                            ? t`The same code still works. Try again here first, then on the other device.`
                            : failure.revoked
                              ? t`The code you showed no longer works. Create a new one and scan it on the other device.`
                              : undefined
                    }
                    actionLabel={
                        failure.revoked
                            ? t`Create new invitation`
                            : t`Try again`
                    }
                    onAction={retryTransfer}
                    secondaryLabel={
                        failure.cause !== "service-unreachable" &&
                        failure.cause !== "connect-failed"
                            ? undefined
                            : !online
                              ? t`Change connection`
                              : hasOwnServers
                                ? t`Use your own servers`
                                : undefined
                    }
                    onSecondary={
                        online ? switchToOwnServers : () => setDraft(options)
                    }
                    activity={activity}
                />
            );
        if (phase === "live" && joined)
            return (
                <LinkingProgress
                    steps={SEND_PROGRESS}
                    current={sendStep}
                    activity={activity}
                    onCancel={() => setStopDialogOpen(true)}
                />
            );
        if (phase === "live" && invitation)
            return (
                <View className="gap-4">
                    <Instruction number={1}>
                        {t`On the other device, open Cryptex Vault and choose Use invitation.`}
                    </Instruction>
                    <Instruction
                        number={2}
                    >{t`Scan this code there.`}</Instruction>
                    <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={t`Show QR code full screen`}
                        disabled={!qrValue}
                        onPress={() => setQrFullscreen(true)}
                        className="items-center"
                    >
                        <View className="h-[224px] w-[224px] items-center justify-center rounded-md bg-white">
                            {qrValue ? (
                                <QRCode value={qrValue} size={200} />
                            ) : (
                                <UnlockedText className="text-xs text-[#5b6274]">
                                    {t`Preparing QR code…`}
                                </UnlockedText>
                            )}
                        </View>
                        <View className="mt-2 flex-row items-center gap-2">
                            <Maximize2 size={13} color={colors.muted} />
                            <UnlockedText className="text-xs text-muted-foreground">
                                {t`Tap to enlarge`}
                            </UnlockedText>
                            {frameCount > 1 ? (
                                <UnlockedText className="ml-3 text-xs text-muted-foreground">
                                    {t`Part ${frameNumber} of ${frameCount}`}
                                </UnlockedText>
                            ) : null}
                        </View>
                    </Pressable>
                    <Instruction number={3}>
                        {t`Enter these words when it asks.`}
                    </Instruction>
                    <VerificationWords phrase={invitation.mnemonic} />
                    <View className="flex-row gap-3">
                        <UnlockedButton
                            className="flex-1"
                            variant="outline"
                            onPress={() => void sharePackageFile()}
                        >
                            {t`Share file`}
                        </UnlockedButton>
                        <UnlockedButton
                            className="flex-1"
                            variant="outline"
                            onPress={() => void copyInvitation()}
                        >
                            {copied ? t`Copied` : t`Copy invitation`}
                        </UnlockedButton>
                    </View>
                    <View
                        className="min-h-[44px] flex-row items-center gap-3"
                        accessibilityLiveRegion="polite"
                    >
                        <MovingBlocks />
                        <UnlockedText className="flex-1 text-[13px] leading-5 text-muted-foreground">
                            {listening
                                ? t`Waiting for the other device. Keep this screen open.`
                                : t`Connecting…`}
                        </UnlockedText>
                    </View>
                    <LinkNote>
                        {getCachedAutoLockMinutes() > 0
                            ? t`The code works for ${INVITATION_LIFETIME_MINUTES} minutes. Auto-lock is paused while you wait.`
                            : t`The code works for ${INVITATION_LIFETIME_MINUTES} minutes.`}
                    </LinkNote>
                    {online && !permissions?.canPromoteDevices ? null : (
                        <View className="border-t border-border">
                            {online ? (
                                <UnlockedMenuRow
                                    icon={ShieldCheck}
                                    title={t`Root access`}
                                    subtitle={t`Let the other device manage your account.`}
                                    value={options.makeRoot ? t`On` : t`Off`}
                                    onPress={() => setDraft(options)}
                                />
                            ) : (
                                <UnlockedMenuRow
                                    icon={Settings2}
                                    title={t({
                                        message: "Connection",
                                        comment:
                                            "Row label; the value is the signaling server's name",
                                    })}
                                    subtitle={t`Servers for this invitation`}
                                    value={
                                        invitation.signalingServer?.Name ||
                                        invitation.signalingServer?.Host
                                    }
                                    onPress={() => setDraft(options)}
                                />
                            )}
                        </View>
                    )}
                </View>
            );
        if (phase === "idle" && !canConnect(options))
            return (
                <View>
                    <InvitationHeader title={t`Add your servers first`}>
                        {t`Your devices find each other through a signaling server and connect through a STUN or TURN server, even on the same Wi-Fi. The invitation appears here once you've added both.`}
                    </InvitationHeader>
                    <UnlockedMenuRow
                        icon={Settings}
                        title={t`Connection settings`}
                        subtitle={t`Add a signaling server and a STUN or TURN server.`}
                        onPress={openServerSettings}
                    />
                    <SectionLabel>{t`Only need a copy?`}</SectionLabel>
                    <UnlockedMenuRow
                        icon={FileDown}
                        title={t`Move a copy with a file`}
                        subtitle={t`Save an encrypted backup and restore it on the other device. The two copies won't sync.`}
                        onPress={() =>
                            router.push({
                                pathname: "/(app)/settings/import-export",
                                params: { pane: "encrypted" },
                            })
                        }
                    />
                </View>
            );
        if (phase === "idle" && accessIssue && !refreshingAccess) {
            const { title, message } = accessCopy[accessIssue];
            return (
                <View>
                    <InvitationHeader title={title}>{message}</InvitationHeader>
                    <UnlockedMenuRow
                        icon={Server}
                        title={t`Your own servers`}
                        subtitle={
                            hasOwnServers
                                ? t`Use them for this invitation.`
                                : t`Add a signaling server and a STUN or TURN server.`
                        }
                        onPress={switchToOwnServers}
                    />
                    <View className="mt-6 gap-3">
                        <UnlockedButton
                            onPress={() => void refreshAccountAccess()}
                        >
                            {t`Try again`}
                        </UnlockedButton>
                        {accessIssue === "not-root" ? null : (
                            <UnlockedButton
                                variant="outline"
                                onPress={() =>
                                    router.dismissTo("/(app)/(tabs)/account")
                                }
                            >
                                {t`Open Account`}
                            </UnlockedButton>
                        )}
                    </View>
                </View>
            );
        }
        return (
            <View className="grow items-center justify-center gap-4">
                <MovingBlocks />
                <UnlockedText
                    accessibilityLiveRegion="polite"
                    className="text-center text-sm text-muted-foreground"
                >
                    {phase === "idle" && accessIssue
                        ? t`Checking your account…`
                        : t`Creating invitation…`}
                </UnlockedText>
            </View>
        );
    };

    return (
        <View style={{ flex: 1 }}>
            <Screen
                scroll
                className="grow"
                edges={["top", "left", "right", "bottom"]}
                taskTitle={
                    phase === "sent" ? t`Device linked` : t`Create invitation`
                }
                onTaskBack={goBack}
                contentContainerClassName="px-[20px] pb-[96px] pt-[24px]"
            >
                {content()}

                <Dialog
                    open={!!draft && focused}
                    onOpenChange={(open) => {
                        if (!open) setDraft(null);
                    }}
                    placement="bottom"
                    scroll
                >
                    <DialogHeader>
                        <UnlockedDialogTitle>
                            {online ? t`Root access` : t`Invitation connection`}
                        </UnlockedDialogTitle>
                    </DialogHeader>
                    {draft ? (
                        <View>
                            <UnlockedText className="text-[13px] leading-5 text-muted-foreground">
                                {t`Changing this creates a new invitation. The current code stops working.`}
                            </UnlockedText>
                            {online ? (
                                <SwitchRow
                                    title={t`Make linked device root`}
                                    subtitle={t`Root devices can manage account devices, recovery, and account deletion.`}
                                    value={draft.makeRoot}
                                    onValueChange={(makeRoot) =>
                                        setDraft({ ...draft, makeRoot })
                                    }
                                />
                            ) : (
                                <>
                                    {linkedDevices.SignalingServers.length ? (
                                        <SectionLabel>{t`Signaling server`}</SectionLabel>
                                    ) : null}
                                    {linkedDevices.SignalingServers.map(
                                        (server) => (
                                            <RadioRow
                                                key={server.ID}
                                                title={
                                                    server.Name || server.Host
                                                }
                                                selected={
                                                    draft.signalingServerID ===
                                                    server.ID
                                                }
                                                onPress={() =>
                                                    setDraft({
                                                        ...draft,
                                                        signalingServerID:
                                                            server.ID,
                                                    })
                                                }
                                            />
                                        ),
                                    )}
                                    {linkedDevices.STUNServers.length ||
                                    linkedDevices.TURNServers.length ? (
                                        <SectionLabel>{t`Connection paths`}</SectionLabel>
                                    ) : null}
                                    {linkedDevices.STUNServers.map((server) => (
                                        <SwitchRow
                                            key={server.ID}
                                            title={server.Name || server.Host}
                                            // i18n-ignore: protocol name
                                            subtitle="STUN"
                                            value={draft.stunServerIDs.includes(
                                                server.ID,
                                            )}
                                            onValueChange={() =>
                                                setDraft({
                                                    ...draft,
                                                    stunServerIDs: toggleId(
                                                        draft.stunServerIDs,
                                                        server.ID,
                                                    ),
                                                })
                                            }
                                        />
                                    ))}
                                    {linkedDevices.TURNServers.map((server) => (
                                        <SwitchRow
                                            key={server.ID}
                                            title={server.Name || server.Host}
                                            // i18n-ignore: protocol name
                                            subtitle="TURN"
                                            value={draft.turnServerIDs.includes(
                                                server.ID,
                                            )}
                                            onValueChange={() =>
                                                setDraft({
                                                    ...draft,
                                                    turnServerIDs: toggleId(
                                                        draft.turnServerIDs,
                                                        server.ID,
                                                    ),
                                                })
                                            }
                                        />
                                    ))}
                                    <UnlockedMenuRow
                                        icon={Settings}
                                        title={t`Manage your servers`}
                                        subtitle={t`Add STUN, TURN, or signaling services`}
                                        onPress={manageServers}
                                    />
                                </>
                            )}
                            {canConnect(draft) ? null : (
                                <InlineNotice
                                    className="mt-4"
                                    tone="warning"
                                    message={t`Select signaling plus at least one STUN or TURN connection path.`}
                                />
                            )}
                            <UnlockedButton
                                className="mt-6"
                                disabled={!canConnect(draft)}
                                onPress={() => void applyConnection(draft)}
                            >
                                {t`Create new invitation`}
                            </UnlockedButton>
                        </View>
                    ) : null}
                </Dialog>

                <Dialog
                    open={stopDialogOpen && phase === "live"}
                    onOpenChange={setStopDialogOpen}
                    placement="bottom"
                >
                    <DialogHeader>
                        <UnlockedDialogTitle>{t`Stop linking?`}</UnlockedDialogTitle>
                        <DialogDescription>
                            {t`The other device will not be able to use this invitation. You can create a new one at any time.`}
                        </DialogDescription>
                    </DialogHeader>
                    <UnlockedButton
                        variant="secondary"
                        disabled={stopping}
                        onPress={() => setStopDialogOpen(false)}
                    >
                        {t`Keep linking`}
                    </UnlockedButton>
                    <UnlockedButton
                        variant="destructive"
                        loading={stopping}
                        onPress={() => void stopLinking()}
                    >
                        {t`Stop linking`}
                    </UnlockedButton>
                </Dialog>
            </Screen>
            {qrFullscreen && qrValue ? (
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t`Close full-screen QR code`}
                    onPress={() => setQrFullscreen(false)}
                    style={{
                        position: "absolute",
                        top: 0,
                        right: 0,
                        bottom: 0,
                        left: 0,
                        zIndex: 10,
                        elevation: 10,
                        backgroundColor: "#ffffff",
                        alignItems: "center",
                        justifyContent: "center",
                        gap: 20,
                    }}
                >
                    <QRCode value={qrValue} size={fullscreenQrSize} />
                    <View style={{ alignItems: "center", gap: 6 }}>
                        {frameCount > 1 ? (
                            <UnlockedText
                                style={{ color: "#111520", fontSize: 14 }}
                            >
                                {t`Part ${frameNumber} of ${frameCount}`}
                            </UnlockedText>
                        ) : null}
                        <View
                            style={{
                                flexDirection: "row",
                                alignItems: "center",
                                gap: 6,
                            }}
                        >
                            <X size={14} color="#5b6274" />
                            <UnlockedText
                                style={{ color: "#5b6274", fontSize: 13 }}
                            >
                                {t`Tap anywhere to close`}
                            </UnlockedText>
                        </View>
                    </View>
                </Pressable>
            ) : null}
        </View>
    );
}
