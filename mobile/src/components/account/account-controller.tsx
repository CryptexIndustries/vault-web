import {
    createContext,
    type ReactNode,
    useContext,
    useEffect,
    useRef,
    useState,
} from "react";
import { router } from "expo-router";
import { useAtomValue } from "jotai";
import { TRPCClientError } from "@trpc/client";
import { t } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";

import {
    establishOnlineServicesSession,
    logoutOnlineServicesSession,
    syncOnlineServicesRemoteConfiguration,
} from "@/app_lib/auth-session";
import {
    generateKeyPair,
    privateKeyJwkToString,
    publicKeyJwkToString,
    signDeviceChallenge,
} from "@cryptex-industries/vault-core/vault-utils/device-signing-key";
import {
    OnlineServices,
    Vault,
} from "@cryptex-industries/vault-core/vault-utils/vault";
import { signMlDsaNatively } from "@/crypto/ml-dsa";
import {
    onlineServicesAuthConnectionStatusAtom,
    onlineServicesAuthenticationStatus,
    onlineServicesDataAtom,
    onlineServicesStore,
    setOnlineServicesData,
    unlockedVaultAtom,
    vaultStore,
} from "@/utils/atoms";
import { isCloudServicesEnabled } from "@/utils/online-services-api-url";
import { persistVaultMutation } from "@/utils/vault-mutations";
import {
    getVaultSessionGeneration,
    isSameActiveVaultSession,
    missingVaultSecretError,
} from "@/utils/vault-session";
import { onlineServicesLog } from "@/utils/logging";
import { holdAutoLock } from "@/utils/session-timeout";
import { RECOVERY_WINDOW_HOURS } from "@/app_lib/recovery-limit";
import { trpcReact } from "@/utils/trpc";
import {
    Dialog,
    DialogDescription,
    DialogFooter,
    DialogHeader,
} from "@/components/ui/dialog";
import {
    UnlockedButton as Button,
    UnlockedDialogTitle as DialogTitle,
} from "@/components/unlocked/unlocked-ui";
import { useTurnstileTokenRequest } from "./turnstile-challenge";
import {
    RECOVERY_PHRASE_WORD_COUNT,
    countRecoveryPhraseWords,
    joinRecoveryPhrase,
    splitRecoveryPhraseIntoSlots,
} from "@ui/lib/recovery-kit-utils";
import type { RecoveryKitData, RecoveryOutcome } from "./types";

const DEVICE_PURPOSE = "mobile" as const;

type AccountMessage = {
    tone: "error";
    text: string;
};

type AccountVaultMutation = (currentVault: Vault) => Vault | Promise<Vault>;

function assertAccountVaultSession(generation: number): void {
    if (!isSameActiveVaultSession(generation)) {
        throw new Error(missingVaultSecretError());
    }
}

async function persistAccountMutation(
    mutate: AccountVaultMutation,
): Promise<{ ok: true } | { ok: false; message: string }> {
    const result = await persistVaultMutation(
        "vault.account",
        async (currentVault) => ({
            vault: await mutate(currentVault),
            result: undefined,
        }),
    );
    if (result.isOk()) return { ok: true };
    if (result.error === "VAULT_DEK_NOT_FOUND") {
        return { ok: false, message: missingVaultSecretError() };
    }
    if (result.error === "VAULT_METADATA_MISSING") {
        return { ok: false, message: t`Vault metadata is unavailable.` };
    }
    return { ok: false, message: t`Failed to save vault.` };
}

