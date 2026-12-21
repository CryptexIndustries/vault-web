import { useEffect, useRef, useState } from "react";
import {
    Keyboard,
    Pressable,
    View,
    type ViewInstance,
    type TextInputInstance,
} from "react-native";
import { router } from "expo-router";
import { Portal } from "@rn-primitives/portal";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useSetAtom } from "jotai";
import { Check, ChevronDown, ChevronRight, Link2 } from "lucide-react-native";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";

import { hasSavedVaults, VaultMetadata } from "@/app_lib/vault-utils/storage";
import {
    EncryptionAlgorithm,
    KeyDerivationFunction,
} from "@cryptex-industries/vault-core/proto";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Text } from "@/components/ui/text";
import {
    Dialog,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { InlineNotice } from "@/components/inline-notice";
import { PasswordGeneratorDialog } from "@/components/vault/password-generator";
import { PasswordStrengthMeter } from "@/components/vault/password-strength-meter";
import {
    VaultEntryAction,
    VaultEntryAssurance,
    VaultEntryFieldError,
    VaultEntrySteps,
} from "@/components/vault-entry-ui";
import { SecretReveal } from "@/components/vault-security/secret-reveal";
import {
    choiceToSource,
    type AdditionalKeyProtectionChoice,
} from "@/components/vault-security/additional-key-protection-options";
import { unlockedVaultAtom, unlockedVaultMetadataAtom } from "@/utils/atoms";
import { setVaultDEKInSessionForMetadata } from "@/utils/vault-session";
import { vaultLog } from "@/utils/logging";
import { cn } from "@/lib/utils";
import { colors } from "@/theme";
import {
    ImportWizard,
    type ImportReview,
} from "@/components/vault-import/import-wizard";
import { useScrollToNode } from "@/components/keyboard-scroll";
import { useBreakpoint } from "@/hooks/use-breakpoint";
import { useSnackbar } from "@/components/snackbar";

/** Mobile-friendly Argon2 defaults (lower mem than desktop 256). */
const MOBILE_MEM_LIMIT = 128;
const MOBILE_OPS_LIMIT = 3;

const CREATE_PROTECTION_OPTIONS: {
    id: AdditionalKeyProtectionChoice;
    label: MessageDescriptor;
}[] = [
    { id: "none", label: msg`No additional key protection` },
    { id: "protectionPhrase128", label: msg`Generated phrase (128-bit)` },
    { id: "protectionPhrase256", label: msg`Generated phrase (256-bit)` },
];

export function CreateTab({ footerHost }: { footerHost: string }) {
    const { t } = useLingui();
    const setUnlockedVault = useSetAtom(unlockedVaultAtom);
    const setUnlockedVaultMetadata = useSetAtom(unlockedVaultMetadataAtom);
    const { show: showSnackbar } = useSnackbar("create-vault");
    const { isTablet, width, height } = useBreakpoint();
    const horizontal = width > height;
    const insets = useSafeAreaInsets();

    const [name, setName] = useState("");
    const [description, setDescription] = useState("");
    const [password, setPassword] = useState("");
    const [confirm, setConfirm] = useState("");
    const [generatorOpen, setGeneratorOpen] = useState(false);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState("");
    const [fieldErrors, setFieldErrors] = useState({
        name: "",
        password: "",
        confirm: "",
    });
    const [formStage, setFormStage] = useState<0 | 1 | 2>(0);
    const [recoveryCode, setRecoveryCode] = useState<string | null>(null);
    const [additionalKeyProtectionChoice, setAdditionalKeyProtectionChoice] =
        useState<AdditionalKeyProtectionChoice>("none");
    const [protectionPickerOpen, setProtectionPickerOpen] = useState(false);
    const [protectionPhrase, setProtectionPhrase] = useState<string | null>(
        null,
    );
    const [recoveryAck, setRecoveryAck] = useState(false);
    const [additionalKeyProtectionAck, setAdditionalKeyProtectionAck] =
        useState(false);
    const [importReview, setImportReview] = useState<ImportReview | null>(null);
    const [importBusy, setImportBusy] = useState(false);
    const pendingUnlock = useRef<Awaited<
        ReturnType<typeof VaultMetadata.createNewVault>
    > | null>(null);
    const finishInFlight = useRef(false);
    const nameRef = useRef<TextInputInstance>(null);
    const passwordRef = useRef<TextInputInstance>(null);
    const confirmRef = useRef<TextInputInstance>(null);
    const errorRef = useRef<ViewInstance>(null);
    const sheetErrorRef = useRef<ViewInstance>(null);
    const scrollToNode = useScrollToNode();

    useEffect(() => {
        if (!error) return;
        requestAnimationFrame(() =>
            scrollToNode(
                recoveryCode ? sheetErrorRef.current : errorRef.current,
                48,
            ),
        );
    }, [error, recoveryCode, scrollToNode]);

    const validateProtection = () => {
        const next = {
            name: name.trim() ? "" : t`Enter a name for this vault.`,
            password: password ? "" : t`Enter a master password.`,
            confirm: !confirm
                ? t`Confirm your master password.`
                : password === confirm
                  ? ""
                  : t`Enter the same password again.`,
        };
        setFieldErrors(next);
        const first = next.name
            ? nameRef
            : next.password
              ? passwordRef
              : next.confirm
                ? confirmRef
                : null;
        if (first) requestAnimationFrame(() => first.current?.focus());
        return first == null;
    };

    const clearFieldError = (field: keyof typeof fieldErrors) => {
        setFieldErrors((current) =>
            current[field] ? { ...current, [field]: "" } : current,
        );
    };

    const handleCreate = async () => {
        setError("");
        if (!validateProtection()) return;

        setLoading(true);
        await new Promise((r) => setTimeout(r, 50));

        try {
            const created = await VaultMetadata.createNewVault(
                { Name: name.trim(), Description: description.trim() },
                {
                    Secret: password,
                    Encryption: EncryptionAlgorithm.XChaCha20Poly1305,
                    EncryptionKeyDerivationFunction:
                        KeyDerivationFunction.Argon2ID,
                    EncryptionConfig: {
                        iterations: 600000,
                        memLimit: MOBILE_MEM_LIMIT,
                        opsLimit: MOBILE_OPS_LIMIT,
                    },
                },
                false,
                0,
                {
                    additionalKeyProtection: choiceToSource(
                        additionalKeyProtectionChoice,
                    ),
                },
                importReview?.result ?? undefined,
            );

            if (created.revealSecrets.recoveryCode) {
                pendingUnlock.current = created;
                setRecoveryCode(created.revealSecrets.recoveryCode);
                setProtectionPhrase(
                    created.revealSecrets.protectionPhrase ?? null,
                );
                setRecoveryAck(false);
                setAdditionalKeyProtectionAck(false);
            }

            if (!created.revealSecrets.recoveryCode) {
                throw new Error(
                    "Vault creation did not produce a recovery code.",
                );
            }
        } catch (cause) {
            vaultLog.error("Failed to create vault", {
                cause:
                    cause instanceof Error
                        ? {
                              name: cause.name,
                              message: cause.message,
                              stack: __DEV__ ? cause.stack : undefined,
                          }
                        : String(cause),
            });
            setError(t`Failed to create vault.`);
        } finally {
            setLoading(false);
        }
    };

    const continueToPersonalize = () => {
        setError("");
        if (!validateProtection()) return;
        setFormStage(1);
    };

    const finishCreate = async () => {
        const created = pendingUnlock.current;
        if (!created || finishInFlight.current) return;
        finishInFlight.current = true;
        setLoading(true);
        setError("");
        try {
            await created.metadata.save(created.vault, created.dek);
            await created.metadata.persistAdditionalKeyProtectionEnrollment(
                created.enrolledProtection,
            );
            setVaultDEKInSessionForMetadata(created.metadata, created.dek);
            setUnlockedVaultMetadata(created.metadata);
            setUnlockedVault(created.vault);
            pendingUnlock.current = null;
            setRecoveryCode(null);
            setProtectionPhrase(null);
            setRecoveryAck(false);
            setAdditionalKeyProtectionAck(false);
            router.replace("/(app)/(tabs)/vault");
        } catch {
            setError(
                t`Could not save the vault. Your recovery details are still available; try again.`,
            );
        } finally {
            finishInFlight.current = false;
            setLoading(false);
        }
    };

    const selectedProtectionLabel = CREATE_PROTECTION_OPTIONS.find(
        (option) => option.id === additionalKeyProtectionChoice,
    )?.label;
    const stepLabels = [
        t({ message: "Protect", comment: "Create vault step" }),
        t({ message: "Personalize", comment: "Create vault step" }),
        t({ message: "Import", comment: "Create vault step" }),
        t({ message: "Save recovery", comment: "Create vault step" }),
    ];

    // On a phone in landscape the footer and the keyboard would leave no room
    // for the form, so the buttons stay inline there.
    const pinActions = formStage === 2 && (isTablet || !horizontal);
    // The password prompt for an encrypted file has its own buttons.
    const askingPassword = !!importReview && !importReview.result;
    const actions = (
        <>
            <VaultEntryAction
                testID="create-vault"
                className={pinActions ? undefined : "mt-5"}
                loading={loading || importBusy}
                disabled={importReview?.ready === false}
                onPress={() =>
                    formStage === 0
                        ? continueToPersonalize()
                        : formStage === 1
                          ? setFormStage(2)
                          : void handleCreate()
                }
            >
                {formStage === 2 ? t`Create vault` : t`Continue`}
            </VaultEntryAction>
            {formStage > 0 ? (
                <Button
                    variant="ghost"
                    disabled={loading || importBusy}
                    onPress={() => {
                        setError("");
                        setImportReview(null);
                        setFormStage(formStage === 2 ? 1 : 0);
                    }}
                >
                    {formStage === 2 ? t`Back` : t`Back to password`}
                </Button>
            ) : null}
        </>
    );

    return (
        <View>
            {formStage === 0 && !hasSavedVaults() ? (
                <Pressable
                    testID="create-use-invitation"
                    accessibilityRole="button"
                    onPress={() => router.navigate("/(locked)/link")}
                    className="-mt-4 mb-7 min-h-[64px] flex-row items-center gap-3 border-b border-border pb-4"
                >
                    <Icon as={Link2} size={22} className="text-primary" />
                    <View className="flex-1">
                        <Text className="text-sm text-foreground">
                            {t`Already use Cryptex Vault on another device?`}
                        </Text>
                        <Text className="mt-1 font-semibold text-sm text-primary">
                            {t`Use invitation`}
                        </Text>
                    </View>
                    <Icon
                        as={ChevronRight}
                        size={18}
                        className="text-muted-foreground"
                    />
                </Pressable>
            ) : null}
            <VaultEntrySteps labels={stepLabels} current={formStage} />
            {formStage === 0 ? (
                <>
                    <View className="mb-[17px]">
                        <Label className="mb-[7px] text-xs font-normal text-muted-foreground">
                            {t`Vault name`}
                        </Label>
                        <Input
                            ref={nameRef}
                            value={name}
                            onChangeText={(value) => {
                                setName(value);
                                clearFieldError("name");
                            }}
                            invalid={!!fieldErrors.name}
                            placeholder={t`e.g. Personal`}
                            autoCapitalize="words"
                            accessibilityLabel={t`Vault name`}
                            testID="vault-name"
                            className="h-[54px] min-h-[54px] rounded-md border-border bg-transparent px-3.5"
                        />
                        <VaultEntryFieldError message={fieldErrors.name} />
                    </View>
                    <View className="mb-[17px]">
                        <Label className="mb-[7px] text-xs font-normal text-muted-foreground">
                            {t`Master password`}
                        </Label>
                        <Input
                            ref={passwordRef}
                            value={password}
                            onChangeText={(value) => {
                                setPassword(value);
                                clearFieldError("password");
                                clearFieldError("confirm");
                            }}
                            onGenerate={() => {
                                Keyboard.dismiss();
                                setGeneratorOpen(true);
                            }}
                            invalid={!!fieldErrors.password}
                            revealButtonHeight={54}
                            secureTextEntry
                            autoCapitalize="none"
                            autoCorrect={false}
                            textContentType="newPassword"
                            placeholder={t`Choose a strong password`}
                            accessibilityLabel={t`Master password`}
                            testID="create-master-password"
                            className="h-[54px] min-h-[54px] rounded-md border-border bg-transparent px-3.5"
                        />
                        <VaultEntryFieldError message={fieldErrors.password} />
                        <PasswordStrengthMeter password={password} compact />
                    </View>
                    <View>
                        <Label className="mb-[7px] text-xs font-normal text-muted-foreground">
                            {t`Confirm password`}
                        </Label>
                        <Input
                            ref={confirmRef}
                            value={confirm}
                            onChangeText={(value) => {
                                setConfirm(value);
                                clearFieldError("confirm");
                            }}
                            invalid={!!fieldErrors.confirm}
                            revealButtonHeight={54}
                            secureTextEntry
                            autoCapitalize="none"
                            autoCorrect={false}
                            placeholder={t`Enter it again`}
                            accessibilityLabel={t`Confirm master password`}
                            testID="confirm-master-password"
                            className="h-[54px] min-h-[54px] rounded-md border-border bg-transparent px-3.5"
                        />
                        <VaultEntryFieldError message={fieldErrors.confirm} />
                    </View>
                    <Text className="mb-[25px] mt-3 text-xs leading-[18px] text-muted-foreground">
                        {t`Choose a password you can remember. If you forget it, you'll need your vault recovery code.`}
                    </Text>
                </>
            ) : formStage === 2 ? (
                <ImportWizard
                    onReviewChange={setImportReview}
                    onError={showSnackbar}
                    onBusyChange={setImportBusy}
                    disabled={loading}
                />
            ) : (
                <>
                    <Text className="mb-4 text-sm text-muted-foreground">
                        {t`Add optional protection and details before creating the vault.`}
                    </Text>
                    <View>
                        <Label className="mb-[7px] text-xs font-normal text-muted-foreground">
                            {t`Additional key protection`}
                        </Label>
                        <Pressable
                            disabled={loading}
                            accessibilityRole="button"
                            accessibilityLabel={t`Choose additional key protection`}
                            accessibilityState={{
                                expanded: protectionPickerOpen,
                                disabled: loading,
                            }}
                            onPress={() => setProtectionPickerOpen(true)}
                            className="h-[54px] min-h-[54px] flex-row items-center rounded-md border border-border bg-transparent px-3.5"
                        >
                            <Text className="flex-1 text-sm text-foreground">
                                {selectedProtectionLabel
                                    ? t(selectedProtectionLabel)
                                    : null}
                            </Text>
                            <Icon
                                as={ChevronDown}
                                size={18}
                                color={colors.muted}
                            />
                        </Pressable>
                        <Text className="mt-2 text-xs leading-[18px] text-muted-foreground">
                            {t`Your master password is always required. A generated phrase adds another secret to keep for restores on a new device.`}
                        </Text>
                    </View>
                    <View className="mt-4">
                        <Label className="mb-[7px] text-xs font-normal text-muted-foreground">
                            {t`Description (optional)`}
                        </Label>
                        <Input
                            value={description}
                            onChangeText={setDescription}
                            placeholder={t`e.g. Logins for home and family`}
                            accessibilityLabel={t`Vault description, optional`}
                            className="h-[54px] min-h-[54px] rounded-md border-border bg-transparent px-3.5"
                        />
                    </View>
                </>
            )}

            {error ? (
                <View ref={errorRef} collapsable={false}>
                    <InlineNotice autoScroll tone="error" message={error} />
                </View>
            ) : null}

            {askingPassword ? null : pinActions ? (
                <Portal name="create-vault-actions" hostName={footerHost}>
                    <View
                        className="border-t border-border bg-background px-5 pt-3"
                        // Tablets have a side rail, so no tab bar clears the home indicator.
                        style={{ paddingBottom: isTablet ? insets.bottom : 0 }}
                    >
                        {/* Same columns as the vault manager, so the buttons sit under the form. */}
                        <View
                            className={cn(
                                "w-full self-center",
                                horizontal && "flex-row justify-center",
                            )}
                            style={{ maxWidth: horizontal ? 760 : 460 }}
                        >
                            {horizontal ? (
                                <View className="mr-8 w-[280px]" />
                            ) : null}
                            <View
                                className={cn(
                                    "w-full",
                                    horizontal && "max-w-[430px] flex-1",
                                )}
                            >
                                {actions}
                            </View>
                        </View>
                    </View>
                </Portal>
            ) : (
                actions
            )}
            <VaultEntryAssurance
                className={formStage > 0 ? "mb-2 mt-10" : "mt-10"}
            >
                {t`Encrypted before it's saved`}
            </VaultEntryAssurance>

            <PasswordGeneratorDialog
                open={generatorOpen}
                onOpenChange={setGeneratorOpen}
                placement="bottom"
                onPasswordSelect={(generated) => {
                    setPassword(generated);
                    setConfirm(generated);
                    clearFieldError("password");
                    clearFieldError("confirm");
                }}
            />
            <Dialog
                open={protectionPickerOpen}
                onOpenChange={setProtectionPickerOpen}
                placement="bottom"
            >
                <DialogHeader>
                    <DialogTitle>{t`Additional key protection`}</DialogTitle>
                    <DialogDescription>
                        {t`Choose what is required with your master password.`}
                    </DialogDescription>
                </DialogHeader>
                <View className="gap-2">
                    {CREATE_PROTECTION_OPTIONS.map((option) => {
                        const selected =
                            option.id === additionalKeyProtectionChoice;
                        return (
                            <Pressable
                                key={option.id}
                                accessibilityRole="radio"
                                accessibilityState={{ selected }}
                                onPress={() => {
                                    setAdditionalKeyProtectionChoice(option.id);
                                    setProtectionPickerOpen(false);
                                }}
                                className={cn(
                                    "min-h-[58px] flex-row items-center rounded-md border border-border px-4 py-3",
                                    selected && "border-primary bg-primary/10",
                                )}
                            >
                                <Text className="flex-1 font-medium text-sm text-foreground">
                                    {t(option.label)}
                                </Text>
                                {selected ? (
                                    <Icon
                                        as={Check}
                                        size={18}
                                        color={colors.primary}
                                    />
                                ) : null}
                            </Pressable>
                        );
                    })}
                </View>
            </Dialog>

            <Dialog
                open={recoveryCode != null}
                onOpenChange={() => {}}
                scroll
                dismissible={false}
                placement="bottom"
                fullHeight
            >
                <DialogHeader>
                    <DialogTitle>{t`Keep your way back in`}</DialogTitle>
                    <DialogDescription>
                        {t`Store this offline. It can unlock the vault if you forget your master password.`}
                    </DialogDescription>
                </DialogHeader>
                <VaultEntrySteps labels={stepLabels} current={3} />
                {recoveryCode ? (
                    <SecretReveal
                        label={t`Recovery code`}
                        value={recoveryCode}
                        helper={t`Shown once. Write it down before continuing.`}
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
                        helper={t`Shown once. It is required with your master password on a new device.`}
                        requireAck
                        defaultRevealed
                        ackLabel={t`I have written down the protection phrase`}
                        acknowledged={additionalKeyProtectionAck}
                        onAcknowledgedChange={setAdditionalKeyProtectionAck}
                    />
                ) : null}
                {error ? (
                    <View ref={sheetErrorRef} collapsable={false}>
                        <InlineNotice autoScroll tone="error" message={error} />
                    </View>
                ) : null}
                <DialogFooter>
                    <VaultEntryAction
                        loading={loading}
                        disabled={
                            !recoveryAck ||
                            (!!protectionPhrase && !additionalKeyProtectionAck)
                        }
                        onPress={() => void finishCreate()}
                    >
                        {t`Save & open vault`}
                    </VaultEntryAction>
                </DialogFooter>
            </Dialog>
        </View>
    );
}
