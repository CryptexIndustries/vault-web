import type { CredentialEditConflict } from "@cryptex-industries/vault-core/vault-utils/vault";
import { AlertTriangle } from "lucide-react";

export function CredentialEditWarning({
    conflict,
}: {
    conflict: CredentialEditConflict;
}) {
    return (
        <div
            role="alert"
            className="flex items-start gap-2 border-t border-amber-500/30 bg-amber-500/10 px-5 py-3 text-sm text-amber-900 dark:text-amber-200"
        >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            {conflict === "CREDENTIAL_DELETED"
                ? "This item was deleted. Copy any edits you want to keep before closing."
                : "This item changed while you were editing. Copy your edits, then reopen the item to apply them."}
        </div>
    );
}