async function rollbackFailedRegistrationBinding(options: {
    generation: number;
    deviceId: string;
    privateKeyJWK: string;
    deleteChallenge: () => Promise<{ challengeId: string; challenge: string }>;
    deleteUser: (input: {
        challengeId: string;
        signature: string;
        pqSignature?: string;
    }) => Promise<boolean>;
}): Promise<void> {
    if (!isSameActiveVaultSession(options.generation)) return;
    try {
        await establishOnlineServicesSession({
            deviceId: options.deviceId,
            privateKeyJWK: options.privateKeyJWK,
        });
        if (!isSameActiveVaultSession(options.generation)) return;
        const challenge = await options.deleteChallenge();
        if (!isSameActiveVaultSession(options.generation)) return;
        const { signature, pqSignature } = await signDeviceChallenge(
            options.privateKeyJWK,
            Uint8Array.fromBase64(challenge.challenge),
            "delete",
            signMlDsaNatively,
        );
        if (!isSameActiveVaultSession(options.generation)) return;
        await options.deleteUser({
            challengeId: challenge.challengeId,
            signature,
            pqSignature,
        });
    } catch (error) {
        onlineServicesLog.error(
            "Remote rollback after failed vault bind incomplete",
            { error },
        );
    } finally {
        if (isSameActiveVaultSession(options.generation)) {
            onlineServicesStore.set(onlineServicesDataAtom, null);
            onlineServicesStore.set(
                onlineServicesAuthConnectionStatusAtom,
                onlineServicesAuthenticationStatus.disconnected(),
            );
        }
    }
}

/**
 * The outcome shown for a sent recovery request that failed. Only a refusal
 * is definite; anything else may have reached the server.
 */
function refusedRecovery(code: string | undefined): RecoveryOutcome {
    if (code === "TOO_MANY_REQUESTS")
        // The latest the refusal can last; shown, never enforced here.
        return {
            state: "rateLimited",
            until: Date.now() + RECOVERY_WINDOW_HOURS * 60 * 60 * 1000,
        };
    if (
        code === "UNAUTHORIZED" ||
        code === "FORBIDDEN" ||
        code === "NOT_FOUND" ||
        code === "BAD_REQUEST"
    )
        return { state: "rejected" };
    return { state: "unreachable" };
}

