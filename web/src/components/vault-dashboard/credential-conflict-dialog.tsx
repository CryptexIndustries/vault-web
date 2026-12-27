import { useState } from "react";
import type {
    CredentialRevision,
    CredentialConflictReview,
    CredentialField,
} from "@cryptex-industries/vault-core/vault-utils/vault";
import {
    AlertDialog,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

const labels: Record<CredentialField, string> = {
    Type: "Item type",
    Passkey: "Passkey",
    SSHKey: "SSH key",
    Name: "Name",
    Username: "Username",
    Password: "Password",
    DirectoryID: "Directory",
    URL: "Website",
    URLMatchMode: "Website matching",
    AdditionalURLs: "Additional websites",
    TOTP: "Authenticator",
    Notes: "Notes",
    Tags: "Tags",
    CustomFields: "Custom fields",
};

export function CredentialConflictDialog({
    review,
    saving,
    onCancel,
    onSave,
}: {
    review: CredentialConflictReview;
    saving: boolean;
    onCancel: () => void;
    onSave: (revision: CredentialRevision | null) => Promise<void>;
}) {
    const { revision, fields } = review;
    const [confirmed, setConfirmed] = useState<CredentialConflictReview | null>(
        null,
    );
    const confirming = confirmed === review;
    return (
        <AlertDialog
            key={confirming ? "confirm" : "review"}
            open
            onOpenChange={(open) => {
                if (!open && !saving) onCancel();
            }}
        >
            <AlertDialogContent className="max-h-[90dvh] w-[calc(100%-2rem)] max-w-md overflow-y-auto rounded-lg">
                <AlertDialogHeader>
                    <AlertDialogTitle>
                        {!revision
                            ? "This item was deleted"
                            : confirming
                              ? "Overwrite the newer item?"
                              : "This item changed"}
                    </AlertDialogTitle>
                    <AlertDialogDescription asChild>
                        <div className="space-y-4">
                            <p>
                                {!revision
                                    ? "Save your edits as a new item. The original will stay deleted."
                                    : confirming
                                      ? "Your draft will replace the entire item, including fields you didn't edit."
                                      : "Save your edits as a new item to keep both versions, or overwrite the newer one."}
                            </p>
                            {fields.length > 0 && (
                                <div className="space-y-2 text-foreground">
                                    <p className="font-medium">
                                        Changed fields
                                    </p>
                                    <div className="flex flex-wrap justify-center gap-1.5 sm:justify-start">
                                        {fields.map((key) => (
                                            <Badge
                                                key={key}
                                                variant="secondary"
                                            >
                                                {labels[key]}
                                            </Badge>
                                        ))}
                                    </div>
                                </div>
                            )}
                        </div>
                    </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter className="gap-2 sm:space-x-0">
                    <AlertDialogCancel className="mt-0" disabled={saving}>
                        Cancel
                    </AlertDialogCancel>
                    {revision && (
                        <Button
                            variant={confirming ? "destructive" : "outline"}
                            disabled={saving}
                            onClick={() => {
                                if (confirming) {
                                    void onSave(revision);
                                } else {
                                    setConfirmed(review);
                                }
                            }}
                        >
                            {confirming ? "Overwrite item" : "Overwrite"}
                        </Button>
                    )}
                    {!confirming && (
                        <Button
                            disabled={saving}
                            onClick={() => void onSave(null)}
                        >
                            Save as new
                        </Button>
                    )}
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    );
}
