import {
    UnlockedDialogTitle as DialogTitle,
    UnlockedScreen,
    UnlockedText,
    UnlockedButton as Button,
    UnlockedInput as Input,
    UnlockedLabel as Label,
} from "@/components/unlocked/unlocked-ui";
import { useUnlockedConfirmation } from "@/components/unlocked/confirmation-sheet";
import { useUnlockedSnackbar } from "@/components/unlocked/unlocked-snackbar";
import { useMemo, useState } from "react";
import { Pressable, View } from "react-native";
import { useAtomValue } from "jotai";
import { ChevronRight, Folder } from "lucide-react-native";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";

import {
    createDirectory,
    deleteDirectory,
    Directory,
    sortDirectories,
    updateDirectory,
    Vault,
} from "@cryptex-industries/vault-core/vault-utils/vault";
import { unlockedVaultAtom } from "@/utils/atoms";
import { persistVaultMutation } from "@/utils/vault-mutations";
import { Dialog, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { colors } from "@/theme";

type EditorMode = "create" | "rename" | null;

export function DirectoryManagerScreen() {
    const { t } = useLingui();
    const confirm = useUnlockedConfirmation();
    const showSnackbar = useUnlockedSnackbar();
    const vault = useAtomValue(unlockedVaultAtom);
    const directories = useMemo(
        () => sortDirectories(vault.Directories),
        [vault.Directories],
    );
    const [editorMode, setEditorMode] = useState<EditorMode>(null);
    const [editorDirectory, setEditorDirectory] = useState<Directory | null>(
        null,
    );
    const [name, setName] = useState("");
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);

    const countFor = (directoryId: string) =>
        vault.Credentials.filter(
            (item) => !item.Deleted && item.DirectoryID === directoryId,
        ).length;

    const openEditor = (
        mode: Exclude<EditorMode, null>,
        directory?: Directory,
    ) => {
        setEditorMode(mode);
        setEditorDirectory(directory ?? null);
        setName(directory?.Name ?? "");
        setError("");
    };

    const closeEditor = () => {
        if (busy) return;
        if (name === (editorDirectory?.Name ?? "")) {
            setEditorMode(null);
            return;
        }
        const mode = editorMode;
        setEditorMode(null);
        confirm({
            title: t`Discard directory changes?`,
            description: t`Your directory name has not been saved.`,
            confirmLabel: t`Discard changes`,
            cancelLabel: t`Keep editing`,
            onConfirm: () => {},
            onCancel: () => setEditorMode(mode),
        });
    };

    const saveDirectory = async () => {
        const normalized = name.trim();
        const duplicate = directories.some(
            (entry) =>
                entry.ID !== editorDirectory?.ID &&
                entry.Name.trim().toLocaleLowerCase() ===
                    normalized.toLocaleLowerCase(),
        );
        if (!normalized) {
            setError(t`Enter a directory name.`);
            return;
        }
        const reserved = normalized.toLocaleLowerCase();
        if (
            reserved === "no directory" ||
            reserved === t`No directory`.toLocaleLowerCase()
        ) {
            setError(t`“No directory” is reserved for unfiled credentials.`);
            return;
        }
        if (duplicate) {
            setError(t`A directory with this name already exists.`);
            return;
        }

        setBusy(true);
        const result = await persistVaultMutation(
            editorMode === "create" ? "directory.create" : "directory.rename",
            async (currentVault) => {
                const updated = Object.assign(new Vault(), currentVault, {
                    Directories: currentVault.Directories.map((entry) =>
                        Object.assign(new Directory(), entry),
                    ),
                });
                if (editorMode === "create") {
                    await createDirectory(updated.Directories, {
                        ID: null,
                        Name: normalized,
                    });
                } else if (editorDirectory) {
                    await updateDirectory(
                        updated.Directories,
                        editorDirectory.ID,
                        {
                            Name: normalized,
                        },
                    );
                }
                return { vault: updated, result: undefined };
            },
        );
        setBusy(false);
        if (result.isErr()) {
            setError(t`Directory update failed.`);
            return;
        }
        setEditorMode(null);
    };

    const removeDirectory = async (directory: Directory) => {
        const result = await persistVaultMutation(
            "directory.delete",
            (current) => deleteDirectory(current, directory),
        );
        if (result.isErr()) {
            showSnackbar(
                result.error === "DIRECTORY_CHANGED"
                    ? t`This directory changed. Review it before deleting.`
                    : t`Failed to remove directory.`,
            );
        }
    };

    const row = (
        id: string,
        title: string,
        subtitle: string,
        directory?: Directory,
    ) => (
        <View
            key={id || "root"}
            style={{
                minHeight: 70,
                flexDirection: "row",
                alignItems: "center",
                borderBottomWidth: 1,
                borderBottomColor: colors.border,
            }}
        >
            <Pressable
                accessibilityRole="button"
                accessibilityLabel={t`${title}, ${subtitle}`}
                onPress={() => directory && openEditor("rename", directory)}
                style={{
                    minHeight: 70,
                    flex: 1,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 13,
                }}
            >
                <Folder size={22} color={colors.muted} strokeWidth={1.7} />
                <View style={{ flex: 1 }}>
                    <UnlockedText style={{ fontSize: 14 }}>
                        {title}
                    </UnlockedText>
                    <UnlockedText
                        style={{
                            color: colors.muted,
                            fontSize: 12,
                            marginTop: 5,
                        }}
                    >
                        {subtitle}
                    </UnlockedText>
                </View>
                <ChevronRight size={17} color={colors.muted} />
            </Pressable>
        </View>
    );

    return (
        <UnlockedScreen scroll taskTitle={t`Directories`}>
            <View
                style={{
                    paddingBottom: 22,
                    marginBottom: 6,
                    borderBottomWidth: 1,
                    borderBottomColor: colors.border,
                }}
            >
                <UnlockedText
                    style={{ fontSize: 22, fontWeight: "500", marginTop: 10 }}
                >
                    {t`Your directories`}
                </UnlockedText>
                <UnlockedText
                    style={{
                        color: colors.muted,
                        fontSize: 13,
                        lineHeight: 20,
                        marginTop: 6,
                    }}
                >
                    {t`Keep related items together.`}
                </UnlockedText>
            </View>
            <View>
                {directories.map((directory) => {
                    const count = countFor(directory.ID);
                    return row(
                        directory.ID,
                        directory.Name,
                        plural(count, { one: "# item", other: "# items" }),
                        directory,
                    );
                })}
            </View>
            {!directories.length ? (
                <UnlockedText
                    style={{
                        color: colors.muted,
                        fontSize: 12,
                        lineHeight: 19,
                        marginTop: 16,
                    }}
                >
                    {t`No directories yet. Create one to start organizing your credentials.`}
                </UnlockedText>
            ) : null}
            <Button
                className="mt-6 h-[54px] min-h-[54px] flex-row gap-2"
                onPress={() => openEditor("create")}
            >
                <UnlockedText
                    style={{
                        color: colors.navigation,
                        fontWeight: "600",
                        fontSize: 14,
                    }}
                >
                    {t`Create directory`}
                </UnlockedText>
            </Button>

            <Dialog
                open={editorMode != null}
                onOpenChange={(open) => !open && closeEditor()}
                dismissible={!busy}
                scroll
                placement="bottom"
            >
                <DialogHeader>
                    <DialogTitle>
                        {editorMode === "rename"
                            ? (editorDirectory?.Name ?? t`Directory`)
                            : t`Create directory`}
                    </DialogTitle>
                </DialogHeader>
                <View>
                    <Label>{t`Directory name`}</Label>
                    <Input
                        value={name}
                        onChangeText={(value) => {
                            setName(value.slice(0, 40));
                            setError("");
                        }}
                        placeholder={t`e.g. Finance`}
                        maxLength={40}
                        autoFocus
                        accessibilityLabel={t`Directory name`}
                    />
                </View>
                {error ? (
                    <UnlockedText
                        style={{ color: colors.primary, fontSize: 13 }}
                    >
                        {error}
                    </UnlockedText>
                ) : null}
                <DialogFooter>
                    <Button
                        textClassName="text-[#111520]"
                        loading={busy}
                        onPress={() => void saveDirectory()}
                    >
                        {editorMode === "rename"
                            ? t`Rename directory`
                            : t`Create directory`}
                    </Button>
                    {editorMode === "rename" && editorDirectory ? (
                        <Button
                            variant="destructive"
                            disabled={busy}
                            onPress={() => {
                                setEditorMode(null);
                                const name = editorDirectory.Name;
                                confirm({
                                    title: t`Remove "${name}"?`,
                                    description: t`Its items will appear under "No directory".`,
                                    confirmLabel: t`Remove directory`,
                                    cancelLabel: t`Keep directory`,
                                    onConfirm: () =>
                                        void removeDirectory(editorDirectory),
                                });
                            }}
                        >
                            {t`Delete directory`}
                        </Button>
                    ) : null}
                </DialogFooter>
            </Dialog>
        </UnlockedScreen>
    );
}
