import {
    useCallback,
    useEffect,
    useEffectEvent,
    useRef,
    useState,
    type RefObject,
} from "react";
import {
    Platform,
    Pressable,
    View,
    type TextInputInstance,
} from "react-native";
import { router, useFocusEffect } from "expo-router";
import { useSetAtom } from "jotai";
import { useLingui } from "@lingui/react/macro";
import {
    AlertCircle,
    ChevronDown,
    Fingerprint,
    Inbox,
    LockKeyhole,
} from "lucide-react-native";

import {
    listVaults,
    deleteVault,
    VaultMetadata,
} from "@/app_lib/vault-utils/storage";
import {
    EncryptionAlgorithm,
    KeyDerivationFunction,
    AdditionalKeyProtectionKind,
} from "@cryptex-industries/vault-core/proto";
import {
    KeyDerivationConfig_Argon2ID,
    KeyDerivationConfig_PBKDF2,
} from "@cryptex-industries/vault-core/vault-utils/encryption";
import {
    decryptWithDEK,
    isEnvelopeBlob,
} from "@cryptex-industries/vault-core/vault-utils/envelope-encryption";
import * as VaultUtilTypes from "@cryptex-industries/vault-core/proto";
import {
    Directory,
    LinkedDevices,
    TOTP,
    Vault,
    VaultCredential,
} from "@cryptex-industries/vault-core/vault-utils/vault";
import { ensureSyncKemKeypair } from "@cryptex-industries/vault-core/vault-utils/post-quantum-kem";
import { androidCredentials } from "@/utils/android-credentials";
import { ensureSyncSigningKeypair } from "@cryptex-industries/vault-core/vault-utils/sync-signing";
import type {
    VaultPendingUnlock,
    VaultRevealSecrets,
} from "@cryptex-industries/vault-core/vault-utils/vault-unlock-types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Text } from "@/components/ui/text";
import { Icon } from "@/components/ui/icon";
import { InlineNotice } from "@/components/inline-notice";
import { showSnackbar } from "@/components/snackbar";
import { EmptyState } from "@/components/empty-state";
import {
    Dialog,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { PasswordStrengthMeter } from "@/components/vault/password-strength-meter";
import {
    AdditionalKeyProtectionOptions,
    choiceToSource,
    isProtectionPhraseKind,
    type AdditionalKeyProtectionChoice,
} from "@/components/vault-security/additional-key-protection-options";
import { SecretReveal } from "@/components/vault-security/secret-reveal";
import { unlockedVaultAtom, unlockedVaultMetadataAtom } from "@/utils/atoms";
import {
    getVaultSessionGeneration,
    setVaultDEKInSessionForMetadata,
} from "@/utils/vault-session";
import {
    clearSecureDek,
    isBiometricAvailable,
    isSecureDekEnrolled,
    unlockWithSecureDek,
} from "@/lib/secure-dek";
import { cn } from "@/lib/utils";
import { clearDeviceAdditionalKeyProtection } from "@/app_lib/vault-utils/vault-key-store";
import { clearPendingSecretFromClipboard } from "@/utils/clipboard";
import { clearIosCredentialIdentities } from "@/utils/ios-credential-identities";
import { clearIosAutofillInbox } from "@/utils/ios-autofill-inbox";
import {
    VaultEntryAction,
    VaultEntryAssurance,
    VaultEntryFieldError,
    VaultEntryTextButton,
} from "@/components/vault-entry-ui";

type UnlockTabProps = {
    onFeedback: (message: string) => void;
    returnTo?: string;
    restoredVaultId?: number;
    onVaultDeleted?: () => void;
};

type PendingRecovery = {
    metadata: VaultMetadata;
    recoveryCode: string;
};

export function UnlockTab({
    onFeedback,
    returnTo,
    restoredVaultId,
    onVaultDeleted,
}: UnlockTabProps) {
    const { t } = useLingui();
    const setUnlockedVault = useSetAtom(unlockedVaultAtom);
    const setUnlockedVaultMetadata = useSetAtom(unlockedVaultMetadataAtom);

    const [vaults, setVaults] = useState<VaultMetadata[]>([]);
    const [selectedId, setSelectedId] = useState<number | null>(null);
    const [passphrase, setPassphrase] = useState("");
    const [additionalKeyProtection, setAdditionalKeyProtection] = useState("");
    const [useRecovery, setUseRecovery] = useState(false);
    const [recoveryCode, setRecoveryCode] = useState("");
    const [loading, setLoading] = useState(false);
    const [fieldErrors, setFieldErrors] = useState({
        passphrase: "",
        additionalKeyProtection: "",
        recovery: "",
        managedName: "",
        newPassword: "",
        confirmPassword: "",
    });
    const [biometricOk, setBiometricOk] = useState<boolean | null>(null);
    const [enrollment, setEnrollment] = useState<{
        id: number;
        enrolled: boolean;
    } | null>(null);
    // Set on mount (launch or lock) and on a vault pick or restore. The next
    // finished check then prompts for biometrics or focuses the password.
    const [autoUnlock, setAutoUnlock] = useState(true);
    const [manageOpen, setManageOpen] = useState(false);
    const [deleteTarget, setDeleteTarget] = useState<{
        id: number;
        name: string;
    } | null>(null);
    const [vaultPickerOpen, setVaultPickerOpen] = useState(false);
    const [managedName, setManagedName] = useState("");
    const [managedDescription, setManagedDescription] = useState("");

    const [pendingRecovery, setPendingRecovery] =
        useState<PendingRecovery | null>(null);
    const [pendingUnlockAfterAck, setPendingUnlockAfterAck] =
        useState<VaultPendingUnlock<VaultMetadata> | null>(null);
    const [newPassword, setNewPassword] = useState("");
    const [confirmPassword, setConfirmPassword] = useState("");
    const [factorChoice, setFactorChoice] =
        useState<AdditionalKeyProtectionChoice>("none");
    const [revealProtectionPhrase, setRevealProtectionPhrase] = useState<
        string | null
    >(null);
    const [revealRecovery, setRevealRecovery] = useState<string | null>(null);
    const [recoveryAck, setRecoveryAck] = useState(false);
    const [protectionPhraseAck, setProtectionPhraseAck] = useState(false);
    const passphraseRef = useRef<TextInputInstance>(null);
    const additionalKeyProtectionRef = useRef<TextInputInstance>(null);
    const recoveryRef = useRef<TextInputInstance>(null);
    const managedNameRef = useRef<TextInputInstance>(null);
    const newPasswordRef = useRef<TextInputInstance>(null);
    const confirmPasswordRef = useRef<TextInputInstance>(null);
    const unlockAttemptRef = useRef(0);

    const setFieldError = (
        field: keyof typeof fieldErrors,
        message: string,
        ref?: RefObject<TextInputInstance | null>,
    ) => {
        setFieldErrors((current) => ({ ...current, [field]: message }));
        if (ref) requestAnimationFrame(() => ref.current?.focus());
    };

    const clearFieldError = (field: keyof typeof fieldErrors) => {
        setFieldErrors((current) =>
            current[field] ? { ...current, [field]: "" } : current,
        );
    };

    const refresh = useCallback(async () => {
        const list = await listVaults();
        setVaults(list);
        if (list.length > 0 && selectedId == null) {
            setSelectedId((current) => current ?? list[0]?.DBIndex ?? null);
        }
    }, [selectedId]);

    useFocusEffect(
        useCallback(() => {
            void refresh();
            void isBiometricAvailable().then(setBiometricOk);
            return () => {
                unlockAttemptRef.current += 1;
                setLoading(false);
            };
        }, [refresh]),
    );

    const selectVault = useCallback((id: number | null) => {
        setSelectedId(id);
        setAdditionalKeyProtection("");
        setFieldErrors((current) => ({
            ...current,
            passphrase: "",
            additionalKeyProtection: "",
            recovery: "",
        }));
    }, []);

    useEffect(() => {
        if (restoredVaultId == null) return;
        selectVault(restoredVaultId);
        setAutoUnlock(true);
    }, [restoredVaultId, selectVault]);

    useEffect(() => {
        let current = true;
        if (selectedId == null) {
            return;
        }
        void isSecureDekEnrolled(selectedId).then(
            (enrolled) => {
                if (current) setEnrollment({ id: selectedId, enrolled });
            },
            () => {
                if (current) setEnrollment({ id: selectedId, enrolled: false });
            },
        );
        return () => {
            current = false;
        };
    }, [selectedId]);

    const selected = vaults.find((v) => v.DBIndex === selectedId);
    const secureDekEnrolled =
        enrollment?.id === selectedId && enrollment.enrolled;
    const selectedMemLimit =
        selected?.Blob?.KDFConfigArgon2ID?.memLimit ??
        KeyDerivationConfig_Argon2ID.DEFAULT_MEM_LIMIT;
    const damaged = selected != null && !selected.Blob;
    const highMemWarning = !damaged && selectedMemLimit > 128;
    const selectedRequiresPassphrase =
        !useRecovery &&
        isProtectionPhraseKind(selected?.Blob?.Envelope?.PrimaryProtectionKind);
    const webauthnVault =
        selected?.Blob?.Envelope?.PrimaryProtectionKind ===
        AdditionalKeyProtectionKind.WEBAUTHN_PRF;

    const openManager = () => {
        if (!selected) return;
        setManagedName(selected.Name);
        setManagedDescription(selected.Description);
        clearFieldError("managedName");
        setManageOpen(true);
    };

    const saveMetadata = async () => {
        if (!selected) return;
        if (!managedName.trim()) {
            setFieldError(
                "managedName",
                t`Enter a name for this vault.`,
                managedNameRef,
            );
            return;
        }
        const previousName = selected.Name;
        const previousDescription = selected.Description;
        try {
            selected.Name = managedName.trim();
            selected.Description = managedDescription.trim();
            await selected.save(null, new Uint8Array(0));
            setManageOpen(false);
            await refresh();
            onFeedback(t`Vault details updated.`);
        } catch {
            selected.Name = previousName;
            selected.Description = previousDescription;
            onFeedback(t`Could not save these vault details. Try again.`);
        }
    };

    const confirmDelete = () => {
        if (selected?.DBIndex == null) return;
        setDeleteTarget({ id: selected.DBIndex, name: selected.Name });
    };

    const deleteSelectedVault = () => {
        if (!deleteTarget) return;
        const { id } = deleteTarget;
        setDeleteTarget(null);
        void (async () => {
            await Promise.all([
                deleteVault(id),
                clearDeviceAdditionalKeyProtection(id),
                clearSecureDek(id),
                clearIosCredentialIdentities(id),
                clearIosAutofillInbox(id),
                clearPendingSecretFromClipboard(),
            ]);
            setSelectedId(null);
            setManageOpen(false);
            await refresh();
            onVaultDeleted?.();
            onFeedback(t`Vault removed from this device.`);
        })();
    };
    // deleteTarget clears as the sheet starts closing, so keep the name on screen.
    const vaultName = deleteTarget?.name ?? selected?.Name;

    const finalizeUnlock = (
        metadata: VaultMetadata,
        vault: Vault,
        dek: CryptoKey,
    ) => {
        setVaultDEKInSessionForMetadata(metadata, dek);
        setUnlockedVaultMetadata(metadata);
        setUnlockedVault(vault);
        // A pending Android autofill/credential-manager request survives the
        // unlock round-trip in the native module; it outranks any returnTo
        // param, which can be lost because the locked manager is usually
        // already mounted without params when the request arrives.
        if (
            Platform.OS === "android" &&
            androidCredentials.available &&
            androidCredentials.getPendingRequest()
        ) {
            router.replace("/credential-request" as never);
            return;
        }
        if (androidCredentials.takeExpiredRequest())
            showSnackbar(
                t`This credential request expired. Return to the app or browser and try again.`,
            );
        router.replace((returnTo ?? "/(app)/(tabs)/vault") as never);
    };

    const handleUnlock = async () => {
        // A hardware keyboard can still reach the dimmed form.
        if (damaged || loading) return;
        if (!selected) {
            onFeedback(t`Select a vault.`);
            return;
        }
        const next = {
            recovery:
                useRecovery && !recoveryCode.trim()
                    ? t`Enter your vault recovery code.`
                    : "",
            passphrase:
                !useRecovery && !passphrase.trim()
                    ? t`Enter your master password.`
                    : "",
            additionalKeyProtection:
                selectedRequiresPassphrase && !additionalKeyProtection.trim()
                    ? t`Enter the generated protection phrase saved with this vault.`
                    : "",
        };
        setFieldErrors((current) => ({ ...current, ...next }));
        const first = next.recovery
            ? recoveryRef
            : next.passphrase
              ? passphraseRef
              : next.additionalKeyProtection
                ? additionalKeyProtectionRef
                : null;
        if (first) {
            requestAnimationFrame(() => first.current?.focus());
            return;
        }
        if (!useRecovery && webauthnVault) {
            onFeedback(
                t`This vault uses WebAuthn PRF. Unlock from desktop, or use recovery code to set a new password.`,
            );
            return;
        }

        const generation = getVaultSessionGeneration();
        const attempt = ++unlockAttemptRef.current;
        setLoading(true);
        const decryption = selected.decryptVault(
            useRecovery ? "" : passphrase,
            selected.Blob?.Algorithm ?? EncryptionAlgorithm.XChaCha20Poly1305,
            selected.Blob?.KeyDerivationFunc ?? KeyDerivationFunction.Argon2ID,
            {
                iterations:
                    selected.Blob?.KDFConfigPBKDF2?.iterations ??
                    KeyDerivationConfig_PBKDF2.DEFAULT_ITERATIONS,
                memLimit:
                    selected.Blob?.KDFConfigArgon2ID?.memLimit ??
                    KeyDerivationConfig_Argon2ID.DEFAULT_MEM_LIMIT,
                opsLimit:
                    selected.Blob?.KDFConfigArgon2ID?.opsLimit ??
                    KeyDerivationConfig_Argon2ID.DEFAULT_OPS_LIMIT,
            },
            {
                masterPassword: useRecovery ? "" : passphrase,
                useRecovery,
                recoveryCode: useRecovery ? recoveryCode.trim() : undefined,
                protectionPhrase:
                    !useRecovery && additionalKeyProtection.trim()
                        ? additionalKeyProtection.trim()
                        : undefined,
            },
        );

        const result = await decryption.catch(async () => {
            // A failed save can leave an unsaved upgrade in the selected vault.
            if (unlockAttemptRef.current === attempt) await refresh();
            return null;
        });
        if (unlockAttemptRef.current !== attempt) return;
        setLoading(false);
        if (generation !== getVaultSessionGeneration()) return;
        if (!result) {
            onFeedback(t`Could not unlock this vault. Try again.`);
            return;
        }
        if (result.isErr()) {
            if (useRecovery) {
                setFieldError(
                    "recovery",
                    t`That recovery code could not unlock this vault. Check it and try again.`,
                    recoveryRef,
                );
            } else if (selectedRequiresPassphrase) {
                const message = t`The password or protection phrase is incorrect. Check both and try again.`;
                setFieldErrors((current) => ({
                    ...current,
                    passphrase: message,
                    additionalKeyProtection: message,
                }));
                requestAnimationFrame(() => passphraseRef.current?.focus());
            } else {
                setFieldError(
                    "passphrase",
                    t`That password could not unlock this vault. Check it and try again.`,
                    passphraseRef,
                );
            }
            return;
        }

        if (useRecovery) {
            // Forgot-password path: require a new master password and optional protection.
            // before entering the vault session.
            setPendingRecovery({
                metadata: selected,
                recoveryCode: recoveryCode.trim(),
            });
            setNewPassword("");
            setConfirmPassword("");
            setFactorChoice("none");
            setRevealProtectionPhrase(null);
            setProtectionPhraseAck(false);
            return;
        }

        if (result.value.revealSecrets?.recoveryCode) {
            const reveal: VaultRevealSecrets = result.value.revealSecrets;
            setRevealRecovery(reveal.recoveryCode);
            setRevealProtectionPhrase(reveal.protectionPhrase ?? null);
            setRecoveryAck(false);
            setProtectionPhraseAck(false);
            setPendingUnlockAfterAck({
                metadata: selected,
                vault: result.value.vault,
                dek: result.value.dek,
            });
            return;
        }

        finalizeUnlock(selected, result.value.vault, result.value.dek);
    };

    const handleRecoveryRekey = async () => {
        if (!pendingRecovery) return;
        const next = {
            newPassword: newPassword ? "" : t`Enter a new master password.`,
            confirmPassword: !confirmPassword
                ? t`Confirm your new master password.`
                : newPassword === confirmPassword
                  ? ""
                  : t`Enter the same password again.`,
        };
        setFieldErrors((current) => ({ ...current, ...next }));
        const first = next.newPassword
            ? newPasswordRef
            : next.confirmPassword
              ? confirmPasswordRef
              : null;
        if (first) {
            requestAnimationFrame(() => first.current?.focus());
            return;
        }
        if (factorChoice === "webauthn") {
            onFeedback(t`WebAuthn PRF is not available on mobile yet.`);
            return;
        }

        setLoading(true);
        try {
            const { metadata, recoveryCode: code } = pendingRecovery;
            const rekey = await metadata.reconfigureSecurity({
                currentMasterPassword: "",
                currentRecoveryCode: code,
                newMasterPassword: newPassword,
                additionalKeyProtection: choiceToSource(factorChoice),
                kdfConfig: new KeyDerivationConfig_Argon2ID(
                    metadata.Blob?.KDFConfigArgon2ID?.memLimit ?? 128,
                    metadata.Blob?.KDFConfigArgon2ID?.opsLimit ?? 3,
                ),
            });
            if (rekey.isErr()) {
                const reason = rekey.error;
                onFeedback(t`Failed to set new password: ${reason}`);
                return;
            }

            if (rekey.value?.protectionPhrase) {
                setRevealProtectionPhrase(rekey.value.protectionPhrase);
                setProtectionPhraseAck(false);
            }

            const unlock = await metadata.decryptVault(
                newPassword,
                metadata.Blob?.Algorithm ??
                    EncryptionAlgorithm.XChaCha20Poly1305,
                metadata.Blob?.KeyDerivationFunc ??
                    KeyDerivationFunction.Argon2ID,
                {
                    iterations:
                        metadata.Blob?.KDFConfigPBKDF2?.iterations ??
                        KeyDerivationConfig_PBKDF2.DEFAULT_ITERATIONS,
                    memLimit:
                        metadata.Blob?.KDFConfigArgon2ID?.memLimit ??
                        KeyDerivationConfig_Argon2ID.DEFAULT_MEM_LIMIT,
                    opsLimit:
                        metadata.Blob?.KDFConfigArgon2ID?.opsLimit ??
                        KeyDerivationConfig_Argon2ID.DEFAULT_OPS_LIMIT,
                },
                {
                    masterPassword: newPassword,
                    protectionPhrase: rekey.value?.protectionPhrase,
                },
            );
            if (unlock.isErr()) {
                onFeedback(t`Password set, but unlock failed. Try Unlock tab.`);
                setPendingRecovery(null);
                await refresh();
                return;
            }

            if (rekey.value?.protectionPhrase) {
                setRevealProtectionPhrase(rekey.value.protectionPhrase);
                setProtectionPhraseAck(false);
                setPendingUnlockAfterAck({
                    metadata,
                    vault: unlock.value.vault,
                    dek: unlock.value.dek,
                });
                setPendingRecovery(null);
                return;
            }

            setPendingRecovery(null);
            finalizeUnlock(metadata, unlock.value.vault, unlock.value.dek);
        } catch {
            onFeedback(t`Failed to set new credentials.`);
        } finally {
            setLoading(false);
        }
    };

    const continueAfterPassphraseAck = () => {
        if (
            !pendingUnlockAfterAck ||
            (revealRecovery != null && !recoveryAck) ||
            (revealProtectionPhrase != null && !protectionPhraseAck)
        ) {
            return;
        }
        const { metadata, vault, dek } = pendingUnlockAfterAck;
        setPendingUnlockAfterAck(null);
        setRevealRecovery(null);
        setRevealProtectionPhrase(null);
        finalizeUnlock(metadata, vault, dek);
    };

    const handleBiometric = async (automatic = false) => {
        if (!selected?.DBIndex || !selected.Blob) return;
        const generation = getVaultSessionGeneration();
        const attempt = ++unlockAttemptRef.current;
        const isCurrentAttempt = () =>
            unlockAttemptRef.current === attempt &&
            getVaultSessionGeneration() === generation;
        setLoading(true);
        try {
            const dek = await unlockWithSecureDek(selected.DBIndex);
            if (!isCurrentAttempt()) return;
            if (!dek) {
                if (!automatic)
                    onFeedback(t`Biometric unlock cancelled or unavailable.`);
                return;
            }
            if (!isEnvelopeBlob(selected.Blob) || !selected.Blob.HeaderIV) {
                onFeedback(t`Vault format does not support biometric unlock.`);
                return;
            }
            const plainRes = await decryptWithDEK(
                dek,
                selected.Blob.Blob,
                selected.Blob.HeaderIV,
            );
            if (!isCurrentAttempt()) return;
            if (plainRes.isErr()) {
                onFeedback(t`Could not decrypt vault with stored key.`);
                return;
            }
            const vaultRaw = VaultUtilTypes.Vault.decode(plainRes.value);
            const vault = Object.assign(new Vault(), vaultRaw);
            vault.LinkedDevices = LinkedDevices.fromGeneric(
                vault.LinkedDevices,
            );
            vault.Credentials = vault.Credentials.map((credential) => {
                if (credential.TOTP) {
                    credential.TOTP = Object.assign(
                        new TOTP(),
                        credential.TOTP,
                    );
                }
                return Object.assign(new VaultCredential(), credential);
            });
            vault.Directories = vault.Directories.map((directory) =>
                Object.assign(new Directory(), directory),
            );
            await vault.upgrade();
            const generatedSyncKeys = await ensureSyncSigningKeypair(
                vault.LinkedDevices,
            );
            const generatedSyncKemKeys = await ensureSyncKemKeypair(
                vault.LinkedDevices,
            );
            if (!isCurrentAttempt()) return;
            if (generatedSyncKeys || generatedSyncKemKeys) {
                try {
                    await selected.save(vault, dek);
                } catch {
                    if (!isCurrentAttempt()) return;
                    onFeedback(t`Unlocked, but failed to persist sync keys.`);
                    return;
                }
            }
            if (!isCurrentAttempt()) return;
            finalizeUnlock(selected, vault, dek);
        } catch {
            if (isCurrentAttempt()) onFeedback(t`Biometric unlock failed.`);
        } finally {
            if (unlockAttemptRef.current === attempt) setLoading(false);
        }
    };

    const runAutoUnlock = useEffectEvent(() => {
        if (damaged || useRecovery || loading) return;
        if (biometricOk && secureDekEnrolled) void handleBiometric(true);
        else requestAnimationFrame(() => passphraseRef.current?.focus());
    });
    const autoUnlockReady =
        autoUnlock &&
        selected != null &&
        biometricOk != null &&
        enrollment?.id === selectedId;
    useEffect(() => {
        if (!autoUnlockReady) return;
        setAutoUnlock(false);
        runAutoUnlock();
    }, [autoUnlockReady]);

    if (vaults.length === 0) {
        return (
            <EmptyState
                icon={Inbox}
                title={t`No vaults yet`}
                description={t`Create a vault or restore a backup to get started.`}
            />
        );
    }

    const selectedName = selected?.Name || t`Unreadable name`;
    const unreadableName = (
        <Badge variant="outline" className="self-start">
            <Text>{t`Unreadable name`}</Text>
        </Badge>
    );
    const deleteDialog = (
        <Dialog
            open={deleteTarget != null}
            onOpenChange={(open) => !open && setDeleteTarget(null)}
            placement="bottom"
        >
            <DialogHeader>
                <DialogTitle>{t`Delete vault`}</DialogTitle>
                <DialogDescription>
                    {vaultName
                        ? t`Permanently delete “${vaultName}” from this device?`
                        : t`Permanently delete this damaged vault from this device?`}
                </DialogDescription>
            </DialogHeader>
            <DialogFooter>
                <Button
                    className="h-[54px] min-h-[54px]"
                    variant="outline"
                    onPress={() => setDeleteTarget(null)}
                >
                    {t`Cancel`}
                </Button>
                <Button
                    className="h-[54px] min-h-[54px]"
                    variant="destructive"
                    onPress={deleteSelectedVault}
                >
                    {t`Delete`}
                </Button>
            </DialogFooter>
        </Dialog>
    );

    return (
        <View>
            <Text className="mb-2.5 font-semibold text-[11px] uppercase tracking-[1.5px] text-muted-foreground">
                {t`On this device`}
            </Text>
            <Pressable
                accessibilityRole="button"
                accessibilityLabel={
                    damaged
                        ? t`Selected vault ${selectedName}, damaged. Choose another vault`
                        : t`Selected vault ${selectedName}. Choose another vault`
                }
                disabled={loading}
                onPress={() => {
                    if (!loading) setVaultPickerOpen(true);
                }}
                className="mb-5 min-h-[86px] flex-row items-center gap-[13px] rounded-md border border-l-[3px] border-border border-l-primary px-[18px] py-4"
            >
                <View className="h-12 w-12 items-center justify-center rounded-md bg-background">
                    <Icon
                        as={damaged ? AlertCircle : LockKeyhole}
                        size={22}
                        className={
                            damaged ? "text-destructive" : "text-primary"
                        }
                    />
                </View>
                <View className="flex-1">
                    {damaged && !selected.Name ? (
                        unreadableName
                    ) : (
                        <Text className="font-semibold text-base text-foreground">
                            {selected?.Name}
                        </Text>
                    )}
                    <Text
                        className={cn(
                            "mt-0.5 text-xs text-muted-foreground",
                            damaged && "text-destructive",
                        )}
                        numberOfLines={1}
                    >
                        {damaged
                            ? t`Damaged, can't be unlocked`
                            : selected?.Description ||
                              t`Encrypted on this device`}
                    </Text>
                </View>
                <Icon
                    as={ChevronDown}
                    size={20}
                    className="text-muted-foreground"
                />
            </Pressable>

            {damaged ? (
                // TODO: Move this vault state warning off InlineNotice.
                <>
                    <InlineNotice
                        className="mb-5"
                        tone="warning"
                        message={t`This vault's data on this device is damaged. Your master password and recovery code can't open it.\n\nTo get it back, use Restore if you have a backup, or Use invitation if it's on another device. Then you can delete the damaged copy.`}
                        action={{
                            label: t`Delete vault`,
                            onPress: confirmDelete,
                        }}
                    />
                    {deleteDialog}
                </>
            ) : null}

            <View
                className={cn(damaged && "opacity-40")}
                pointerEvents={damaged ? "none" : "auto"}
                accessibilityElementsHidden={damaged}
                importantForAccessibility={
                    damaged ? "no-hide-descendants" : "auto"
                }
            >
                {highMemWarning ? (
                    // TODO: Move this vault state warning off InlineNotice.
                    <InlineNotice
                        className="mb-4"
                        tone="warning"
                        message={t`This vault uses Argon2 memory ${selectedMemLimit} MiB. Unlock may use a lot of RAM. After unlock, rekey from Settings with 128 MiB if needed.`}
                    />
                ) : null}
                {webauthnVault ? (
                    // TODO: Move this vault state warning off InlineNotice.
                    <InlineNotice
                        className="mb-4"
                        tone="warning"
                        message={t`This vault uses security-key protection that Android cannot use for password unlock. Use the vault recovery code here, link from a device where it opens, or open it on desktop.`}
                    />
                ) : null}

                {useRecovery ? (
                    <View className="mb-[17px]">
                        <Label className="mb-[7px] text-xs font-normal text-muted-foreground">
                            {t`Recovery code`}
                        </Label>
                        <Input
                            ref={recoveryRef}
                            value={recoveryCode}
                            onChangeText={(value) => {
                                setRecoveryCode(value);
                                clearFieldError("recovery");
                            }}
                            invalid={!!fieldErrors.recovery}
                            revealButtonHeight={54}
                            secureTextEntry
                            autoCapitalize="none"
                            autoCorrect={false}
                            placeholder={t`Recovery code`}
                            accessibilityLabel={t`Recovery code`}
                            className="h-[54px] min-h-[54px] rounded-md border-border bg-transparent px-3.5 font-mono text-sm"
                        />
                        <VaultEntryFieldError message={fieldErrors.recovery} />
                    </View>
                ) : (
                    <>
                        <View className="mb-[17px]">
                            <Label className="mb-[7px] text-xs font-normal text-muted-foreground">
                                {t`Master password`}
                            </Label>
                            <Input
                                ref={passphraseRef}
                                value={passphrase}
                                onChangeText={(value) => {
                                    setPassphrase(value);
                                    clearFieldError("passphrase");
                                }}
                                invalid={!!fieldErrors.passphrase}
                                revealButtonHeight={54}
                                secureTextEntry
                                autoCapitalize="none"
                                autoCorrect={false}
                                textContentType="password"
                                placeholder={t`Enter master password`}
                                onSubmitEditing={() => void handleUnlock()}
                                accessibilityLabel={t`Master password`}
                                testID="unlock-master-password"
                                className="h-[54px] min-h-[54px] rounded-md border-border bg-transparent px-3.5"
                            />
                            <VaultEntryFieldError
                                message={fieldErrors.passphrase}
                            />
                        </View>
                        {selectedRequiresPassphrase ? (
                            <View className="mb-[17px]">
                                <Label className="mb-[7px] text-xs font-normal text-muted-foreground">
                                    {t`Generated protection phrase`}
                                </Label>
                                <Input
                                    ref={additionalKeyProtectionRef}
                                    value={additionalKeyProtection}
                                    onChangeText={(value) => {
                                        setAdditionalKeyProtection(value);
                                        clearFieldError(
                                            "additionalKeyProtection",
                                        );
                                    }}
                                    invalid={
                                        !!fieldErrors.additionalKeyProtection
                                    }
                                    revealButtonHeight={54}
                                    secureTextEntry
                                    autoCapitalize="none"
                                    autoCorrect={false}
                                    placeholder={
                                        restoredVaultId != null
                                            ? t`Enter the phrase saved with this vault`
                                            : t`Enter the saved protection phrase`
                                    }
                                    accessibilityLabel={t`Generated protection phrase`}
                                    className="h-[54px] min-h-[54px] rounded-md border-border bg-transparent px-3.5"
                                />
                                <VaultEntryFieldError
                                    message={
                                        fieldErrors.additionalKeyProtection
                                    }
                                />
                            </View>
                        ) : null}
                    </>
                )}

                <VaultEntryAction
                    className="mt-1"
                    leading={LockKeyhole}
                    loading={loading}
                    onPress={() => void handleUnlock()}
                    testID="unlock-vault"
                >
                    {useRecovery ? t`Continue with recovery` : t`Unlock vault`}
                </VaultEntryAction>

                {!useRecovery && biometricOk && secureDekEnrolled ? (
                    <VaultEntryAction
                        variant="secondary"
                        className="mt-2.5 border border-border"
                        leading={Fingerprint}
                        showArrow={false}
                        loading={loading}
                        accessibilityLabel={t`Unlock with biometrics`}
                        onPress={() => void handleBiometric()}
                    >
                        {t`Use biometrics`}
                    </VaultEntryAction>
                ) : null}

                {!webauthnVault || !useRecovery ? (
                    <VaultEntryTextButton
                        className="mt-1.5"
                        disabled={loading}
                        accessibilityLabel={
                            useRecovery
                                ? t`Use password instead`
                                : t`Use recovery code`
                        }
                        onPress={() => {
                            const next = !useRecovery;
                            setUseRecovery(next);
                            setRecoveryCode("");
                            setFieldErrors((current) => ({
                                ...current,
                                passphrase: "",
                                additionalKeyProtection: "",
                                recovery: "",
                            }));
                        }}
                    >
                        {useRecovery
                            ? t`Use password instead`
                            : t`Use recovery code`}
                    </VaultEntryTextButton>
                ) : null}

                {!useRecovery && biometricOk && !secureDekEnrolled ? (
                    <Text className="mt-1 text-center text-xs text-muted-foreground">
                        {t`Biometrics available. Enable in Settings after unlock.`}
                    </Text>
                ) : null}
                <VaultEntryAssurance>
                    {t`Only you hold the keys`}
                </VaultEntryAssurance>
            </View>

            <Dialog
                open={vaultPickerOpen}
                onOpenChange={setVaultPickerOpen}
                placement="bottom"
                scroll
            >
                <DialogHeader>
                    <DialogTitle>{t`Choose a vault`}</DialogTitle>
                    <DialogDescription>
                        {t`Select a vault stored on this device.`}
                    </DialogDescription>
                </DialogHeader>
                <View className="gap-2">
                    {vaults.map((item) => {
                        const itemName = item.Name || t`Unreadable name`;
                        return (
                            <Pressable
                                key={String(item.DBIndex ?? item.Name)}
                                accessibilityRole="button"
                                accessibilityState={{
                                    selected: selectedId === item.DBIndex,
                                }}
                                accessibilityLabel={
                                    item.Blob
                                        ? t`Select vault ${itemName}`
                                        : t`Select vault ${itemName}, damaged`
                                }
                                disabled={loading}
                                onPress={() => {
                                    if (loading) return;
                                    unlockAttemptRef.current += 1;
                                    const nextSelectedId = item.DBIndex ?? null;
                                    if (nextSelectedId !== selectedId) {
                                        setAutoUnlock(true);
                                    }
                                    selectVault(nextSelectedId);
                                    setVaultPickerOpen(false);
                                }}
                                className={cn(
                                    "min-h-[64px] rounded-md border border-l-[3px] px-4 py-3",
                                    selectedId === item.DBIndex
                                        ? "border-border border-l-primary bg-transparent"
                                        : "border-border bg-transparent",
                                )}
                            >
                                {item.Name ? (
                                    <Text className="font-medium text-foreground">
                                        {item.Name}
                                    </Text>
                                ) : (
                                    unreadableName
                                )}
                                <Text
                                    className={cn(
                                        "text-xs text-muted-foreground",
                                        !item.Blob && "text-destructive",
                                    )}
                                    numberOfLines={1}
                                >
                                    {item.Blob
                                        ? item.Description ||
                                          t`Encrypted on this device`
                                        : t`Damaged, can't be unlocked`}
                                </Text>
                            </Pressable>
                        );
                    })}
                </View>
                <DialogFooter>
                    <Button
                        className="h-[54px] min-h-[54px]"
                        variant="outline"
                        disabled={!selected?.Blob}
                        onPress={() => {
                            setVaultPickerOpen(false);
                            openManager();
                        }}
                    >
                        {t`Edit selected vault`}
                    </Button>
                </DialogFooter>
            </Dialog>

            <Dialog
                open={manageOpen}
                onOpenChange={setManageOpen}
                placement="bottom"
                scroll
            >
                <DialogHeader>
                    <DialogTitle>{t`Vault details`}</DialogTitle>
                    <DialogDescription>
                        {t`Rename this local vault or remove it from this device.`}
                    </DialogDescription>
                </DialogHeader>
                <View className="gap-3">
                    <View>
                        <Label>
                            {t({
                                message: "Name",
                                comment: "Vault name field label",
                            })}
                        </Label>
                        <Input
                            ref={managedNameRef}
                            value={managedName}
                            onChangeText={(value) => {
                                setManagedName(value);
                                clearFieldError("managedName");
                            }}
                            invalid={!!fieldErrors.managedName}
                            accessibilityLabel={t`Edit vault name`}
                            className="h-[54px] min-h-[54px] rounded-md border-border bg-transparent px-3.5"
                        />
                        <VaultEntryFieldError
                            message={fieldErrors.managedName}
                        />
                    </View>
                    <View>
                        <Label>
                            {t({
                                message: "Description",
                                comment: "Vault description field label",
                            })}
                        </Label>
                        <Input
                            value={managedDescription}
                            onChangeText={setManagedDescription}
                            accessibilityLabel={t`Edit vault description`}
                            className="h-[54px] min-h-[54px] rounded-md border-border bg-transparent px-3.5"
                        />
                    </View>
                </View>
                <DialogFooter>
                    <VaultEntryAction
                        showArrow={false}
                        onPress={() => void saveMetadata()}
                    >
                        {t({
                            message: "Save",
                            comment: "Button: save vault details",
                        })}
                    </VaultEntryAction>
                    <Button
                        className="h-[54px] min-h-[54px]"
                        variant="destructive"
                        onPress={confirmDelete}
                    >
                        {t`Delete vault`}
                    </Button>
                </DialogFooter>
                {/* Nested so iOS presents it above Vault details instead of queueing it. */}
                {deleteDialog}
            </Dialog>

            <Dialog
                open={pendingRecovery != null || pendingUnlockAfterAck != null}
                onOpenChange={(open) => {
                    if (
                        !open &&
                        ((revealRecovery != null && !recoveryAck) ||
                            (revealProtectionPhrase != null &&
                                !protectionPhraseAck))
                    ) {
                        return;
                    }
                    if (!open) {
                        setPendingRecovery(null);
                        setPendingUnlockAfterAck(null);
                        setRevealRecovery(null);
                        setRevealProtectionPhrase(null);
                    }
                }}
                scroll
                placement="bottom"
                fullHeight
                dismissible={
                    (revealRecovery == null || recoveryAck) &&
                    (revealProtectionPhrase == null || protectionPhraseAck)
                }
            >
                <DialogHeader>
                    <DialogTitle>
                        {revealRecovery
                            ? t`Save your recovery material`
                            : t`Set new master password`}
                    </DialogTitle>
                    <DialogDescription>
                        {revealRecovery
                            ? t`Your vault was upgraded. These secrets are shown once; store them somewhere safe before continuing.`
                            : t`Set a new master password and choose any additional key protection for this device.`}
                    </DialogDescription>
                </DialogHeader>

                {revealRecovery || revealProtectionPhrase ? (
                    <View className="gap-3">
                        {revealRecovery ? (
                            <SecretReveal
                                label={t`Recovery code`}
                                value={revealRecovery}
                                helper={t`Shown once. Write it down before continuing.`}
                                requireAck
                                defaultRevealed
                                ackLabel={t`I have written down the recovery code`}
                                acknowledged={recoveryAck}
                                onAcknowledgedChange={setRecoveryAck}
                            />
                        ) : null}
                        {revealProtectionPhrase ? (
                            <SecretReveal
                                label={t`New generated protection phrase`}
                                value={revealProtectionPhrase}
                                helper={t`Shown once. Write it down before continuing.`}
                                requireAck
                                defaultRevealed
                                ackLabel={t`I have written down the protection phrase`}
                                acknowledged={protectionPhraseAck}
                                onAcknowledgedChange={setProtectionPhraseAck}
                            />
                        ) : null}
                        <DialogFooter>
                            <VaultEntryAction
                                disabled={
                                    (revealRecovery != null && !recoveryAck) ||
                                    (revealProtectionPhrase != null &&
                                        !protectionPhraseAck)
                                }
                                onPress={continueAfterPassphraseAck}
                            >
                                {t`Continue`}
                            </VaultEntryAction>
                        </DialogFooter>
                    </View>
                ) : (
                    <View className="gap-3">
                        <View>
                            <Label>{t`New master password`}</Label>
                            <Input
                                ref={newPasswordRef}
                                value={newPassword}
                                onChangeText={(value) => {
                                    setNewPassword(value);
                                    clearFieldError("newPassword");
                                    clearFieldError("confirmPassword");
                                }}
                                invalid={!!fieldErrors.newPassword}
                                revealButtonHeight={54}
                                secureTextEntry
                                autoCapitalize="none"
                                autoCorrect={false}
                                textContentType="newPassword"
                                accessibilityLabel={t`New master password`}
                                className="h-[54px] min-h-[54px]"
                            />
                            <VaultEntryFieldError
                                message={fieldErrors.newPassword}
                            />
                            {newPassword.length > 0 ? (
                                <PasswordStrengthMeter password={newPassword} />
                            ) : null}
                        </View>
                        <View>
                            <Label>{t`Confirm password`}</Label>
                            <Input
                                ref={confirmPasswordRef}
                                value={confirmPassword}
                                onChangeText={(value) => {
                                    setConfirmPassword(value);
                                    clearFieldError("confirmPassword");
                                }}
                                invalid={!!fieldErrors.confirmPassword}
                                revealButtonHeight={54}
                                secureTextEntry
                                autoCapitalize="none"
                                autoCorrect={false}
                                accessibilityLabel={t`Confirm new master password`}
                                className="h-[54px] min-h-[54px]"
                            />
                            <VaultEntryFieldError
                                message={fieldErrors.confirmPassword}
                            />
                        </View>
                        <AdditionalKeyProtectionOptions
                            value={factorChoice}
                            onChange={setFactorChoice}
                        />
                        <DialogFooter>
                            <VaultEntryAction
                                loading={loading}
                                onPress={() => void handleRecoveryRekey()}
                            >
                                {t`Save & unlock`}
                            </VaultEntryAction>
                            <Button
                                className="h-[54px] min-h-[54px]"
                                variant="ghost"
                                disabled={loading}
                                onPress={() => setPendingRecovery(null)}
                            >
                                {t`Cancel`}
                            </Button>
                        </DialogFooter>
                    </View>
                )}
            </Dialog>
        </View>
    );
}
