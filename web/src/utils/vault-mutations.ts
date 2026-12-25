import { err, ok, type Result } from "neverthrow";

import {
    type CredentialEditConflict,
    type CredentialFormSchemaType,
    type CredentialRevision,
    Vault,
    type VaultCredential,
    createCredential,
    credentialEditConflict,
    updateCredentialFromForm,
} from "@cryptex-industries/vault-core/vault-utils/vault";
import {
    vaultWriteCoordinator,
    type VaultWriteKind,
} from "@cryptex-industries/vault-core/vault-utils/vault-write-coordinator";
import {
    unlockedVaultAtom,
    unlockedVaultMetadataAtom,
    vaultStore,
} from "@/utils/atoms";
import {
    saveVaultWithSessionDEK,
    type VaultSessionError,
} from "@/utils/vault-session";
import { markBackupDestinationsDirty } from "@/app_lib/backup-destination-hooks";
import { markManagedBackupDirty } from "@/app_lib/managed-backup-hooks";

export type VaultMutationError =
    | "VAULT_METADATA_MISSING"
    | CredentialEditConflict
    | VaultSessionError
    | "VAULT_MUTATION_FAILED";

type VaultUpdate<T> =
    | { vault: Vault; result: T }
    | { error: VaultMutationError };

export type VaultMutation<T> = (
    currentVault: Vault,
) => Promise<VaultUpdate<T>> | VaultUpdate<T>;

/**
 * The web application's unlocked-vault mutation persistence boundary.
 *
 * The latest state is read after entering the single-writer queue. The next
 * state is persisted before it is published to Jotai, so failed writes never
 * masquerade as durable UI changes.
 */
export async function persistVaultMutation<T>(
    kind: VaultWriteKind,
    mutate: VaultMutation<T>,
): Promise<Result<T, VaultMutationError>> {
    return vaultWriteCoordinator.run(kind, async () => {
        const metadata = vaultStore.get(unlockedVaultMetadataAtom);
        if (!metadata) return err("VAULT_METADATA_MISSING");

        const currentVault = vaultStore.get(unlockedVaultAtom);
        let mutation: VaultUpdate<T>;
        try {
            mutation = await mutate(currentVault);
        } catch {
            return err("VAULT_MUTATION_FAILED");
        }

        if ("error" in mutation) return err(mutation.error);

        const saveResult = await saveVaultWithSessionDEK(
            metadata,
            mutation.vault,
        );
        if (saveResult.isErr()) return err(saveResult.error);

        vaultStore.set(unlockedVaultAtom, mutation.vault);
        // SSH agent history changes on every request, so it goes into the next
        // managed backup instead of starting one.
        markManagedBackupDirty(kind !== "agent.history");
        markBackupDestinationsDirty();
        return ok(mutation.result);
    });
}

export function persistCredential(
    form: CredentialFormSchemaType,
    opened: CredentialRevision | null,
) {
    return persistVaultMutation<VaultCredential>(
        "credential.upsert",
        async (current) => {
            const index = form.ID
                ? current.Credentials.findIndex((item) => item.ID === form.ID)
                : -1;
            const existing = current.Credentials[index];
            if (form.ID || opened) {
                const conflict = credentialEditConflict(existing, opened);
                if (conflict) return { error: conflict };
            }

            const result = existing
                ? await updateCredentialFromForm(existing, form)
                : await createCredential(form);
            const credentials = [...current.Credentials];
            if (existing) credentials[index] = result;
            else credentials.push(result);

            return {
                vault: Object.assign(new Vault(), current, {
                    Credentials: credentials,
                }),
                result,
            };
        },
    );
}
