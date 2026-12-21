import {
    useCallback,
    useEffect,
    useRef,
    useState,
    type RefObject,
} from "react";
import {
    AppState,
    Linking,
    Platform,
    Pressable,
    View,
    type TextInputInstance,
} from "react-native";
import { router, useNavigation } from "expo-router";
import { useIsFocused, usePreventRemove } from "expo-router/react-navigation";
import { useAtomValue, useSetAtom } from "jotai";
import { QrCode } from "lucide-react-native";
import * as DocumentPicker from "expo-document-picker";
import {
    CameraView,
    useCameraPermissions,
    type BarcodeScanningResult,
} from "expo-camera";
import { ulid } from "ulidx";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";

import { type ChunkedQRCodeProgress } from "@ui/lib/chunked-qr";
import { createQrScanSession } from "@/utils/qr-scan-session";

import {
    LinkingPackage,
    LinkingProcessController,
    LinkingProcessState,
    LinkingProcessStep,
    type LinkingProcessStatus,
} from "@cryptex-industries/vault-core/vault-utils/linking";
import { ensureSyncKemKeypair } from "@cryptex-industries/vault-core/vault-utils/post-quantum-kem";
import { ensureSyncSigningKeypair } from "@cryptex-industries/vault-core/vault-utils/sync-signing";
import { KeyDerivationConfig_Argon2ID } from "@cryptex-industries/vault-core/vault-utils/encryption";
import { openEnvelopeBlob } from "@cryptex-industries/vault-core/vault-utils/vault-envelope-ops";
import { saveVault, VaultMetadata } from "@/app_lib/vault-utils/storage";
import {
    LinkedDevices,
    OnlineServices,
    Vault,
} from "@cryptex-industries/vault-core/vault-utils/vault";
import {
    establishOnlineServicesSession,
    logoutOnlineServicesSession,
    setOnlineServicesSessionIdentityTransition,
    syncOnlineServicesRemoteConfiguration,
} from "@/app_lib/auth-session";
import { deleteOnlineServicesAccount } from "@/app_lib/online-services-account";
import * as VaultUtilTypes from "@cryptex-industries/vault-core/proto";
import { base64ToUint8 } from "@cryptex-industries/vault-core/encoding";
import { readPickedImportFile } from "@/utils/mobile-import-picker";
import { ensureSecretTempFilesReady } from "@/utils/secret-temp-files";
import {
    clearOnlineServicesSession,
    getUnlockedVault,
    isVaultUnlockedAtom,
    onlineServicesDataAtom,
    onlineServicesStore,
    setOnlineServicesData,
    unlockedVaultAtom,
    unlockedVaultMetadataAtom,
    vaultStore,
} from "@/utils/atoms";
import {
    getVaultSessionGeneration,
    isSameActiveVaultSession,
    setVaultDEKInSessionForMetadata,
} from "@/utils/vault-session";
import { holdAutoLock } from "@/utils/session-timeout";
import { persistVaultMutation } from "@/utils/vault-mutations";
import {
    createLinkedVaultEnvelope,
    type LinkedVaultEnvelopeResult,
} from "@/utils/linked-vault-envelope";
import {
    ensureActiveVaultSyncKeyMaterial,
    mergeReceivedVaultIntoActive,
    receiverSyncKeyMaterial,
    type ReceiveMergeSummary,
    type ReceiverSyncKeyMaterial,
} from "@/utils/link-merge";
import { decodeReceivedVault } from "@/utils/received-vault";
import { linkingLogText } from "@/utils/linking-messages";
import { onlineServicesLog } from "@/utils/logging";
import { Screen } from "@/components/screen";
import {
    UnlockedButton,
    UnlockedDialogTitle,
    UnlockedInput,
    UnlockedLabel,
    UnlockedText,
    VaultLockScreen,
} from "@/components/unlocked/unlocked-ui";
import { Button } from "@/components/ui/button";
import { InlineNotice } from "@/components/inline-notice";
import { InvitationHeader } from "@/components/invitation-header";
import { LinkResult } from "@/components/link-result";
import { showBackgroundSnackbar, useSnackbar } from "@/components/snackbar";
import { VaultEntryFieldError } from "@/components/vault-entry-ui";
import {
    LinkingFailure,
    LinkingProgress,
    LinkNote,
    type LinkActivityEntry,
    type LinkStep,
} from "@/components/linking-progress";
import { VerificationWordsInput } from "@/components/verification-words-input";
import { PasswordStrengthMeter } from "@/components/vault/password-strength-meter";
import { SecretReveal } from "@/components/vault-security/secret-reveal";
import {
    choiceToSource,
    AdditionalKeyProtectionOptions,
    type AdditionalKeyProtectionChoice,
} from "@/components/vault-security/additional-key-protection-options";
import { useVaultScreenPrivacy } from "@/hooks/use-vault-screen-privacy";
import { useAutoLock } from "@/hooks/use-auto-lock";
import { vaultLockStateAtom } from "@/utils/vault-lock";
import { shouldCancelReceiveLinkOnBackground } from "@/utils/link-receive-background";
import {
    causeForError,
    causeForLinkingCode,
    causeForSignInError,
    LINK_LOCK_HOLD_MS,
    receiveNextStep,
    technicalText,
    type LinkFailure,
    type LinkFailureCause,
    type ReceiveNextStep,
} from "@/utils/link-failure";
import {
    readVerificationWords,
    VERIFICATION_WORD_COUNT,
} from "@/utils/verification-words";
import { colors } from "@/theme";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";

type Stage =
    | "input"
    | "linking"
    | "passphrase"
    | "recovery"
    | "done"
    | "failed";

type InputMethod = "scan" | "paste" | "file";

type ConfirmRequest = {
    title: string;
    description: string;
    cancelLabel: string;
    confirmLabel?: string;
    onConfirm?: () => void;
};

type OsOverwriteChoice = "cancel" | "keep" | "delete";

type PendingLinkedSave = {
    metadata: VaultMetadata;
    vault: Vault;
    envelope: LinkedVaultEnvelopeResult;
    dek: CryptoKey;
};

const RECEIVE_PROGRESS: LinkStep[] = [
    {
        title: msg`Open the invitation`,
        detail: msg`Getting this device ready.`,
    },
    {
        title: msg`Find the other device`,
        detail: msg`Waiting for it to answer.`,
    },
    {
        title: msg`Connect privately`,
        detail: msg`Setting up a direct, encrypted connection.`,
    },
    {
        title: msg`Receive your vault`,
        detail: msg`Receiving the vault and checking it.`,
    },
];
const STEP = { invitation: 0, find: 1, connect: 2, receive: 3 };

function receiveStep(step: LinkingProcessStep): number {
    switch (step) {
        case LinkingProcessStep.Signaling:
        case LinkingProcessStep.SignalingWaitingOtherDevice:
            return STEP.find;
        case LinkingProcessStep.DirectConnection:
        case LinkingProcessStep.SignalingCleanup:
            return STEP.connect;
        default:
            return STEP.receive;
    }
}

const DEFAULT_MEM_LIMIT = 128;
const DEFAULT_OPS_LIMIT = 3;

