import { err, ok, type Result } from "neverthrow";

import { shouldScheduleDestinationBackup } from "@cryptex-industries/vault-core/vault-utils/backup-destinations";
import {
    type CredentialEditConflict,
    type CredentialFormSchemaType,
    type CredentialRevision,
    type Directory,
    Vault,
    applyCredentialEdit,
    deleteDirectory,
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
    | "DIRECTORY_NOT_FOUND"
    | "DIRECTORY_CHANGED"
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
        // Managed backups track SSH activity without scheduling an upload.
        markManagedBackupDirty(kind !== "agent.history");
        if (shouldScheduleDestinationBackup(kind, currentVault, mutation.vault))
            markBackupDestinationsDirty();
        return ok(mutation.result);
    });
}

export function persistCredential(
    form: CredentialFormSchemaType,
    opened: CredentialRevision | null,
    asCopy = false,
) {
    return persistVaultMutation("credential.upsert", (current) =>
        applyCredentialEdit(current, form, opened, asCopy),
    );
}

export function persistDirectoryDeletion(confirmed: Directory) {
    return persistVaultMutation("directory.delete", (current) =>
        deleteDirectory(current, confirmed),
    );
}
