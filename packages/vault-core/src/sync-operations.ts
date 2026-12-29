import {
    SyncItemType,
    type Directory as DirectoryRecord,
    type SyncDataResponseMessage,
    type SyncItemReference,
    type Vault,
    type VersionVector,
} from "./proto/vault";
import { connectedAgentSettingsVersion } from "./vault-utils/connected-agents";
import {
    type Directory,
    resolveDirectoryNameCollisions,
    shouldAcceptVersionedRecord,
} from "./vault-utils/vault";

export function getSyncVersionVectors(
    records: readonly VersionVector[],
): VersionVector[] {
    return records.map((record) => ({
        ID: record.ID,
        Hash: record.Hash,
        Version: record.Version,
        DateModifiedTimestamp: record.DateModifiedTimestamp,
        Deleted: record.Deleted,
    }));
}

// Ignore last-sync timestamps and SSH request activity to avoid starting another sync.
export function syncRecordRevision(vault: SyncDataResponseMessage) {
    return JSON.stringify({
        Credentials: getSyncVersionVectors(vault.Credentials),
        Directories: getSyncVersionVectors(vault.Directories),
        ShareLinks: getSyncVersionVectors(vault.ShareLinks ?? []),
        ConnectedAgents: (vault.ConnectedAgents ?? []).map(
            connectedAgentSettingsVersion,
        ),
        BackupDestinations: getSyncVersionVectors(
            vault.BackupDestinations ?? [],
        ),
    } satisfies Record<keyof SyncDataResponseMessage, VersionVector[]>);
}

export function watchSyncRecords(read: () => Vault, changed: () => void) {
    const enabledLinks = (vault: Vault) =>
        new Set(
            vault.LinkedDevices?.Devices.filter(
                (device) => device.AutoSync,
            ).map((device) => device.ID),
        );
    const initial = read();
    let current = syncRecordRevision(initial);
    let enabled = enabledLinks(initial);
    return () => {
        const vault = read();
        const next = syncRecordRevision(vault);
        const links = enabledLinks(vault);
        if (next !== current || [...links].some((id) => !enabled.has(id)))
            changed();
        enabled = links;
        current = next;
    };
}

export function selectSyncItems(
    vault: Pick<Vault, "Credentials" | "Directories" | "ShareLinks"> &
        Partial<Pick<Vault, "ConnectedAgents" | "BackupDestinations">>,
    items: readonly SyncItemReference[],
): SyncDataResponseMessage {
    const credentialIDs = new Set<string>();
    const directoryIDs = new Set<string>();
    const shareLinkIDs = new Set<string>();
    const connectedAgentIDs = new Set<string>();
    const backupDestinationIDs = new Set<string>();
    for (const item of items) {
        if (item.Type === SyncItemType.CredentialItem) {
            credentialIDs.add(item.ID);
        } else if (item.Type === SyncItemType.DirectoryItem) {
            directoryIDs.add(item.ID);
        } else if (item.Type === SyncItemType.ShareLinkItem) {
            shareLinkIDs.add(item.ID);
        } else if (item.Type === SyncItemType.ConnectedAgentItem) {
            connectedAgentIDs.add(item.ID);
        } else if (item.Type === SyncItemType.BackupDestinationItem) {
            backupDestinationIDs.add(item.ID);
        }
    }
    return {
        Credentials: vault.Credentials.filter((credential) =>
            credentialIDs.has(credential.ID),
        ),
        Directories: vault.Directories.filter((directory) =>
            directoryIDs.has(directory.ID),
        ),
        ShareLinks: (vault.ShareLinks ?? []).filter((shareLink) =>
            shareLinkIDs.has(shareLink.ID),
        ),
        ConnectedAgents: (vault.ConnectedAgents ?? []).filter((agent) =>
            connectedAgentIDs.has(agent.ID),
        ),
        BackupDestinations: (vault.BackupDestinations ?? []).filter(
            (destination) => backupDestinationIDs.has(destination.ID),
        ),
    };
}

/** Clone before resolving collisions so the current vault and received records stay unchanged. */
export async function applyReceivedSyncDirectories(
    current: readonly DirectoryRecord[],
    incoming: readonly DirectoryRecord[],
    cloneDirectory: (directory: DirectoryRecord) => Directory,
): Promise<Directory[]> {
    const directories = new Map(
        current.map((directory) => [directory.ID, cloneDirectory(directory)]),
    );
    for (const directory of incoming) {
        if (
            shouldAcceptVersionedRecord(
                directories.get(directory.ID),
                directory,
            )
        ) {
            directories.set(directory.ID, cloneDirectory(directory));
        }
    }
    const updated = [...directories.values()];
    await resolveDirectoryNameCollisions(updated);
    return updated;
}
