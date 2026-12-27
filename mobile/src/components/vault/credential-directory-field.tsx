import { useMemo, useState } from "react";
import { Pressable, View } from "react-native";
import { useAtomValue } from "jotai";
import { useLingui } from "@lingui/react/macro";
import { Check, ChevronRight } from "lucide-react-native";
import { sortDirectories } from "@cryptex-industries/vault-core/vault-utils/vault";
import { InlineNotice } from "@/components/inline-notice";
import { Dialog, DialogHeader } from "@/components/ui/dialog";
import {
    UnlockedDialogTitle as DialogTitle,
    UnlockedLabel as Label,
    UnlockedText as Text,
} from "@/components/unlocked/unlocked-ui";
import { colors } from "@/theme";
import { unlockedVaultAtom } from "@/utils/atoms";

export function CredentialDirectoryField({
    directoryId,
    missingDirectoryId,
    saving,
    onChange,
}: {
    directoryId: string;
    missingDirectoryId: string | null;
    saving: boolean;
    onChange: (id: string) => void;
}) {
    const { t } = useLingui();
    const vault = useAtomValue(unlockedVaultAtom);
    const directories = useMemo(
        () => sortDirectories(vault.Directories),
        [vault.Directories],
    );
    const [open, setOpen] = useState(false);
    const selectedDirectory = directories.find(
        (item) => item.ID === directoryId,
    );
    const directoryMissing = !!directoryId && !selectedDirectory;
    const invalid = directoryMissing && missingDirectoryId === directoryId;
    return (
        <>
            <View>
                <Label>{t`Directory`}</Label>
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t`Choose directory`}
                    onPress={() => setOpen(true)}
                    style={{
                        minHeight: 54,
                        borderWidth: 1,
                        borderColor: invalid
                            ? colors.destructive
                            : colors.border,
                        borderRadius: 6,
                        backgroundColor: colors.navigation,
                        paddingHorizontal: 14,
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                    }}
                >
                    <Text>
                        {directoryMissing
                            ? t`Choose directory`
                            : selectedDirectory?.Name || t`No directory`}
                    </Text>
                    <ChevronRight size={18} color={colors.muted} />
                </Pressable>
                {invalid && (
                    <InlineNotice
                        className="mt-2"
                        tone="error"
                        autoScroll={!saving}
                        message={t`This directory no longer exists. Choose another directory or "No directory".`}
                    />
                )}
            </View>
            <Dialog
                open={open}
                onOpenChange={setOpen}
                placement="bottom"
                scroll
            >
                <DialogHeader>
                    <DialogTitle>{t`Choose directory`}</DialogTitle>
                </DialogHeader>
                {[{ ID: "", Name: t`No directory` }, ...directories].map(
                    (directory) => (
                        <Pressable
                            key={directory.ID}
                            accessibilityRole="button"
                            accessibilityState={{
                                selected: directory.ID === directoryId,
                            }}
                            onPress={() => {
                                onChange(directory.ID);
                                setOpen(false);
                            }}
                            style={{
                                minHeight: 54,
                                flexDirection: "row",
                                alignItems: "center",
                                justifyContent: "space-between",
                                borderBottomWidth: 1,
                                borderBottomColor: colors.border,
                            }}
                        >
                            <Text>{directory.Name}</Text>
                            {directory.ID === directoryId ? (
                                <Check size={20} color={colors.primary} />
                            ) : null}
                        </Pressable>
                    ),
                )}
            </Dialog>
        </>
    );
}
