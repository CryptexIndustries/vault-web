import { useCallback, useEffect, useRef, useState } from "react";
import { router } from "expo-router";
import { useLingui } from "@lingui/react/macro";
import {
    applyCredentialEdit,
    credentialConflictReview,
    type CredentialConflictReview,
    type CredentialField,
    type CredentialFormSchemaType,
    type CredentialRevision,
    type VaultCredential,
} from "@cryptex-industries/vault-core/vault-utils/vault";
import {
    Dialog,
    DialogDescription,
    DialogHeader,
} from "@/components/ui/dialog";
import { useUnlockedConfirmation } from "@/components/unlocked/confirmation-sheet";
import {
    UnlockedButton as Button,
    UnlockedDialogTitle as DialogTitle,
} from "@/components/unlocked/unlocked-ui";
import { displayCredentialsAtom, vaultStore } from "@/utils/atoms";
import { persistVaultMutation } from "@/utils/vault-mutations";
import { CredentialDirectoryField } from "./credential-directory-field";
import type { CredentialFormProps } from "./credential-form";

type EditorOptions = Pick<
    CredentialFormProps,
    "onSaved" | "onCancel" | "beforeSave" | "onSaveError"
> & {
    existing: VaultCredential | null;
    initialDirectoryId: string;
    readForm: (
        id: string | null,
        directoryId: string,
    ) => CredentialFormSchemaType | string | null;
};

export function useCredentialEditor({
    existing,
    initialDirectoryId,
    readForm,
    beforeSave,
    onSaveError,
    onSaved,
    onCancel,
}: EditorOptions) {
    const { t } = useLingui();
    const confirm = useUnlockedConfirmation();
    const [directoryId, setDirectoryId] = useState(initialDirectoryId);
    const [review, setReview] = useState<CredentialConflictReview | null>(null);
    const [missingDirectoryId, setMissingDirectoryId] = useState<string | null>(
        null,
    );
    const [saveAsNew, setSaveAsNew] = useState(false);
    const [dirty, setDirty] = useState(false);
    const [error, setError] = useState("");
    const [loading, setLoading] = useState(false);
    const saving = useRef(false);
    const left = useRef(false);
    useEffect(() => {
        left.current = false;
        return () => {
            left.current = true;
        };
    }, []);

    const requestCancel = useCallback(() => {
        if (saving.current) return;
        const leave = () => {
            if (saving.current) return;
            if (onCancel) onCancel();
            else router.back();
        };
        if (!dirty) return leave();
        confirm({
            title: t`Discard changes?`,
            description: t`Your unsaved changes will be lost.`,
            cancelLabel: t`Keep editing`,
            confirmLabel: t`Discard`,
            onConfirm: leave,
        });
    }, [confirm, dirty, onCancel, t]);

    const save = async (revision: CredentialRevision | null) => {
        if (saving.current) return;
        if (existing && !revision) setSaveAsNew(true);
        const form =
            beforeSave?.() || readForm(revision?.ID ?? null, directoryId);
        if (!form || typeof form === "string") {
            setReview(null);
            if (form) setError(form);
            return;
        }

        saving.current = true;
        setLoading(true);
        setError("");
        let gateFailure: string | null = null;
        const result = await persistVaultMutation(
            "credential.upsert",
            (current) => {
                gateFailure = beforeSave?.() ?? null;
                if (gateFailure) return { error: "VAULT_MUTATION_FAILED" };
                return applyCredentialEdit(
                    current,
                    form,
                    revision,
                    !!existing && !revision,
                );
            },
        );
        saving.current = false;
        if (left.current) return;
        setLoading(false);
        setReview(null);
        if (result.isErr()) {
            if (gateFailure) setError(gateFailure);
            else if (result.error === "DIRECTORY_NOT_FOUND") {
                setMissingDirectoryId(form.DirectoryID);
            } else if (
                existing &&
                (result.error === "CREDENTIAL_CHANGED" ||
                    result.error === "CREDENTIAL_DELETED")
            ) {
                const current = vaultStore
                    .get(displayCredentialsAtom)
                    .find((item) => item.ID === existing.ID);
                setReview(credentialConflictReview(existing, current));
            } else if (onSaveError) {
                onSaveError(
                    t`The vault update could not be saved. Your changes are still in the editor.`,
                    result.error,
                    () => void save(revision),
                );
            } else setError(t`Failed to save item.`);
            return;
        }

        setDirty(false);
        if (onSaved) onSaved(result.value);
        else if (revision) router.back();
        else router.replace(`/(app)/(tabs)/vault/${result.value.ID}`);
    };

    const cancelReview = () => setReview(null);
    return {
        markDirty: () => setDirty(true),
        requestCancel,
        handleSave: () => void save(saveAsNew ? null : existing),
        error,
        loading,
        directoryField: (
            <CredentialDirectoryField
                directoryId={directoryId}
                missingDirectoryId={missingDirectoryId}
                saving={loading}
                onChange={(id) => {
                    setDirty(true);
                    setDirectoryId(id);
                }}
            />
        ),
        conflictDialog: (
            <Dialog
                open={!!review}
                placement="bottom"
                scroll
                dismissible={!loading}
                onOpenChange={(open) => !open && cancelReview()}
            >
                {review && (
                    <CredentialConflictChoices
                        review={review}
                        loading={loading}
                        onCancel={cancelReview}
                        onSave={save}
                    />
                )}
            </Dialog>
        ),
    };
}