function LinkReceiveContent({ embedded = false }: { embedded?: boolean }) {
    const { t } = useLingui();
    const navigation = useNavigation();
    const unlocked = useAtomValue(isVaultUnlockedAtom);
    const unlockedVault = useAtomValue(unlockedVaultAtom);
    const setUnlockedVault = useSetAtom(unlockedVaultAtom);
    const setUnlockedVaultMetadata = useSetAtom(unlockedVaultMetadataAtom);

    // Merge into the unlocked vault instead of creating a second local vault.
    const mergeMode = unlocked;

    const [permission, requestPermission] = useCameraPermissions();
    const isFocused = useIsFocused();
    const cameraRef = useRef<CameraView>(null);
    const [method, setInputMethod] = useState<InputMethod | null>(null);
    const [qrChunkProgress, setQrChunkProgress] =
        useState<ChunkedQRCodeProgress | null>(null);
    const scanSessionRef = useRef<ReturnType<
        typeof createQrScanSession
    > | null>(null);
    const [scanEpoch, setScanEpoch] = useState(0);
    const cancelScan = useCallback(() => {
        scanSessionRef.current?.cancel();
        scanSessionRef.current = null;
        setQrChunkProgress(null);
    }, []);
    const setMethod = (next: InputMethod | null) => {
        if (next !== "scan") cancelScan();
        setInputMethod(next);
    };

    useEffect(() => {
        const stopScanning = () => {
            cancelScan();
            void cameraRef.current?.pausePreview().catch(() => {
                // The native view may already have been removed by navigation.
            });
            setInputMethod((current) => (current === "scan" ? null : current));
        };
        const unsubscribe = navigation.addListener("blur", stopScanning);
        return () => {
            unsubscribe();
            stopScanning();
        };
    }, [navigation, cancelScan]);
    const [mnemonic, setMnemonic] = useState("");
    const [pasteDraft, setPasteDraft] = useState("");
    const [invitation, setInvitation] = useState<LinkingPackage | null>(null);
    const [stage, setStage] = useState<Stage>("input");
    const [validatingInvitation, setValidatingInvitation] = useState(false);
    const [confirmRequest, setConfirmRequest] = useState<ConfirmRequest | null>(
        null,
    );
    const { show: notify } = useSnackbar("link-receive");
    const [fieldErrors, setFieldErrors] = useState({
        paste: "",
        mnemonic: "",
        vaultName: "",
        password: "",
        confirm: "",
    });
    const [cameraError, setCameraError] = useState("");
    const [vaultName, setVaultName] = useState(() => t`Linked vault`);
    const [password, setPassword] = useState("");
    const [confirm, setConfirm] = useState("");
    const [additionalKeyProtectionChoice, setAdditionalKeyProtectionChoice] =
        useState<AdditionalKeyProtectionChoice>("none");
    const [saving, setSaving] = useState(false);
    const [recoveryCode, setRecoveryCode] = useState<string | null>(null);
    const [protectionPhrase, setProtectionPhrase] = useState<string | null>(
        null,
    );
    const [recoveryAck, setRecoveryAck] = useState(false);
    const [additionalKeyProtectionAck, setAdditionalKeyProtectionAck] =
        useState(false);
    const [saveWarning, setSaveWarning] = useState("");
    const [hasUnsavedReceivedVault, setHasUnsavedReceivedVault] =
        useState(false);
    const [allowNavigation, setAllowNavigation] = useState(false);
    const [mergeSummary, setMergeSummary] =
        useState<ReceiveMergeSummary | null>(null);
    const [osOverwriteOpen, setOsOverwriteOpen] = useState(false);
    const [pendingOsOverwrite, setPendingOsOverwrite] =
        useState<OnlineServices | null>(null);
    const [osOverwriteCanDelete, setOsOverwriteCanDelete] = useState(false);
    const [step, setStep] = useState(STEP.invitation);
    const [linkActivity, setLinkActivity] = useState<LinkActivityEntry[]>([]);
    const [linkDeadline, setLinkDeadline] = useState<number | null>(null);
    const [failure, setFailure] = useState<
        (LinkFailure & { next: ReceiveNextStep }) | null
    >(null);

    const controllerRef = useRef<LinkingProcessController | null>(null);
    const receivedVaultRef = useRef<Uint8Array | null>(null);
    const pendingSyncKeysRef = useRef<ReceiverSyncKeyMaterial | null>(null);
    const senderKeyBundleRef = useRef<VaultUtilTypes.SyncKeyBundle | null>(
        null,
    );
    const onlineServicesRef = useRef<OnlineServices | null>(null);
    /** An Online Services invitation. The sender removes its device on failure. */
    const invitationHasDeviceRef = useRef(false);
    const completedRef = useRef(false);
    const failedRef = useRef(false);
    const osOverwriteResolverRef = useRef<
        ((choice: OsOverwriteChoice) => void) | null
    >(null);
    const pendingLinkedSaveRef = useRef<PendingLinkedSave | null>(null);
    const sealInFlightRef = useRef(false);
    const saveInFlightRef = useRef(false);
    const linkAttemptRef = useRef(0);
    const sessionTransitionAttemptRef = useRef<number | null>(null);
    const linkStartedAtRef = useRef(0);
    const linkActivityIdRef = useRef(0);
    const pasteRef = useRef<TextInputInstance>(null);
    const mnemonicRef = useRef<TextInputInstance>(null);
    const vaultNameRef = useRef<TextInputInstance>(null);
    const passwordRef = useRef<TextInputInstance>(null);
    const confirmRef = useRef<TextInputInstance>(null);

    const beginSessionTransition = (attempt: number) => {
        if (!mergeMode) return;
        sessionTransitionAttemptRef.current = attempt;
        setOnlineServicesSessionIdentityTransition(true);
    };

    const finishSessionTransition = (attempt: number) => {
        if (!mergeMode || sessionTransitionAttemptRef.current !== attempt)
            return;
        sessionTransitionAttemptRef.current = null;
        setOnlineServicesSessionIdentityTransition(false);
    };

    const finishCurrentSessionTransition = () => {
        const attempt = sessionTransitionAttemptRef.current;
        if (attempt != null) finishSessionTransition(attempt);
    };

    const setFieldError = (
        field: keyof typeof fieldErrors,
        message: string,
        ref: RefObject<TextInputInstance | null>,
    ) => {
        setFieldErrors((current) => ({ ...current, [field]: message }));
        requestAnimationFrame(() => ref.current?.focus());
    };

    const clearFieldError = (field: keyof typeof fieldErrors) => {
        setFieldErrors((current) =>
            current[field] ? { ...current, [field]: "" } : current,
        );
    };

    usePreventRemove(
        !allowNavigation && (recoveryCode != null || hasUnsavedReceivedVault),
        ({ data }) => {
            if (recoveryCode != null) {
                setConfirmRequest({
                    title: t`Finish saving your vault`,
                    description: t`Save the recovery details before leaving this screen.`,
                    cancelLabel: t`Continue setup`,
                });
                return;
            }
            setConfirmRequest({
                title: t`Discard received vault?`,
                description: t`This received copy has not been saved. Leaving means you will need to repeat the live transfer. The sending vault is not changed.`,
                cancelLabel: t`Keep setting up`,
                confirmLabel: t`Discard`,
                onConfirm: () => {
                    receivedVaultRef.current = null;
                    pendingLinkedSaveRef.current = null;
                    setHasUnsavedReceivedVault(false);
                    requestAnimationFrame(() =>
                        navigation.dispatch(data.action),
                    );
                },
            });
        },
    );

    useEffect(() => {
        return () => {
            if (mergeMode) setOnlineServicesSessionIdentityTransition(false);
            sessionTransitionAttemptRef.current = null;
            linkAttemptRef.current += 1;
            controllerRef.current?.abortWaitingForDevice();
            controllerRef.current = null;
            forgetInvitationSession();
            receivedVaultRef.current = null;
            pendingLinkedSaveRef.current = null;
            if (osOverwriteResolverRef.current) {
                osOverwriteResolverRef.current("cancel");
                osOverwriteResolverRef.current = null;
            }
        };
        // forgetInvitationSession only uses refs and stores.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [mergeMode]);

    useEffect(() => {
        // A lock would break the link or undo the merge.
        if (mergeMode && stage === "linking")
            return holdAutoLock(LINK_LOCK_HOLD_MS);
    }, [mergeMode, stage]);

    useEffect(() => {
        const subscription = AppState.addEventListener("change", (state) => {
            if (
                !shouldCancelReceiveLinkOnBackground(
                    state,
                    validatingInvitation,
                    controllerRef.current !== null,
                )
            )
                return;
            linkAttemptRef.current += 1;
            if (validatingInvitation) {
                // Nothing has been contacted yet, so the words can stay.
                setValidatingInvitation(false);
                setStage("input");
                finishCurrentSessionTransition();
                return;
            }
            receivedVaultRef.current = null;
            setHasUnsavedReceivedVault(false);
            failLinking(
                "left-app",
                t`Live transfer stopped while the app was in the background.`,
            );
        });
        return () => subscription.remove();
        // The controller ref contains the current transfer; state only tracks validation.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [validatingInvitation]);

    const acceptInvitation = (
        data: string | Uint8Array,
        onInvalid: (message: string) => void = notify,
    ) => {
        try {
            let parsed: LinkingPackage;
            if (typeof data === "string") {
                const result = LinkingPackage.fromBase64(data);
                if (result.isErr()) throw new Error(result.error);
                parsed = result.value;
            } else {
                parsed = LinkingPackage.fromBinary(data);
            }
            if (
                parsed.Blob.length === 0 ||
                base64ToUint8(parsed.Salt).length !== 16 ||
                base64ToUint8(parsed.HeaderIV).length !== 24
            ) {
                throw new Error("LINK_INVITATION_FIELDS_INVALID");
            }
            // A file can finish loading after the user picks another invitation.
            setInvitation((current) => current ?? parsed);
            setMethod(null);
            return true;
        } catch {
            onInvalid(t`This isn't a Cryptex Vault invitation.`);
            return false;
        }
    };

    const pickLinkFile = async () => {
        setMethod("file");
        try {
            await ensureSecretTempFilesReady();
            const result = await DocumentPicker.getDocumentAsync({
                copyToCacheDirectory: true,
                type: "*/*",
            });
            if (result.canceled || !result.assets?.[0]) {
                setMethod(null);
                return;
            }
            const picked = await readPickedImportFile(result.assets[0]);
            if (acceptInvitation(picked.bytes)) {
                setPasteDraft("");
            } else {
                setMethod(null);
            }
        } catch {
            notify(t`Could not read this file.`);
            setMethod(null);
        }
    };

    const startScan = async () => {
        cancelScan();
        setScanEpoch((epoch) => epoch + 1);
        scanSessionRef.current = createQrScanSession(
            setQrChunkProgress,
            (base64) => {
                if (!navigation.isFocused()) return;
                acceptInvitation(base64, setCameraError);
            },
        );
        setCameraError("");
        setMethod("scan");
        // The user may have allowed camera access in system settings.
        if (!permission?.granted) await requestPermission();
    };

    // On the locked tab, wait for a tap before asking for camera access.
    const opensCamera = unlocked || !!permission?.granted;
    useEffect(() => {
        if (!opensCamera || stage !== "input" || invitation || method !== null)
            return;
        if (!isFocused) return;
        void startScan();
        // startScan is recreated every render; the guards above decide when to run.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [opensCamera, stage, invitation, method, isFocused]);

    const usePastedInvitation = () => {
        const base64 = pasteDraft.trim();
        if (!base64) {
            setFieldError(
                "paste",
                t`Paste the invitation from your other device.`,
                pasteRef,
            );
            return;
        }
        if (
            !acceptInvitation(base64, (message) =>
                setFieldError("paste", message, pasteRef),
            )
        )
            return;
        setPasteDraft("");
    };

    // Capture this render's session, not the ref: a late event from an old
    // camera must not feed a newly opened collector.
    const scanSession = scanSessionRef.current;
    const onBarcodeScanned = (result: BarcodeScanningResult) => {
        if (method !== "scan" || cameraError || !navigation.isFocused()) return;
        scanSession?.scan(result.data);
    };

    const appendLinkActivity = (message: string, timestamp = Date.now()) => {
        const startedAt = linkStartedAtRef.current || timestamp;
        const id = ++linkActivityIdRef.current;
        setLinkActivity((current) => [
            ...current,
            {
                id,
                elapsedSeconds: Math.max(
                    0,
                    Math.floor((timestamp - startedAt) / 1000),
                ),
                message,
            },
        ]);
    };

    // Restore the vault's session unless it now uses the invitation's device.
    const forgetInvitationSession = () => {
        const deviceId = onlineServicesRef.current?.DeviceId;
        const vault = vaultStore.get(unlockedVaultAtom);
        if (
            !deviceId ||
            vault.OnlineServices?.DeviceId === deviceId ||
            onlineServicesStore.get(onlineServicesDataAtom)?.deviceId !==
                deviceId
        )
            return;
        void logoutOnlineServicesSession();
        if (Vault.isOnlineServicesBound(vault))
            void establishOnlineServicesSession({
                deviceId: vault.OnlineServices.DeviceId,
                privateKeyJWK: vault.OnlineServices.PrivateKeyJWK,
            }).catch((error) =>
                onlineServicesLog.warn("Could not sign in again", { error }),
            );
    };

    const failLinking = (
        cause: LinkFailureCause,
        technical: string,
        message?: string,
    ) => {
        finishCurrentSessionTransition();
        failedRef.current = true;
        controllerRef.current?.abortWaitingForDevice();
        controllerRef.current = null;
        appendLinkActivity(technical);
        const next = receiveNextStep({
            mergePending: receivedVaultRef.current !== null,
            usesOnlineServicesDevice: invitationHasDeviceRef.current,
        });
        if (next !== "retry-merge") forgetInvitationSession();
        setFailure({ cause, technical, message, next });
        setStage("failed");
    };

    const technicalErrorForStatus = (status: LinkingProcessStatus) => {
        const log = status.LogMessage;
        if (!log) return t`The linking process reported an error.`;
        const message = linkingLogText(log);
        const details = log.details;
        if (details?.type === "connection_state") {
            const state = details.state;
            return t`${message}\nConnection state: ${state}`;
        }
        if (details?.type === "vault" || details?.type === "webrtc") {
            return `${message}\n${details.error.name}: ${details.error.message}`;
        }
        return message;
    };

    const confirmOsOverwrite = (incoming: OnlineServices, canDelete: boolean) =>
        new Promise<OsOverwriteChoice>((resolve) => {
            osOverwriteResolverRef.current = resolve;
            setPendingOsOverwrite(incoming);
            setOsOverwriteCanDelete(canDelete);
            setOsOverwriteOpen(true);
        });

    const chooseOsOverwrite = (choice: OsOverwriteChoice) => {
        osOverwriteResolverRef.current?.(choice);
        osOverwriteResolverRef.current = null;
        setOsOverwriteOpen(false);
    };

    const osOverwriteSameAccount =
        pendingOsOverwrite != null &&
        Vault.isOnlineServicesBound(unlockedVault) &&
        pendingOsOverwrite.UserID === unlockedVault.OnlineServices.UserID;

    const sealLinkedVault = async () => {
        if (sealInFlightRef.current) return;
        const rawVaultBinary = receivedVaultRef.current;
        if (!rawVaultBinary) {
            notify(t`No vault data to save.`);
            return;
        }
        const next = {
            vaultName: vaultName.trim()
                ? ""
                : t`Enter a name for this linked vault.`,
            password: password
                ? ""
                : t`Enter a master password for this device.`,
            confirm: !confirm
                ? t`Confirm your master password.`
                : password === confirm
                  ? ""
                  : t`Enter the same password again.`,
        };
        setFieldErrors((current) => ({ ...current, ...next }));
        const first = next.vaultName
            ? vaultNameRef
            : next.password
              ? passwordRef
              : next.confirm
                ? confirmRef
                : null;
        if (first) {
            requestAnimationFrame(() => first.current?.focus());
            return;
        }

        sealInFlightRef.current = true;
        setSaving(true);
        try {
            const vault = decodeReceivedVault(rawVaultBinary);

            if (pendingSyncKeysRef.current) {
                vault.LinkedDevices.SyncSigningPublicKey =
                    pendingSyncKeysRef.current.signingPublicKey;
                vault.LinkedDevices.SyncSigningPrivateKey =
                    pendingSyncKeysRef.current.signingPrivateKey;
                vault.LinkedDevices.SyncKemPublicKey =
                    pendingSyncKeysRef.current.kemPublicKey;
                vault.LinkedDevices.SyncKemPrivateKey =
                    pendingSyncKeysRef.current.kemPrivateKey;
            } else {
                await ensureSyncSigningKeypair(vault.LinkedDevices);
                await ensureSyncKemKeypair(vault.LinkedDevices);
            }

            if (senderKeyBundleRef.current) {
                for (const device of vault.LinkedDevices.Devices) {
                    device.RemoteSyncPublicKey =
                        senderKeyBundleRef.current.SyncSigningPublicKey;
                    device.RemoteSyncKemPublicKey =
                        senderKeyBundleRef.current.SyncKemPublicKey;
                }
            }
            if (onlineServicesRef.current) {
                vault.OnlineServices = onlineServicesRef.current;
            }
            await vault.upgrade();

            const metadata = new VaultMetadata();
            metadata.Name = vaultName.trim();
            metadata.CreatedAt = new Date().toISOString();

            const vaultBytes = VaultUtilTypes.Vault.encode(vault).finish();
            const vaultId = ulid();
            const kdfConfig = new KeyDerivationConfig_Argon2ID(
                DEFAULT_MEM_LIMIT,
                DEFAULT_OPS_LIMIT,
            );
            const envelope = await createLinkedVaultEnvelope(vaultBytes, {
                vaultId,
                masterPassword: password,
                kdfConfig,
                additionalKeyProtection: choiceToSource(
                    additionalKeyProtectionChoice,
                ),
            });
            metadata.Blob = envelope.blob;

            const dekRes = await openEnvelopeBlob(metadata.Blob, vaultId, {
                masterPassword: password,
                additionalKeyProtectionHkdfBase:
                    envelope.enrolledProtection.hkdfBaseKey,
            });
            if (dekRes.isErr()) {
                throw new Error(t`Could not verify the new local vault.`);
            }
            // Discarded while it was being encrypted.
            if (receivedVaultRef.current !== rawVaultBinary) return;

            pendingLinkedSaveRef.current = {
                metadata,
                vault,
                envelope,
                dek: dekRes.value.dek,
            };
            setRecoveryCode(envelope.recoveryCode);
            setProtectionPhrase(envelope.protectionPhrase ?? null);
            setRecoveryAck(false);
            setAdditionalKeyProtectionAck(false);
            setSaveWarning("");
            setStage("recovery");
        } catch (e) {
            notify(
                e instanceof Error
                    ? e.message
                    : t`Failed to save linked vault.`,
            );
        } finally {
            sealInFlightRef.current = false;
            setSaving(false);
        }
    };

    const finishLinkedVault = async () => {
        const pending = pendingLinkedSaveRef.current;
        if (
            !pending ||
            !recoveryAck ||
            (protectionPhrase != null && !additionalKeyProtectionAck) ||
            saveInFlightRef.current
        ) {
            return;
        }
        saveInFlightRef.current = true;
        setSaving(true);
        try {
            const dbIndex = await saveVault(
                pending.metadata.DBIndex,
                VaultUtilTypes.VaultMetadata.encode(pending.metadata).finish(),
            );
            pending.metadata.DBIndex = dbIndex;
            try {
                await pending.metadata.persistAdditionalKeyProtectionEnrollment(
                    pending.envelope.enrolledProtection,
                );
            } catch (enrollmentError) {
                onlineServicesLog.warn(
                    "Failed to cache linked vault protection phrase",
                    { error: enrollmentError },
                );
                setSaveWarning(
                    t`The vault is encrypted and saved, but this device could not cache its protection phrase. Keep the phrase available and tap Save and open vault to try again.`,
                );
                return;
            }

            receivedVaultRef.current = null;
            pendingLinkedSaveRef.current = null;
            setHasUnsavedReceivedVault(false);
            setRecoveryCode(null);
            setProtectionPhrase(null);
            setAllowNavigation(true);
            requestAnimationFrame(() => {
                setVaultDEKInSessionForMetadata(pending.metadata, pending.dek);
                setUnlockedVaultMetadata(pending.metadata);
                setUnlockedVault(pending.vault);
                const onlineServices = pending.vault.OnlineServices;
                if (
                    onlineServicesRef.current &&
                    onlineServices &&
                    Vault.isOnlineServicesBound(pending.vault)
                ) {
                    void (async () => {
                        try {
                            setOnlineServicesData({
                                deviceId: onlineServices.DeviceId,
                                sessionToken: null,
                                sessionExpiresAt: null,
                                remoteData: null,
                            });
                            await establishOnlineServicesSession({
                                deviceId: onlineServices.DeviceId,
                                privateKeyJWK: onlineServices.PrivateKeyJWK,
                            });
                            await syncOnlineServicesRemoteConfiguration();
                        } catch (sessionError) {
                            onlineServicesLog.error(
                                "Post-link Online Services session failed",
                                { error: sessionError },
                            );
                        }
                    })();
                }
                router.replace("/(app)/(tabs)/vault");
            });
        } catch (saveError) {
            notify(
                saveError instanceof Error
                    ? saveError.message
                    : t`Failed to save linked vault.`,
            );
        } finally {
            saveInFlightRef.current = false;
            setSaving(false);
        }
    };

    const finishWithMerge = async (attempt: number) => {
        const rawVaultBinary = receivedVaultRef.current;
        const senderBundle = senderKeyBundleRef.current;
        if (!rawVaultBinary || !senderBundle) {
            failLinking(
                "connection-lost",
                t`Vault transfer completed without usable vault data or sender key material.`,
            );
            return;
        }
        try {
            const summary = await mergeReceivedVaultIntoActive({
                receivedVaultData: rawVaultBinary,
                onlineServicesOverwrite: onlineServicesRef.current,
                senderKeyBundle: senderBundle,
            });
            finishSessionTransition(attempt);
            if (onlineServicesRef.current) {
                // Sign-in preceded the merge. Refresh so sync can start without another unlock.
                await syncOnlineServicesRemoteConfiguration().catch((error) =>
                    onlineServicesLog.warn(
                        "Could not refresh the account after linking",
                        { error },
                    ),
                );
            }
            receivedVaultRef.current = null;
            setHasUnsavedReceivedVault(false);
            setMergeSummary(summary);
            setStage("done");
        } catch (e) {
            failLinking("merge-failed", technicalText(e));
        }
    };

    const runLinking = async () => {
        if (!invitation) return;
        const attempt = ++linkAttemptRef.current;
        setMergeSummary(null);
        const words = readVerificationWords(mnemonic);
        if (!words.complete) {
            setFieldError(
                "mnemonic",
                words.unknown
                    ? ""
                    : words.tooMany
                      ? t`There are only ${VERIFICATION_WORD_COUNT} words. Remove the extra ones.`
                      : t`Enter all ${VERIFICATION_WORD_COUNT} words.`,
                mnemonicRef,
            );
            return;
        }

        setValidatingInvitation(true);
        let invitationOpened = false;
        let signingIn = false;
        let accountMessage: string | undefined;
        linkStartedAtRef.current = Date.now();
        setLinkDeadline(null);
        linkActivityIdRef.current = 0;
        setLinkActivity([]);
        setStep(STEP.invitation);
        appendLinkActivity(t`Opening and validating the encrypted invitation.`);
        completedRef.current = false;
        failedRef.current = false;
        receivedVaultRef.current = null;
        controllerRef.current = null;
        beginSessionTransition(attempt);

        try {
            const decrypted = await invitation.decryptPackage(words.phrase);
            if (attempt !== linkAttemptRef.current) return;
            setValidatingInvitation(false);
            if (decrypted.isErr()) {
                finishSessionTransition(attempt);
                setStage("input");
                setFieldError(
                    "mnemonic",
                    t`These words don't match the invitation. Check them on your other device.`,
                    mnemonicRef,
                );
                return;
            }
            invitationOpened = true;
            setStage("linking");
            appendLinkActivity(
                t`Invitation opened. Preparing this device's keys.`,
            );
            const linkingBlob = decrypted.value;
            invitationHasDeviceRef.current = linkingBlob.OnlineServices != null;
            if (
                !linkingBlob.SenderKeyBundle?.SyncSigningPublicKey ||
                !linkingBlob.SenderKeyBundle.SyncKemPublicKey
            ) {
                throw new Error(t`Link package missing sync key material.`);
            }
            const senderKeyBundle = linkingBlob.SenderKeyBundle;

            const usesOnlineServices =
                linkingBlob.OnlineServices != null ||
                linkingBlob.SignalingServer == null;

            if (linkingBlob.OnlineServices) {
                const incomingOs = new OnlineServices(
                    linkingBlob.OnlineServices.DeviceId,
                    linkingBlob.OnlineServices.UserID,
                    linkingBlob.OnlineServices.PublicKeyJWK,
                    linkingBlob.OnlineServices.PrivateKeyJWK,
                );

                if (
                    mergeMode &&
                    Vault.isOnlineServicesBound(unlockedVault) &&
                    (unlockedVault.OnlineServices.UserID !==
                        incomingOs.UserID ||
                        unlockedVault.OnlineServices.DeviceId !==
                            incomingOs.DeviceId)
                ) {
                    const otherAccount =
                        unlockedVault.OnlineServices.UserID !==
                        incomingOs.UserID;
                    const choice = await confirmOsOverwrite(
                        incomingOs,
                        otherAccount &&
                            (onlineServicesStore.get(onlineServicesDataAtom)
                                ?.remoteData?.root ??
                                unlockedVault.OnlineServices.IsRootDevice),
                    );
                    if (attempt !== linkAttemptRef.current) return;
                    if (choice === "cancel") {
                        finishSessionTransition(attempt);
                        setStage("input");
                        notify(t`Linking cancelled.`);
                        return;
                    }
                    if (choice === "delete") {
                        appendLinkActivity(t`Deleting this device's account…`);
                        accountMessage = t`This device's account could not be deleted.`;
                        // Refresh is paused during the link, and the session may
                        // have expired while the prompt was open.
                        await establishOnlineServicesSession({
                            deviceId: unlockedVault.OnlineServices.DeviceId,
                            privateKeyJWK:
                                unlockedVault.OnlineServices.PrivateKeyJWK,
                        });
                        if (attempt !== linkAttemptRef.current) return;
                        const session = getVaultSessionGeneration();
                        // Signing in may have added an ML-DSA seed to the key.
                        await deleteOnlineServicesAccount(
                            getUnlockedVault().OnlineServices!.PrivateKeyJWK,
                        );
                        // Unbind even if linking was cancelled, unless a newer
                        // link has already given this vault another account.
                        if (
                            !isSameActiveVaultSession(session) ||
                            getUnlockedVault().OnlineServices?.DeviceId !==
                                unlockedVault.OnlineServices.DeviceId
                        )
                            return;
                        const unbound = await persistVaultMutation(
                            "vault.account",
                            (currentVault) => {
                                const next = Object.assign(
                                    new Vault(),
                                    currentVault,
                                );
                                Vault.unbindOnlineServices(next);
                                return { vault: next, result: undefined };
                            },
                        );
                        if (unbound.isErr()) {
                            accountMessage = t`This device's account was deleted, but this vault could not be updated. Link it again to finish.`;
                            throw new Error(unbound.error);
                        }
                        clearOnlineServicesSession();
                        accountMessage = undefined;
                        appendLinkActivity(t`Deleted this device's account.`);
                        if (attempt !== linkAttemptRef.current)
                            showBackgroundSnackbar(
                                t`Deleted this device's account.`,
                            );
                    }
                }

                if (attempt !== linkAttemptRef.current) return;
                setOnlineServicesData({
                    deviceId: linkingBlob.OnlineServices.DeviceId,
                    sessionToken: null,
                    sessionExpiresAt: null,
                    remoteData: null,
                });
                onlineServicesRef.current = incomingOs;
                signingIn = true;
                await establishOnlineServicesSession({
                    deviceId: linkingBlob.OnlineServices.DeviceId,
                    privateKeyJWK: linkingBlob.OnlineServices.PrivateKeyJWK,
                });
                signingIn = false;
                if (attempt !== linkAttemptRef.current) return;
            } else {
                if (attempt !== linkAttemptRef.current) return;
                onlineServicesRef.current = null;
                if (!mergeMode) {
                    clearOnlineServicesSession();
                }
            }

            let receiverSyncKeys;
            if (mergeMode) {
                receiverSyncKeys = await ensureActiveVaultSyncKeyMaterial();
            } else {
                // A sealed new vault has no existing identity to preserve.
                const pendingLinkedDevices = new LinkedDevices();
                await ensureSyncSigningKeypair(pendingLinkedDevices);
                await ensureSyncKemKeypair(pendingLinkedDevices);
                receiverSyncKeys =
                    receiverSyncKeyMaterial(pendingLinkedDevices);
            }
            if (attempt !== linkAttemptRef.current) return;
            senderKeyBundleRef.current = senderKeyBundle;
            pendingSyncKeysRef.current = receiverSyncKeys;
            appendLinkActivity(
                t`Local signing and post-quantum keys are ready.`,
            );

            const onStatusChange = async (status: LinkingProcessStatus) => {
                if (attempt !== linkAttemptRef.current || failedRef.current)
                    return;
                if (status.Deadline !== undefined)
                    setLinkDeadline(status.Deadline);
                if (status.LogMessage?.message) {
                    appendLinkActivity(
                        linkingLogText(status.LogMessage),
                        status.LogMessage.timestamp,
                    );
                }
                if (status.State === LinkingProcessState.Error) {
                    // The vault is already here, so a late error changes nothing.
                    if (receivedVaultRef.current) return;
                    failLinking(
                        causeForLinkingCode(status.LogMessage?.code),
                        technicalErrorForStatus(status),
                    );
                    return;
                }
                // Connection events can arrive after the next step started.
                setStep((current) =>
                    Math.max(current, receiveStep(status.Step)),
                );
                if (
                    status.Step === LinkingProcessStep.VaultTransfer &&
                    status.State === LinkingProcessState.Completed &&
                    status.VaultBinaryData
                ) {
                    receivedVaultRef.current = status.VaultBinaryData;
                    setHasUnsavedReceivedVault(true);
                    setLinkDeadline(null);
                }
                if (
                    status.Step ===
                        LinkingProcessStep.DirectConnectionCleanup &&
                    status.State === LinkingProcessState.Completed &&
                    !completedRef.current
                ) {
                    completedRef.current = true;
                    controllerRef.current = null;
                    if (!receivedVaultRef.current) {
                        failLinking(
                            "connection-lost",
                            t`The private connection closed without a verified vault payload.`,
                        );
                        return;
                    }
                    if (mergeMode) {
                        await finishWithMerge(attempt);
                    } else {
                        setStage("passphrase");
                    }
                }
            };

            const controllerResult = await LinkingProcessController.create(
                linkingBlob,
                usesOnlineServices,
                receiverSyncKeys,
                words.phrase,
                onStatusChange,
            );
            if (controllerResult.isErr()) {
                throw controllerResult.error;
            }
            if (attempt !== linkAttemptRef.current) {
                controllerResult.value.abortWaitingForDevice();
                finishSessionTransition(attempt);
                return;
            }
            controllerRef.current = controllerResult.value;
        } catch (e) {
            if (attempt !== linkAttemptRef.current) return;
            finishSessionTransition(attempt);
            setValidatingInvitation(false);
            if (!invitationOpened) {
                setStage("input");
                notify(t`Could not open this invitation.`);
                return;
            }
            failLinking(
                signingIn ? causeForSignInError(e) : causeForError(e),
                technicalText(e),
                accountMessage,
            );
        }
    };

    const nothingSaved = mergeMode
        ? t`Nothing was added to this vault.`
        : t`No vault was saved on this device.`;

    const goBack = () => {
        if (hasUnsavedReceivedVault) {
            // The merge of a received vault can't be interrupted.
            if (stage === "linking") return;
            setConfirmRequest({
                title: t`Discard received vault?`,
                description: t`This received copy has not been saved. Discarding means you will need to repeat the live transfer.`,
                cancelLabel: t`Keep setting up`,
                confirmLabel: t`Discard`,
                onConfirm: () => {
                    startOver();
                    notify(nothingSaved);
                },
            });
        } else if (stage === "linking") {
            startOver();
            notify(t`Linking cancelled. ${nothingSaved}`);
        } else if (stage !== "done" && invitation) startOver();
        else if (embedded) router.replace("/(locked)/unlock" as never);
        else router.back();
    };

    const startOver = () => {
        linkAttemptRef.current += 1;
        finishCurrentSessionTransition();
        controllerRef.current?.abortWaitingForDevice();
        controllerRef.current = null;
        forgetInvitationSession();
        receivedVaultRef.current = null;
        pendingLinkedSaveRef.current = null;
        setHasUnsavedReceivedVault(false);
        setValidatingInvitation(false);
        setInvitation(null);
        setMnemonic("");
        setPasteDraft("");
        clearFieldError("mnemonic");
        setMethod(null);
        setStage("input");
        setFailure(null);
    };

    const retry = () => {
        if (!failure) return;
        if (failure.next === "new-invitation") {
            startOver();
            return;
        }
        setStage("linking");
        if (failure.next === "retry-merge") {
            const attempt = linkAttemptRef.current;
            beginSessionTransition(attempt);
            void finishWithMerge(attempt);
        } else void runLinking();
    };

    const cameraActive =
        method === "scan" && permission?.granted && !cameraError && isFocused;
    const qrReceived = qrChunkProgress?.received ?? 0;
    const qrTotal = qrChunkProgress?.total ?? 0;

    const scanInvitation = (
        <View className="gap-4">
            <InvitationHeader title={t`Scan the invitation`}>
                {t`On your other device, open Devices in Cryptex Vault and choose Create invitation.`}
            </InvitationHeader>
            <View
                className="aspect-square w-full self-center overflow-hidden rounded-md border border-border bg-[#111520]"
                style={{ maxWidth: cameraActive ? undefined : 240 }}
            >
                {cameraActive ? (
                    <CameraView
                        key={scanEpoch}
                        ref={cameraRef}
                        style={{ width: "100%", height: "100%" }}
                        facing="back"
                        barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
                        onBarcodeScanned={onBarcodeScanned}
                        onMountError={() =>
                            setCameraError(
                                t`Could not start the camera. Open an invitation file or paste the invitation instead.`,
                            )
                        }
                    />
                ) : (
                    <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={t`Scan QR code`}
                        onPress={() => void startScan()}
                        className="h-full w-full items-center justify-center gap-4 active:bg-secondary"
                    >
                        <QrCode size={56} color={colors.primary} />
                        <UnlockedText className="text-sm">
                            {t`Tap to scan`}
                        </UnlockedText>
                    </Pressable>
                )}
            </View>
            {method === "scan" && permission?.status === "denied" ? (
                <InlineNotice
                    tone="warning"
                    message={t`Cryptex Vault can't use the camera. Allow it, or open an invitation file or paste the invitation instead.`}
                    action={
                        permission.canAskAgain
                            ? undefined
                            : {
                                  label: t`Open settings`,
                                  onPress: () => void Linking.openSettings(),
                              }
                    }
                />
            ) : null}
            {cameraError ? (
                <InlineNotice autoScroll tone="error" message={cameraError} />
            ) : null}
            {qrChunkProgress ? (
                <InlineNotice
                    tone="loading"
                    message={t`Collected ${qrReceived} of ${qrTotal} QR parts.`}
                />
            ) : null}
            <View className="flex-row gap-3">
                <UnlockedButton
                    className="flex-1"
                    variant="outline"
                    onPress={() => void pickLinkFile()}
                >
                    {t`Open file`}
                </UnlockedButton>
                <UnlockedButton
                    className="flex-1"
                    variant="outline"
                    onPress={() => setMethod("paste")}
                >
                    {t({
                        message: "Paste",
                        comment: "Button: paste the invitation text",
                    })}
                </UnlockedButton>
            </View>
        </View>
    );

    const enterWords = (
        <View className="gap-4">
            <InvitationHeader
                title={t`Enter the ${VERIFICATION_WORD_COUNT} words`}
            >
                {t`They are below the code on your other device.`}
            </InvitationHeader>
            <VerificationWordsInput
                inputRef={mnemonicRef}
                value={mnemonic}
                onChangeText={(value) => {
                    setMnemonic(value);
                    clearFieldError("mnemonic");
                }}
                error={fieldErrors.mnemonic}
            />
            {mergeMode ? (
                <LinkNote>
                    {t`Items from the other vault are added to this one. Nothing here is changed or removed.`}
                </LinkNote>
            ) : null}
            <UnlockedButton
                loading={validatingInvitation}
                onPress={() => void runLinking()}
            >
                {t({
                    message: "Connect",
                    comment: "Button: connect to the other device",
                })}
            </UnlockedButton>
        </View>
    );

    const confirmDialog = (
        <Dialog
            placement="bottom"
            open={confirmRequest != null}
            onOpenChange={(open) => {
                if (!open) setConfirmRequest(null);
            }}
        >
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>{confirmRequest?.title}</DialogTitle>
                    <DialogDescription>
                        {confirmRequest?.description}
                    </DialogDescription>
                </DialogHeader>
                <DialogFooter>
                    <Button
                        className="h-[54px] min-h-[54px]"
                        variant={
                            confirmRequest?.confirmLabel ? "ghost" : "secondary"
                        }
                        onPress={() => setConfirmRequest(null)}
                    >
                        {confirmRequest?.cancelLabel}
                    </Button>
                    {confirmRequest?.confirmLabel ? (
                        <Button
                            className="h-[54px] min-h-[54px]"
                            variant="destructive"
                            onPress={() => {
                                const request = confirmRequest;
                                setConfirmRequest(null);
                                request.onConfirm?.();
                            }}
                        >
                            {confirmRequest.confirmLabel}
                        </Button>
                    ) : null}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );

    return (
        <View style={{ flex: 1 }}>
            <Screen
                scroll
                taskTitle={t`Use invitation`}
                onTaskBack={goBack}
                maxWidth="content"
                contentContainerClassName="px-[20px] pb-[28px] pt-[24px]"
                edges={embedded ? ["top", "left", "right"] : undefined}
            >
                {stage === "input"
                    ? invitation
                        ? enterWords
                        : scanInvitation
                    : null}

                {stage === "linking" ? (
                    <LinkingProgress
                        steps={RECEIVE_PROGRESS}
                        current={step}
                        deadline={linkDeadline}
                        activity={linkActivity}
                        onCancel={hasUnsavedReceivedVault ? undefined : goBack}
                    />
                ) : null}

                {stage === "failed" && failure ? (
                    <LinkingFailure
                        failure={failure}
                        outcome={nothingSaved}
                        note={
                            failure.next === "new-invitation"
                                ? t`Create a new invitation on the other device, then scan it here.`
                                : failure.next === "retry-link"
                                  ? t`If the other device stopped too, tap Try again there first.`
                                  : t`You don't need to link again. Only saving is left.`
                        }
                        actionLabel={
                            failure.next === "new-invitation"
                                ? t`Scan new invitation`
                                : t`Try again`
                        }
                        onAction={retry}
                        secondaryLabel={
                            failure.next === "retry-link"
                                ? t`Scan new invitation`
                                : undefined
                        }
                        onSecondary={startOver}
                        activity={linkActivity}
                    />
                ) : null}

                {stage === "passphrase" ? (
                    <View className="gap-4">
                        <InvitationHeader title={t`Protect this copy`}>
                            {t`This device gets its own master password and, next, its own recovery code. The other device's password and code won't open this copy.`}
                        </InvitationHeader>
                        <View>
                            <UnlockedLabel>{t`Vault name`}</UnlockedLabel>
                            <UnlockedInput
                                ref={vaultNameRef}
                                value={vaultName}
                                onChangeText={(value) => {
                                    setVaultName(value);
                                    clearFieldError("vaultName");
                                }}
                                invalid={!!fieldErrors.vaultName}
                                placeholder={t`Linked vault`}
                                autoCapitalize="words"
                                accessibilityLabel={t`Linked vault name`}
                                testID="linked-vault-name"
                            />
                            <VaultEntryFieldError
                                message={fieldErrors.vaultName}
                            />
                        </View>
                        <View>
                            <UnlockedLabel>{t`Master password`}</UnlockedLabel>
                            <UnlockedInput
                                ref={passwordRef}
                                value={password}
                                onChangeText={(value) => {
                                    setPassword(value);
                                    clearFieldError("password");
                                    clearFieldError("confirm");
                                }}
                                invalid={!!fieldErrors.password}
                                secureTextEntry
                                autoCapitalize="none"
                                autoCorrect={false}
                                textContentType="newPassword"
                                placeholder={t`Choose a strong password`}
                                accessibilityLabel={t`Master password`}
                                testID="linked-master-password"
                            />
                            <VaultEntryFieldError
                                message={fieldErrors.password}
                            />
                            <PasswordStrengthMeter
                                password={password}
                                compact
                            />
                        </View>
                        <View>
                            <UnlockedLabel>{t`Confirm password`}</UnlockedLabel>
                            <UnlockedInput
                                ref={confirmRef}
                                value={confirm}
                                onChangeText={(value) => {
                                    setConfirm(value);
                                    clearFieldError("confirm");
                                }}
                                invalid={!!fieldErrors.confirm}
                                secureTextEntry
                                autoCapitalize="none"
                                autoCorrect={false}
                                placeholder={t`Enter it again`}
                                accessibilityLabel={t`Confirm master password`}
                                testID="linked-confirm-master-password"
                            />
                            <VaultEntryFieldError
                                message={fieldErrors.confirm}
                            />
                        </View>
                        <View>
                            <UnlockedLabel>
                                {t`Additional key protection`}
                            </UnlockedLabel>
                            <AdditionalKeyProtectionOptions
                                unlocked
                                value={additionalKeyProtectionChoice}
                                disabled={saving}
                                onChange={setAdditionalKeyProtectionChoice}
                            />
                        </View>
                        <UnlockedButton
                            loading={saving}
                            onPress={() => void sealLinkedVault()}
                        >
                            {t`Continue`}
                        </UnlockedButton>
                    </View>
                ) : null}

                <Dialog
                    open={
                        method === "paste" &&
                        stage === "input" &&
                        !invitation &&
                        isFocused
                    }
                    onOpenChange={(open) => {
                        if (!open) {
                            setMethod(null);
                            clearFieldError("paste");
                        }
                    }}
                    placement="bottom"
                    scroll
                >
                    <DialogHeader>
                        <UnlockedDialogTitle>
                            {t`Paste invitation`}
                        </UnlockedDialogTitle>
                    </DialogHeader>
                    <UnlockedInput
                        ref={pasteRef}
                        value={pasteDraft}
                        onChangeText={(value) => {
                            setPasteDraft(value);
                            clearFieldError("paste");
                        }}
                        invalid={!!fieldErrors.paste}
                        autoCapitalize="none"
                        autoCorrect={false}
                        placeholder={t`Paste invitation text`}
                        multiline
                        scrollEnabled
                        textAlignVertical="top"
                        accessibilityLabel={t`Pasted invitation`}
                        style={{ height: 140, paddingVertical: 12 }}
                    />
                    <VaultEntryFieldError message={fieldErrors.paste} />
                    <UnlockedButton
                        className="mt-4"
                        onPress={usePastedInvitation}
                    >
                        {t`Continue`}
                    </UnlockedButton>
                </Dialog>
                {stage === "recovery" ? (
                    <Dialog
                        open
                        onOpenChange={() => {}}
                        placement="bottom"
                        dismissible={false}
                        scroll
                        fullHeight
                    >
                        <DialogHeader>
                            <DialogTitle>{t`Keep your way back in`}</DialogTitle>
                            <DialogDescription>
                                {t`Store these offline before opening the linked vault.`}
                            </DialogDescription>
                        </DialogHeader>
                        <InlineNotice
                            tone="warning"
                            message={t`The recovery code from your other device won't open this copy.`}
                        />
                        {recoveryCode ? (
                            <SecretReveal
                                label={t`Recovery code`}
                                value={recoveryCode}
                                helper={t`Store this offline. It can recover this local vault if you forget its master password.`}
                                requireAck
                                defaultRevealed
                                ackLabel={t`I have written down the recovery code`}
                                acknowledged={recoveryAck}
                                onAcknowledgedChange={setRecoveryAck}
                            />
                        ) : null}
                        {protectionPhrase ? (
                            <SecretReveal
                                label={t`Generated protection phrase`}
                                value={protectionPhrase}
                                helper={t`Store this separately. You will need it with the master password after restoring on a new device.`}
                                requireAck
                                defaultRevealed
                                ackLabel={t`I have written down the protection phrase`}
                                acknowledged={additionalKeyProtectionAck}
                                onAcknowledgedChange={
                                    setAdditionalKeyProtectionAck
                                }
                            />
                        ) : null}
                        {saveWarning ? (
                            <InlineNotice
                                tone="warning"
                                message={saveWarning}
                            />
                        ) : null}
                        <DialogFooter>
                            <UnlockedButton
                                loading={saving}
                                disabled={
                                    !recoveryAck ||
                                    (protectionPhrase != null &&
                                        !additionalKeyProtectionAck)
                                }
                                onPress={() => void finishLinkedVault()}
                            >
                                {t`Save and open vault`}
                            </UnlockedButton>
                        </DialogFooter>
                    </Dialog>
                ) : null}

                {stage === "done" ? (
                    <LinkResult
                        title={t`Vault merged`}
                        description={t`Items from the other device were added to this vault. Nothing here was overwritten.`}
                        rows={[
                            {
                                label: t`Credentials added`,
                                value: String(
                                    mergeSummary?.credentialsAdded ?? 0,
                                ),
                            },
                            {
                                label: t`Already in this vault`,
                                value: String(
                                    mergeSummary?.credentialsSkipped ?? 0,
                                ),
                            },
                            {
                                label: t`Linked devices added`,
                                value: String(mergeSummary?.devicesAdded ?? 0),
                            },
                        ]}
                        actionLabel={t`Back to Devices`}
                        onAction={() =>
                            router.dismissTo("/(app)/(tabs)/devices")
                        }
                    />
                ) : null}

                <Dialog
                    placement="bottom"
                    open={osOverwriteOpen}
                    onOpenChange={(open) => {
                        if (!open) chooseOsOverwrite("cancel");
                    }}
                >
                    <DialogContent>
                        <DialogHeader>
                            <DialogTitle>
                                {osOverwriteSameAccount
                                    ? t`Overwrite Online Services?`
                                    : t`This device has its own account`}
                            </DialogTitle>
                            <DialogDescription>
                                {osOverwriteSameAccount
                                    ? t`This invitation uses a different Online Services device identity for the same account. Continuing replaces the identity saved in this vault; existing Online Services device links may need to be linked again.`
                                    : osOverwriteCanDelete
                                      ? Platform.OS === "ios"
                                          ? t`The invitation comes from a different Online Services account. Linking moves this vault to that account.\n\nThis device's current account stays active, including any subscription on it. Delete it now to cancel a subscription bought on the web. Cancel an App Store subscription in your Apple Account settings. Deleting cannot be undone.`
                                          : t`The invitation comes from a different Online Services account. Linking moves this vault to that account.\n\nThis device's current account stays active, including any subscription on it. Delete it now to cancel a subscription bought on the web. Cancel a Google Play subscription in the Play Store. Deleting cannot be undone.`
                                      : t`The invitation comes from a different Online Services account. Linking moves this vault to that account.\n\nThis device's current account stays active, including any subscription on it. Only that account's root device can delete it.`}
                            </DialogDescription>
                        </DialogHeader>
                        <DialogFooter>
                            <Button
                                className="h-[54px] min-h-[54px]"
                                variant="ghost"
                                onPress={() => chooseOsOverwrite("cancel")}
                            >
                                {t`Cancel`}
                            </Button>
                            {osOverwriteCanDelete ? (
                                <>
                                    <Button
                                        className="h-[54px] min-h-[54px]"
                                        variant="outline"
                                        onPress={() =>
                                            chooseOsOverwrite("keep")
                                        }
                                    >
                                        {t`Keep it and link`}
                                    </Button>
                                    <Button
                                        className="h-[54px] min-h-[54px]"
                                        variant="destructive"
                                        onPress={() =>
                                            chooseOsOverwrite("delete")
                                        }
                                    >
                                        {t`Delete it and link`}
                                    </Button>
                                </>
                            ) : (
                                <Button
                                    className="h-[54px] min-h-[54px]"
                                    variant="destructive"
                                    onPress={() => chooseOsOverwrite("keep")}
                                >
                                    {osOverwriteSameAccount
                                        ? t`Overwrite`
                                        : t`Link anyway`}
                                </Button>
                            )}
                        </DialogFooter>
                    </DialogContent>
                </Dialog>
            </Screen>
            {confirmDialog}
        </View>
    );
}

export function LinkReceiveScreen({
    embedded = false,
}: {
    embedded?: boolean;
}) {
    const isFocused = useIsFocused();
    useVaultScreenPrivacy(true, "cryptex-link-receive");
    const unlocked = useAtomValue(isVaultUnlockedAtom);
    const lockState = useAtomValue(vaultLockStateAtom);
    const { onInteraction, resumeAfterFailedLock } = useAutoLock(isFocused);
    return (
        <View
            style={{ flex: 1 }}
            onStartShouldSetResponderCapture={() => {
                onInteraction();
                return false;
            }}
        >
            {unlocked && lockState !== "idle" ? (
                <VaultLockScreen onContinueEditing={resumeAfterFailedLock} />
            ) : (
                <LinkReceiveContent embedded={embedded} />
            )}
        </View>
    );
}

export default LinkReceiveScreen;
