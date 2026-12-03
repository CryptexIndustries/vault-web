import { useEffect, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import * as DocumentPicker from "expo-document-picker";
import type { MessageDescriptor } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import {
    Check,
    ChevronRight,
    FileArchive,
    FileCode,
    FileJson,
    FileKey,
    FileSpreadsheet,
    type LucideIcon,
} from "lucide-react-native";

import {
    applyImportToVault,
    ImportFileError,
    ImportSourceLabels,
    ImportSources,
    type ImportResult,
    type ImportSource,
} from "@cryptex-industries/vault-core/vault-utils/import-export";
import { persistVaultMutation } from "@/utils/vault-mutations";
import {
    importErrorText,
    importNoticeDetail,
    importNoticeHeading,
} from "@/components/vault-import/import-messages";
import { parseMobileImportFile } from "@/utils/mobile-import-file";
import { readPickedImportFile } from "@/utils/mobile-import-picker";
import { ensureSecretTempFilesReady } from "@/utils/secret-temp-files";
import { StatusPanel } from "@/components/account/status-panel";
import { StepHeader } from "@/components/account/step-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Text } from "@/components/ui/text";
import {
    UnlockedButton,
    UnlockedInput,
    UnlockedText,
} from "@/components/unlocked/unlocked-ui";
import { cn } from "@/lib/utils";
import { colors } from "@/theme";

const sources: Record<
    ImportSource,
    { icon: LucideIcon; format: MessageDescriptor }
> = {
    "cryptex-json": {
        icon: FileJson,
        format: msg`Unencrypted export from Cryptex Vault (.json)`,
    },
    "bitwarden-json": {
        icon: FileJson,
        format: msg`Unencrypted JSON export (.json)`,
    },
    "onepassword-csv": {
        icon: FileSpreadsheet,
        format: msg`CSV export (.csv)`,
    },
    "onepassword-1pux": {
        icon: FileArchive,
        format: msg`Unencrypted 1PUX export (.1pux)`,
    },
    "keepass-xml": {
        icon: FileCode,
        format: msg`KeePass 2.x XML export (.xml)`,
    },
    "keepass-csv": {
        icon: FileSpreadsheet,
        format: msg`KeePass 1.x or KeePassXC CSV export (.csv)`,
    },
    "lastpass-csv": { icon: FileSpreadsheet, format: msg`CSV export (.csv)` },
    "chrome-csv": {
        icon: FileSpreadsheet,
        format: msg`Passwords exported from Chrome (.csv)`,
    },
    "firefox-csv": {
        icon: FileSpreadsheet,
        format: msg`Logins exported from Firefox (.csv)`,
    },
    "bitdefender-securepass": {
        icon: FileKey,
        format: msg`JSON or CSV export, with or without a password`,
    },
};

/** A file being reviewed; not ready while it waits for its password or a confirmation. */
export type ImportReview = { result: ImportResult | null; ready: boolean };
export type ImportSummary = {
    credentials: number;
    directories: number;
    skipped: number;
};

type Props = {
    onError: (message: string) => void;
    onReviewChange?: (review: ImportReview | null) => void;
    onImported?: (summary: ImportSummary) => void;
    onBusyChange: (busy: boolean) => void;
    disabled?: boolean;
};

/** React Native FileReader accepts its native Blob, but not Expo's File object. */
function bytesToTextFile(bytes: Uint8Array, type: string): File {
    const text = new TextDecoder().decode(bytes);
    return new Blob([text], { type }) as unknown as File;
}

/** 1PUX is binary; its shared parser only requires arrayBuffer(). */
function bytesToBinaryFile(bytes: Uint8Array): File {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    return {
        size: copy.byteLength,
        arrayBuffer: async () => copy.buffer,
    } as unknown as File;
}

/**
 * Unlocked, it saves into the open vault. With `onReviewChange` it only
 * reports the reviewed file, for a vault being created.
 */
export function ImportWizard({
    onError,
    onReviewChange,
    onImported,
    onBusyChange,
    disabled = false,
}: Props) {
    const { t } = useLingui();
    const staging = !!onReviewChange;
    const Copy = staging ? Text : UnlockedText;
    const WizardButton = staging ? Button : UnlockedButton;
    const WizardInput = staging ? Input : UnlockedInput;

    const [source, setSource] = useState<ImportSource | null>(null);
    const [fileName, setFileName] = useState("");
    const [lockedFile, setLockedFile] = useState<File | null>(null);
    const [password, setPassword] = useState("");
    const [passwordError, setPasswordError] = useState("");
    const [result, setResult] = useState<ImportResult | null>(null);
    const [acknowledged, setAcknowledged] = useState(false);
    const [busy, setBusy] = useState(false);

    const needsConfirmation = !!result?.notices.some(
        (notice) => notice.requiresConfirmation,
    );
    const ready = !needsConfirmation || acknowledged;
    const importable =
        !!result &&
        (result.credentials.length > 0 || result.directories.length > 0);

    useEffect(() => {
        onReviewChange?.(
            result || lockedFile ? { result, ready: !!result && ready } : null,
        );
    }, [result, lockedFile, ready, onReviewChange]);

    useEffect(() => {
        onBusyChange(busy);
        return () => onBusyChange(false);
    }, [busy, onBusyChange]);

    // Leaving drops a file that is still being read.
    const parseRequest = useRef(0);
    useEffect(
        () => () => {
            parseRequest.current += 1;
        },
        [],
    );

    const reset = () => {
        parseRequest.current += 1;
        setSource(null);
        setFileName("");
        setLockedFile(null);
        setPassword("");
        setPasswordError("");
        setResult(null);
        setAcknowledged(false);
    };

    const read = async (
        from: ImportSource,
        file: File,
        exportPassword?: string,
    ) => {
        const request = parseRequest.current;
        try {
            // Do not log file contents or secrets.
            const parsed = await parseMobileImportFile(
                from,
                file,
                exportPassword,
            );
            if (request !== parseRequest.current) return;
            setLockedFile(null);
            setPassword("");
            setResult(parsed);
            return parsed;
        } catch (error) {
            if (request !== parseRequest.current) return;
            const code = error instanceof ImportFileError && error.code;
            if (code === "IMPORT_PASSWORD_REQUIRED") setLockedFile(file);
            else if (code === "IMPORT_PASSWORD_INCORRECT")
                setPasswordError(importErrorText(error));
            else onError(importErrorText(error));
        }
    };

    const pick = async (from: ImportSource) => {
        const request = parseRequest.current;
        setBusy(true);
        try {
            await ensureSecretTempFilesReady();
            const picked = await DocumentPicker.getDocumentAsync({
                copyToCacheDirectory: true,
                type: "*/*",
            });
            if (picked.canceled || !picked.assets[0]) return;
            const file = await readPickedImportFile(picked.assets[0]);
            if (request !== parseRequest.current) return;
            setSource(from);
            setFileName(file.name);
            await read(
                from,
                from === "onepassword-1pux"
                    ? bytesToBinaryFile(file.bytes)
                    : bytesToTextFile(
                          file.bytes,
                          file.mimeType ?? "text/plain",
                      ),
            );
        } catch (error) {
            onError(importErrorText(error));
        } finally {
            setBusy(false);
        }
    };

    const apply = async (target: ImportResult) => {
        setBusy(true);
        try {
            const saved = await persistVaultMutation(
                "credentials.import",
                async (current) => {
                    const applied = await applyImportToVault(current, target);
                    return { vault: applied.vault, result: applied };
                },
            );
            if (saved.isErr()) {
                const code = saved.error;
                onError(t`Import failed: ${code}`);
                return;
            }
            onImported?.({
                credentials: saved.value.importedCredentials,
                directories: saved.value.importedDirectories,
                skipped: target.skippedItems,
            });
        } catch {
            onError(t`Import failed while applying changes.`);
        } finally {
            setBusy(false);
        }
    };

    // One press decrypts and imports. The review stays on screen when a notice
    // needs confirmation or nothing is importable. The keyboard's submit and
    // the button can both fire before `busy` renders.
    const unlocking = useRef(false);
    const unlockFile = async () => {
        if (
            disabled ||
            unlocking.current ||
            !lockedFile ||
            !source ||
            !password
        )
            return;
        unlocking.current = true;
        setBusy(true);
        setPasswordError("");
        const parsed = await read(source, lockedFile, password);
        setBusy(false);
        if (
            parsed &&
            !staging &&
            (parsed.credentials.length > 0 || parsed.directories.length > 0) &&
            !parsed.notices.some((notice) => notice.requiresConfirmation)
        )
            await apply(parsed);
        unlocking.current = false;
    };

    const reviewing = !!result || !!lockedFile;
    return (
        <View>
            {staging ? null : (
                <View className="mb-6">
                    <StepHeader
                        label={
                            reviewing
                                ? t({
                                      message: "Review",
                                      comment: "Import step",
                                  })
                                : t({
                                      message: "Choose source",
                                      comment:
                                          "Import step: where the data comes from",
                                  })
                        }
                        step={reviewing ? 2 : 1}
                        total={2}
                    />
                </View>
            )}

            {!reviewing ? (
                <View>
                    <Copy className="mb-2 text-sm leading-[21px] text-muted-foreground">
                        {t`Pick the app you're moving from, then choose its export file.`}
                    </Copy>
                    {ImportSources.map((from) => {
                        const { icon: SourceIcon, format } = sources[from];
                        const label = ImportSourceLabels[from];
                        return (
                            <Pressable
                                key={from}
                                testID={`import-source-${from}`}
                                accessibilityRole="button"
                                accessibilityLabel={`${label}, ${t(format)}`}
                                accessibilityState={{
                                    disabled: disabled || busy,
                                }}
                                disabled={disabled || busy}
                                onPress={() => void pick(from)}
                                className={cn(
                                    "min-h-[70px] flex-row items-center gap-[13px] border-b border-border",
                                    (disabled || busy) && "opacity-50",
                                )}
                            >
                                <SourceIcon
                                    size={22}
                                    color={colors.muted}
                                    strokeWidth={1.7}
                                />
                                <View className="min-w-0 flex-1 py-3">
                                    <Copy className="text-sm">{label}</Copy>
                                    <Copy className="mt-[5px] text-xs leading-[18px] text-muted-foreground">
                                        {t(format)}
                                    </Copy>
                                </View>
                                <ChevronRight size={17} color={colors.muted} />
                            </Pressable>
                        );
                    })}
                    <Copy className="mt-5 text-xs leading-[18px] text-muted-foreground">
                        {t`Export files contain readable passwords. Import on a trusted device, then delete the file.`}
                    </Copy>
                </View>
            ) : lockedFile ? (
                <View className="gap-4">
                    <View>
                        <Copy className="font-medium text-[22px] tracking-[-0.5px]">
                            {t`Enter the export password`}
                        </Copy>
                        <Copy className="mt-1.5 text-[13px] leading-5 text-muted-foreground">
                            {t`${fileName} is protected. Enter the password you set when exporting it.`}
                        </Copy>
                    </View>
                    <View>
                        <WizardInput
                            testID="import-password"
                            value={password}
                            onChangeText={(value) => {
                                setPassword(value);
                                setPasswordError("");
                            }}
                            placeholder={t`Export password`}
                            accessibilityLabel={t`Export password`}
                            invalid={!!passwordError}
                            secureTextEntry
                            autoCapitalize="none"
                            autoCorrect={false}
                            autoFocus
                            editable={!busy && !disabled}
                            onSubmitEditing={() => void unlockFile()}
                        />
                        {passwordError ? (
                            <Copy
                                accessibilityRole="alert"
                                className="mt-1.5 text-xs leading-4 text-primary"
                            >
                                {passwordError}
                            </Copy>
                        ) : null}
                    </View>
                    <View className="gap-[9px]">
                        <WizardButton
                            loading={busy}
                            disabled={disabled || !password}
                            onPress={() => void unlockFile()}
                        >
                            {staging ? t`Continue` : t`Import`}
                        </WizardButton>
                        <WizardButton
                            variant="outline"
                            disabled={disabled || busy}
                            onPress={reset}
                        >
                            {t`Choose another file`}
                        </WizardButton>
                    </View>
                </View>
            ) : result ? (
                <View className="gap-6">
                    <View>
                        <Copy className="font-medium text-[22px] tracking-[-0.5px]">
                            {t`Ready to import`}
                        </Copy>
                        <Copy className="mt-1.5 text-[13px] leading-5 text-muted-foreground">
                            {fileName}
                        </Copy>
                    </View>
                    <View className="rounded-[10px] border border-border bg-[#111520] px-4">
                        {[
                            [t`New logins`, result.credentials.length],
                            [t`New directories`, result.directories.length],
                            [t`Items not added`, result.skippedItems],
                        ]
                            .filter(([, count], index) => index === 0 || count)
                            .map(([label, count], index) => (
                                <View
                                    key={label}
                                    className={cn(
                                        "min-h-[52px] flex-row items-center gap-3",
                                        index > 0 && "border-t border-border",
                                    )}
                                >
                                    <Copy className="flex-1 text-[13px] text-muted-foreground">
                                        {label}
                                    </Copy>
                                    <Copy className="text-[13px]">
                                        {String(count)}
                                    </Copy>
                                </View>
                            ))}
                    </View>

                    {result.notices.length > 0 ? (
                        <View>
                            <Copy className="mb-2 text-[11px] uppercase tracking-[1px] text-muted-foreground">
                                {t`Before you import`}
                            </Copy>
                            {result.notices.map((notice) => {
                                const detail = importNoticeDetail(notice);
                                const names = notice.itemNames
                                    .slice(0, 5)
                                    .join(", ");
                                const more = notice.itemNames.length - 5;
                                return (
                                    <View
                                        key={notice.code}
                                        className="gap-1 border-b border-border py-3"
                                    >
                                        <Copy className="text-sm">
                                            {importNoticeHeading(notice)}
                                        </Copy>
                                        {detail ? (
                                            <Copy className="text-xs leading-[18px] text-muted-foreground">
                                                {detail}
                                            </Copy>
                                        ) : null}
                                        {notice.itemNames.length > 0 ? (
                                            <Copy className="text-xs leading-[18px] text-muted-foreground">
                                                {more > 0
                                                    ? t`Affected: ${names} and ${more} more`
                                                    : t`Affected: ${names}`}
                                            </Copy>
                                        ) : null}
                                    </View>
                                );
                            })}
                            {needsConfirmation ? (
                                <View className="min-h-[56px] flex-row items-center gap-3 pt-3">
                                    <Copy className="flex-1 text-sm">
                                        {t`I understand that the items and information listed above will be skipped or saved differently.`}
                                    </Copy>
                                    <Switch
                                        testID="import-acknowledge"
                                        value={acknowledged}
                                        onValueChange={setAcknowledged}
                                        disabled={disabled || busy}
                                        accessibilityLabel={t`I understand that the items and information listed above will be skipped or saved differently.`}
                                    />
                                </View>
                            ) : null}
                        </View>
                    ) : null}

                    <View className="gap-[9px]">
                        {staging ? null : (
                            <WizardButton
                                disabled={
                                    disabled || busy || !importable || !ready
                                }
                                onPress={() => void apply(result)}
                            >
                                {plural(result.credentials.length, {
                                    one: "Import # login",
                                    other: "Import # logins",
                                })}
                            </WizardButton>
                        )}
                        <WizardButton
                            variant="outline"
                            disabled={disabled || busy}
                            onPress={reset}
                        >
                            {t`Choose another file`}
                        </WizardButton>
                        <Copy className="text-center text-[11px] leading-[17px] text-muted-foreground">
                            {staging
                                ? t`These items are added when the vault is created.`
                                : t`Existing items stay. An import can't be undone automatically.`}
                        </Copy>
                    </View>
                </View>
            ) : null}
        </View>
    );
}

/** A saved import, in the same panel the payment flow uses for its outcome. */
export function ImportResultPanel({
    imported,
    onDone,
}: {
    imported: ImportSummary;
    onDone: () => void;
}) {
    const { t } = useLingui();
    const lines = [
        { label: t`Logins added`, count: imported.credentials },
        { label: t`Directories added`, count: imported.directories },
        { label: t`Items not added`, count: imported.skipped },
    ]
        .filter(({ count }, index) => index === 0 || count)
        .map(({ label, count }) => ({ label, value: String(count) }));
    return (
        <StatusPanel
            content={{
                tone: "success",
                icon: Check,
                title: plural(imported.credentials, {
                    one: "Imported # login",
                    other: "Imported # logins",
                }),
                body: t`Delete the export file now. Anyone who has it can read these passwords.`,
                lines,
                primary: t`Done`,
            }}
            onPrimary={onDone}
        />
    );
}