function CredentialConflictChoices({
    review,
    loading,
    onCancel,
    onSave,
}: {
    review: CredentialConflictReview;
    loading: boolean;
    onCancel: () => void;
    onSave: (revision: CredentialRevision | null) => Promise<void>;
}) {
    const { t } = useLingui();
    const [confirmed, setConfirmed] = useState<CredentialConflictReview | null>(
        null,
    );
    const confirming = confirmed === review;
    const labels: Record<CredentialField, string> = {
        Name: t`Name`,
        Username: t`Username`,
        Password: t`Password`,
        DirectoryID: t`Directory`,
        URL: t`Website`,
        URLMatchMode: t`Website matching`,
        AdditionalURLs: t`Additional websites`,
        TOTP: t`Authenticator (TOTP)`,
        Notes: t`Notes`,
        Tags: t`Tags`,
        CustomFields: t`Custom fields`,
        Passkey: t`Passkey`,
        SSHKey: t`SSH key`,
        Type: t`Item type`,
    };
    const fields = review.fields.map((field) => labels[field]).join(", ");
    return (
        <>
            <DialogHeader>
                <DialogTitle>
                    {!review.revision
                        ? t`This item was deleted`
                        : confirming
                          ? t`Overwrite the newer item?`
                          : t`This item changed`}
                </DialogTitle>
                <DialogDescription>
                    {!review.revision
                        ? t`Save your edits as a new item. The original will stay deleted.`
                        : confirming
                          ? t`Your draft will replace the entire item, including fields you didn't edit.`
                          : t`Save your edits as a new item to keep both versions, or overwrite the newer one.`}
                </DialogDescription>
                {fields ? (
                    <DialogDescription>
                        {t`Changed fields`}
                        {"\n"}
                        {fields}
                    </DialogDescription>
                ) : null}
            </DialogHeader>
            {!confirming && (
                <Button disabled={loading} onPress={() => void onSave(null)}>
                    {t`Save as new`}
                </Button>
            )}
            {review.revision && (
                <Button
                    variant={confirming ? "destructive" : "secondary"}
                    disabled={loading}
                    onPress={() =>
                        confirming
                            ? void onSave(review.revision)
                            : setConfirmed(review)
                    }
                >
                    {confirming ? t`Overwrite item` : t`Overwrite`}
                </Button>
            )}
            <Button variant="secondary" disabled={loading} onPress={onCancel}>
                {t`Cancel`}
            </Button>
        </>
    );
}