function useCreateAccountController(humanCheckDialog: boolean) {
    const { t } = useLingui();
    const vault = useAtomValue(unlockedVaultAtom);
    const onlineServicesData = useAtomValue(onlineServicesDataAtom, {
        store: onlineServicesStore,
    });
    const authStatus = useAtomValue(onlineServicesAuthConnectionStatusAtom, {
        store: onlineServicesStore,
    });
    const bound = Vault.isOnlineServicesBound(vault);
    const cloudOn = isCloudServicesEnabled();
    const hasSession = !!onlineServicesData?.sessionToken?.length;

    const [recoverUserId, setRecoverUserId] = useState("");
    const [recoverPhrase, setRecoverPhrase] = useState("");
    const [busy, setBusy] = useState(false);
    const registrationPendingRef = useRef(false);
    const [message, setMessage] = useState<AccountMessage | null>(null);
    const [removeLocalBindingOpen, setRemoveLocalBindingOpen] = useState(false);
    const [removeLocalBindingPending, setRemoveLocalBindingPending] =
        useState(false);
    const [recoveryKit, setRecoveryKit] = useState<RecoveryKitData | null>(
        null,
    );
    const [recoveryKitFromRegistration, setRecoveryKitFromRegistration] =
        useState(false);
    const [rotateRecoveryOpen, setRotateRecoveryOpen] = useState(false);
    const [deleteAccountOpen, setDeleteAccountOpen] = useState(false);
    const [deleteAccountPending, setDeleteAccountPending] = useState(false);
    const [accountExitPending, setAccountExitPending] = useState(false);

    const {
        requestToken,
        dialog: humanCheck,
        cancel: cancelHumanCheck,
    } = useTurnstileTokenRequest({ inline: !humanCheckDialog });
    const registerMut = trpcReact.v1.auth.register.useMutation();
    const recoverMut = trpcReact.v1.auth.recover.useMutation();
    const deleteUserMut = trpcReact.v1.user.delete.useMutation();
    const deleteChallengeMut = trpcReact.v1.user.deleteChallenge.useMutation();
    const genRecoveryMut =
        trpcReact.v1.user.generateRecoveryToken.useMutation();
    const rotateRecoveryMut =
        trpcReact.v1.user.rotateRecoveryToken.useMutation();

    const {
        data: remoteConfig,
        refetch: refetchConfig,
        isFetching: configFetching,
    } = trpcReact.v1.user.configuration.useQuery(undefined, {
        enabled: cloudOn && hasSession,
    });
    const {
        data: subscription,
        refetch: refetchSubscription,
        isFetching: subscriptionFetching,
    } = trpcReact.v1.payment.subscription.useQuery(undefined, {
        enabled: cloudOn && hasSession && !!onlineServicesData?.remoteData,
    });
    const refreshAccountConfiguration = async () => {
        await syncOnlineServicesRemoteConfiguration();
        const [config] = await Promise.all([
            refetchConfig(),
            refetchSubscription(),
        ]);
        return config?.data;
    };

    const handleRegister = async (): Promise<"recovery-kit" | undefined> => {
        if (registrationPendingRef.current) return;
        if (recoveryKit) return "recovery-kit";
        if (!cloudOn) {
            setMessage({
                tone: "error",
                text: t`Online Services are disabled in this app.`,
            });
            return;
        }
        registrationPendingRef.current = true;
        const generation = getVaultSessionGeneration();
        const assertCurrent = () => {
            if (!isSameActiveVaultSession(generation)) {
                throw new Error(t`Unlock your vault again to continue setup.`);
            }
        };
        setBusy(true);
        setMessage(null);
        let captchaToken: string | null = null;
        try {
            const currentVault = vaultStore.get(unlockedVaultAtom);
            let binding = currentVault.OnlineServices;
            if (!Vault.isOnlineServicesBound(currentVault)) {
                captchaToken = await requestToken("auth_register");
                if (captchaToken == null) {
                    return;
                }
                assertCurrent();
                const { publicKey, pqPublicKey, privateKey } =
                    await generateKeyPair();
                assertCurrent();
                const publicKeyJWK = publicKeyJwkToString(publicKey);
                const privateKeyJWK = privateKeyJwkToString(privateKey);
                const { deviceId, userId } = await registerMut.mutateAsync({
                    publicKeyJWK,
                    pqPublicKey,
                    captchaToken,
                });
                captchaToken = null;
                binding = new OnlineServices(
                    deviceId,
                    userId,
                    publicKeyJWK,
                    privateKeyJWK,
                );
                const registeredBinding = binding;
                const persisted = isSameActiveVaultSession(generation)
                    ? await persistAccountMutation((currentVault) => {
                          const next = Object.assign(new Vault(), currentVault);
                          Vault.bindOnlineServices(next, registeredBinding);
                          return next;
                      })
                    : {
                          ok: false as const,
                          message: t`Vault session expired.`,
                      };
                if (!persisted.ok) {
                    await rollbackFailedRegistrationBinding({
                        generation,
                        deviceId,
                        privateKeyJWK,
                        deleteChallenge: () => deleteChallengeMut.mutateAsync(),
                        deleteUser: (input) => deleteUserMut.mutateAsync(input),
                    });
                    const reason = persisted.message;
                    setMessage({
                        tone: "error",
                        text: t`${reason} Remote registration was rolled back when possible.`,
                    });
                    return;
                }
                assertCurrent();
                setOnlineServicesData({
                    deviceId,
                    sessionToken: null,
                    sessionExpiresAt: null,
                    remoteData: null,
                });
            }
            if (!binding) throw new Error(t`Account setup could not be saved.`);
            await establishOnlineServicesSession({
                deviceId: binding.DeviceId,
                privateKeyJWK: binding.PrivateKeyJWK,
            });
            assertCurrent();
            await refreshAccountConfiguration();
            assertCurrent();
            const recovery = await genRecoveryMut.mutateAsync();
            assertCurrent();
            setRecoveryKit({
                userId: recovery.userId,
                recoveryPhrase: recovery.token,
            });
            setRecoveryKitFromRegistration(true);
            void Promise.all([
                syncOnlineServicesRemoteConfiguration(),
                refetchConfig(),
            ]).catch((error) => {
                onlineServicesLog.error(
                    "Account configuration refresh failed after Recovery Kit creation",
                    { error },
                );
            });
            return "recovery-kit";
        } catch (error) {
            onlineServicesLog.error(
                "Online Services account registration failed",
                { error, purpose: DEVICE_PURPOSE },
            );
            setMessage({
                tone: "error",
                text:
                    error instanceof Error
                        ? error.message
                        : t`Registration failed.`,
            });
        } finally {
            captchaToken = null;
            registrationPendingRef.current = false;
            setBusy(false);
        }
    };

    const checkRecoverForm = (): boolean => {
        if (!cloudOn) {
            setMessage({
                tone: "error",
                text: t`Online Services are disabled in this app.`,
            });
            return false;
        }
        if (!recoverUserId.trim() || !recoverPhrase.trim()) {
            setMessage({
                tone: "error",
                text: t`User ID and recovery phrase are required.`,
            });
            return false;
        }
        const words = countRecoveryPhraseWords(
            joinRecoveryPhrase(splitRecoveryPhraseIntoSlots(recoverPhrase)),
        );
        if (words !== RECOVERY_PHRASE_WORD_COUNT) {
            const wordCount = RECOVERY_PHRASE_WORD_COUNT;
            setMessage({
                tone: "error",
                text: t`Recovery phrase must be exactly ${wordCount} words.`,
            });
            return false;
        }
        setMessage(null);
        return true;
    };

    const recoveringRef = useRef(false);
    /**
     * A recovery the server accepted but this vault has not saved yet. It
     * lives only in memory, so it holds off auto-lock until it is saved.
     */
    const acceptedRecoveryRef = useRef<{
        generation: number;
        deviceId: string;
        userId: string;
        publicKeyJWK: string;
        privateKeyJWK: string;
    } | null>(null);
    // Held from sending the Kit until the accepted account is saved.
    const lockHoldRef = useRef<(() => void) | null>(null);
    const releaseLockHold = () => {
        lockHoldRef.current?.();
        lockHoldRef.current = null;
    };
    const mountedRef = useRef(true);
    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            lockHoldRef.current?.();
            lockHoldRef.current = null;
        };
    }, []);

    // A retry reuses the accepted binding and never resends the spent Kit.
    const finishRecovery = async (
        accepted: NonNullable<typeof acceptedRecoveryRef.current>,
    ): Promise<RecoveryOutcome> => {
        const { generation, deviceId, userId, publicKeyJWK, privateKeyJWK } =
            accepted;
        let step = "saving to this vault";
        try {
            const save = async () => {
                assertAccountVaultSession(generation);
                const result = await persistAccountMutation((currentVault) => {
                    const next = Object.assign(new Vault(), currentVault);
                    Vault.bindOnlineServices(
                        next,
                        new OnlineServices(
                            deviceId,
                            userId,
                            publicKeyJWK,
                            privateKeyJWK,
                        ),
                    );
                    return next;
                });
                assertAccountVaultSession(generation);
                return result;
            };
            let persisted = await save();
            if (!persisted.ok) {
                onlineServicesLog.warn(
                    "Account recovery save failed, retrying",
                    { step },
                );
                persisted = await save();
            }
            if (!persisted.ok) {
                onlineServicesLog.error("Account recovery failed", {
                    step,
                    reason: "saveFailed",
                });
                return { state: "saveFailed" };
            }
            releaseLockHold();
            acceptedRecoveryRef.current = null;
            setOnlineServicesData({
                deviceId,
                sessionToken: null,
                sessionExpiresAt: null,
                remoteData: null,
            });
            step = "signing in";
            await establishOnlineServicesSession({ deviceId, privateKeyJWK });
            assertAccountVaultSession(generation);
            step = "loading the account";
            const config = await refreshAccountConfiguration();
            assertAccountVaultSession(generation);
            const kitMissing = !!config && !config.recoveryTokenCreatedAt;
            onlineServicesLog.info("Account recovery finished", { kitMissing });
            return { state: kitMissing ? "kitMissing" : "recovered" };
        } catch (error) {
            const state = acceptedRecoveryRef.current
                ? "saveFailed"
                : "notConnected";
            onlineServicesLog.error("Account recovery failed", {
                step,
                reason: state,
                name: error instanceof Error ? error.name : undefined,
            });
            return { state };
        }
    };

    // Recovery spends the Kit used; review accounts keep theirs.
    // Resolves null when another recovery is already running.
    const handleRecover = async (
        onStage: (stage: "check" | "recovering" | "connecting") => void,
    ): Promise<RecoveryOutcome | null> => {
        if (recoveringRef.current) return null;
        if (!checkRecoverForm()) return { state: "invalid" };
        recoveringRef.current = true;
        const generation = getVaultSessionGeneration();
        const userId = recoverUserId.trim();
        const normalizedPhrase = joinRecoveryPhrase(
            splitRecoveryPhraseIntoSlots(recoverPhrase),
        );
        setBusy(true);
        setMessage(null);
        let captchaToken: string | null = null;
        let step = "human check";
        onlineServicesLog.info("Account recovery started");
        try {
            assertAccountVaultSession(generation);
            onStage("check");
            captchaToken = await requestToken("auth_recover");
            if (captchaToken == null) {
                onlineServicesLog.warn(
                    "Account recovery stopped before the human check passed",
                );
                return { state: "checkIncomplete" };
            }
            assertAccountVaultSession(generation);
            onStage("recovering");
            step = "key generation";
            const { publicKey, pqPublicKey, privateKey } =
                await generateKeyPair();
            assertAccountVaultSession(generation);
            const publicKeyJWK = publicKeyJwkToString(publicKey);
            const privateKeyJWK = privateKeyJwkToString(privateKey);
            step = "recovery request";
            // A lock while the answer is out would lose an acceptance.
            if (mountedRef.current) lockHoldRef.current = holdAutoLock();
            onlineServicesLog.info("Account recovery request sent");
            const { deviceId } = await recoverMut.mutateAsync({
                userId,
                recoveryPhrase: normalizedPhrase,
                newPublicKeyJWK: publicKeyJWK,
                pqPublicKey,
                captchaToken,
            });
            onlineServicesLog.info("Account recovery accepted");
            acceptedRecoveryRef.current = {
                generation,
                deviceId,
                userId,
                publicKeyJWK,
                privateKeyJWK,
            };
            captchaToken = "";
            setRecoverPhrase("");
            onStage("connecting");
            return await finishRecovery(acceptedRecoveryRef.current);
        } catch (error) {
            const code =
                error instanceof TRPCClientError
                    ? (error.data as { code?: string } | undefined)?.code
                    : undefined;
            // Once sent, a vault change says nothing about what the server did.
            const outcome: RecoveryOutcome =
                step === "recovery request"
                    ? refusedRecovery(code)
                    : !isSameActiveVaultSession(generation)
                      ? { state: "failed", cause: "vault" }
                      : {
                            state: "failed",
                            cause: "device",
                            detail:
                                error instanceof Error
                                    ? error.message
                                    : undefined,
                        };
            onlineServicesLog.error("Account recovery failed", {
                step,
                reason:
                    outcome.state === "failed" ? outcome.cause : outcome.state,
                code,
                name: error instanceof Error ? error.name : undefined,
            });
            return outcome;
        } finally {
            if (!acceptedRecoveryRef.current) releaseLockHold();
            captchaToken = null;
            recoveringRef.current = false;
            setBusy(false);
        }
    };

    const retryRecoverySave = async (): Promise<RecoveryOutcome | null> => {
        const accepted = acceptedRecoveryRef.current;
        if (!accepted || recoveringRef.current) return null;
        recoveringRef.current = true;
        setBusy(true);
        try {
            return await finishRecovery(accepted);
        } finally {
            recoveringRef.current = false;
            setBusy(false);
        }
    };

    const handleGenerateRecovery = async (): Promise<boolean> => {
        const generation = getVaultSessionGeneration();
        setMessage(null);
        try {
            assertAccountVaultSession(generation);
            const result = await genRecoveryMut.mutateAsync();
            assertAccountVaultSession(generation);
            setRecoveryKit({
                userId: result.userId,
                recoveryPhrase: result.token,
            });
            setRecoveryKitFromRegistration(false);
            await Promise.all([
                syncOnlineServicesRemoteConfiguration(),
                refetchConfig(),
            ]);
            assertAccountVaultSession(generation);
            return true;
        } catch (error) {
            setMessage({
                tone: "error",
                text:
                    error instanceof Error
                        ? error.message
                        : t({
                              message: "Failed",
                              comment:
                                  "Fallback error when creating or rotating a Recovery Kit fails",
                          }),
            });
            return false;
        }
    };

    const handleRotateRecovery = async () => {
        const generation = getVaultSessionGeneration();
        setMessage(null);
        try {
            assertAccountVaultSession(generation);
            const result = await rotateRecoveryMut.mutateAsync();
            assertAccountVaultSession(generation);
            setRecoveryKit({
                userId: result.userId,
                recoveryPhrase: result.token,
            });
            setRecoveryKitFromRegistration(false);
            setRotateRecoveryOpen(false);
            await Promise.all([
                syncOnlineServicesRemoteConfiguration(),
                refetchConfig(),
            ]);
            assertAccountVaultSession(generation);
            router.push("/(app)/account/recovery-kit");
        } catch (error) {
            setMessage({
                tone: "error",
                text:
                    error instanceof Error
                        ? error.message
                        : t({
                              message: "Failed",
                              comment:
                                  "Fallback error when creating or rotating a Recovery Kit fails",
                          }),
            });
        }
    };

    const handleRefresh = async () => {
        setBusy(true);
        setMessage(null);
        try {
            if (Vault.isOnlineServicesBound(vault) && !hasSession) {
                await establishOnlineServicesSession({
                    deviceId: vault.OnlineServices.DeviceId,
                    privateKeyJWK: vault.OnlineServices.PrivateKeyJWK,
                });
            }
            await refreshAccountConfiguration();
        } catch (error) {
            setMessage({
                tone: "error",
                text:
                    error instanceof Error ? error.message : t`Refresh failed.`,
            });
        } finally {
            setBusy(false);
        }
    };

    useEffect(() => {
        if (
            !accountExitPending ||
            removeLocalBindingPending ||
            deleteAccountPending ||
            deleteUserMut.isPending ||
            deleteChallengeMut.isPending
        ) {
            return;
        }
        setAccountExitPending(false);
        router.dismissTo("/(app)/(tabs)/account");
    }, [
        accountExitPending,
        deleteAccountPending,
        deleteChallengeMut.isPending,
        deleteUserMut.isPending,
        removeLocalBindingPending,
    ]);

    const handleRemoveLocalBinding = async () => {
        const generation = getVaultSessionGeneration();
        setRemoveLocalBindingPending(true);
        try {
            assertAccountVaultSession(generation);
            await logoutOnlineServicesSession();
            assertAccountVaultSession(generation);
            const persisted = await persistAccountMutation((currentVault) => {
                const next = Object.assign(new Vault(), currentVault);
                Vault.unbindOnlineServices(next);
                return next;
            });
            assertAccountVaultSession(generation);
            if (!persisted.ok) {
                setMessage({ tone: "error", text: persisted.message });
                return;
            }
            setRemoveLocalBindingOpen(false);
            setAccountExitPending(true);
        } catch (error) {
            onlineServicesLog.error(
                "Failed to remove local Online Services binding",
                { error },
            );
            setMessage({
                tone: "error",
                text:
                    error instanceof Error
                        ? error.message
                        : t`Failed to remove local binding.`,
            });
        } finally {
            setRemoveLocalBindingPending(false);
        }
    };

    const handleDeleteAccount = async () => {
        const generation = getVaultSessionGeneration();
        if (!remoteConfig?.root) {
            setMessage({
                tone: "error",
                text: t`Only the root device can delete the account.`,
            });
            return;
        }
        if (!Vault.isOnlineServicesBound(vault)) {
            setMessage({
                tone: "error",
                text: t`Online Services binding required.`,
            });
            return;
        }
        setDeleteAccountPending(true);
        try {
            assertAccountVaultSession(generation);
            const challenge = await deleteChallengeMut.mutateAsync();
            assertAccountVaultSession(generation);
            const { signature, pqSignature } = await signDeviceChallenge(
                vault.OnlineServices.PrivateKeyJWK,
                Uint8Array.fromBase64(challenge.challenge),
                "delete",
                signMlDsaNatively,
            );
            assertAccountVaultSession(generation);
            await deleteUserMut.mutateAsync({
                challengeId: challenge.challengeId,
                signature,
                pqSignature,
            });
            assertAccountVaultSession(generation);
            const persisted = await persistAccountMutation((currentVault) => {
                const next = Object.assign(new Vault(), currentVault);
                Vault.unbindOnlineServices(next);
                return next;
            });
            assertAccountVaultSession(generation);
            if (!persisted.ok) {
                setMessage({ tone: "error", text: persisted.message });
                return;
            }
            onlineServicesStore.set(onlineServicesDataAtom, null);
            onlineServicesStore.set(
                onlineServicesAuthConnectionStatusAtom,
                onlineServicesAuthenticationStatus.disconnected(),
            );
            setDeleteAccountOpen(false);
            setAccountExitPending(true);
        } catch (error) {
            onlineServicesLog.error("Online Services account deletion failed", {
                error,
            });
            setMessage({
                tone: "error",
                text:
                    error instanceof Error ? error.message : t`Delete failed.`,
            });
        } finally {
            setDeleteAccountPending(false);
        }
    };

    const mutationBusy =
        registerMut.isPending ||
        recoverMut.isPending ||
        deleteUserMut.isPending ||
        deleteChallengeMut.isPending ||
        removeLocalBindingPending ||
        busy;

    return {
        authStatus,
        bound,
        cloudOn,
        hasSession,
        remoteConfig,
        subscription,
        isRoot: !!remoteConfig?.root,
        recoveryPhraseAlreadyOnServer: !!remoteConfig?.recoveryTokenCreatedAt,
        recoverUserId,
        setRecoverUserId,
        recoverPhrase,
        setRecoverPhrase,
        message,
        setMessage,
        mutationBusy,
        registerPending: registerMut.isPending,
        recoverPending: recoverMut.isPending,
        genRecoveryPending: genRecoveryMut.isPending,
        rotateRecoveryPending: rotateRecoveryMut.isPending,
        recoveryKit,
        recoveryKitFromRegistration,
        clearRecoveryKit: () => {
            setRecoveryKit(null);
            setRecoveryKitFromRegistration(false);
        },
        handleRegister,
        checkRecoverForm,
        handleRecover,
        retryRecoverySave,
        handleGenerateRecovery,
        handleRefresh,
        openRemoveLocalBinding: () => setRemoveLocalBindingOpen(true),
        openRotateRecovery: () => setRotateRecoveryOpen(true),
        openDeleteAccount: () => setDeleteAccountOpen(true),
        humanCheck,
        cancelHumanCheck,
        dialogs: (
            <>
                <Dialog
                    open={rotateRecoveryOpen}
                    placement="bottom"
                    onOpenChange={setRotateRecoveryOpen}
                >
                    <DialogHeader>
                        <DialogTitle>{t`Rotate Recovery Kit?`}</DialogTitle>
                        <DialogDescription>
                            {t`This immediately replaces the current recovery phrase. Existing Recovery Kits will stop working. The new kit is shown once.`}
                        </DialogDescription>
                    </DialogHeader>
                    <DialogFooter>
                        <Button
                            variant="secondary"
                            disabled={rotateRecoveryMut.isPending}
                            onPress={() => setRotateRecoveryOpen(false)}
                        >
                            {t`Cancel`}
                        </Button>
                        <Button
                            variant="destructive"
                            loading={rotateRecoveryMut.isPending}
                            onPress={() => void handleRotateRecovery()}
                        >
                            {t`Rotate kit`}
                        </Button>
                    </DialogFooter>
                </Dialog>
                <Dialog
                    open={removeLocalBindingOpen}
                    dismissible={!removeLocalBindingPending}
                    placement="bottom"
                    onOpenChange={setRemoveLocalBindingOpen}
                >
                    <DialogHeader>
                        <DialogTitle>{t`Disconnect this device?`}</DialogTitle>
                        <DialogDescription>
                            {t`This vault will forget its saved Online Services access. Your local vault and online account will remain. To reconnect this vault, you’ll need your Recovery Kit or an invitation from a linked device.`}
                        </DialogDescription>
                    </DialogHeader>
                    <DialogFooter>
                        <Button
                            variant="secondary"
                            disabled={removeLocalBindingPending}
                            onPress={() => setRemoveLocalBindingOpen(false)}
                        >
                            {t`Cancel`}
                        </Button>
                        <Button
                            variant="destructive"
                            loading={removeLocalBindingPending}
                            onPress={() => void handleRemoveLocalBinding()}
                        >
                            {t`Disconnect device`}
                        </Button>
                    </DialogFooter>
                </Dialog>
                <Dialog
                    open={deleteAccountOpen}
                    placement="bottom"
                    onOpenChange={setDeleteAccountOpen}
                >
                    <DialogHeader>
                        <DialogTitle>{t`Delete account?`}</DialogTitle>
                        <DialogDescription>
                            {t`This permanently removes the server account. Root device only. This action cannot be undone.`}
                        </DialogDescription>
                    </DialogHeader>
                    <DialogFooter>
                        <Button
                            variant="secondary"
                            disabled={deleteAccountPending}
                            onPress={() => setDeleteAccountOpen(false)}
                        >
                            {t`Cancel`}
                        </Button>
                        <Button
                            variant="destructive"
                            loading={deleteAccountPending}
                            onPress={() => void handleDeleteAccount()}
                        >
                            {t`Delete account`}
                        </Button>
                    </DialogFooter>
                </Dialog>
            </>
        ),
        configFetching,
        subscriptionFetching,
    };
}

type AccountController = Omit<
    ReturnType<typeof useCreateAccountController>,
    "dialogs"
>;
const AccountControllerContext = createContext<AccountController | null>(null);

/** Screens render humanCheck where it belongs: inline, or as a dialog over a sheet. */
export function AccountControllerProvider({
    children,
    humanCheckDialog = false,
}: {
    children: ReactNode;
    /** For a sheet, which cannot show inline content under its loading overlay. */
    humanCheckDialog?: boolean;
}) {
    const { dialogs, ...controller } =
        useCreateAccountController(humanCheckDialog);
    return (
        <AccountControllerContext.Provider value={controller}>
            {children}
            {dialogs}
        </AccountControllerContext.Provider>
    );
}

export function useAccountController(): AccountController {
    const controller = useContext(AccountControllerContext);
    if (!controller) {
        throw new Error(
            "useAccountController must be used inside AccountControllerProvider.",
        );
    }
    return controller;
}
