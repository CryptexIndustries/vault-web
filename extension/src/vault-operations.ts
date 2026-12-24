import type { VaultOperations } from "@cryptex-industries/vault-core/synchronization";
import * as VaultUtilTypes from "@cryptex-industries/vault-core/proto";
import {
    connectedAgentsFromTransport,
    connectedAgentsToTransport,
} from "@cryptex-industries/vault-core/vault-utils/connected-agents";

import { MessageType } from "./types/sw-messaging";
import {
    decryptResponseEnvelope,
    isEncryptedEnvelope,
} from "./utils/session-utils";
import { createPopupEnvelope, sendEnvelope } from "./utils/sw-envelope-client";
import { syncLog } from "./utils/ext-logging";

export type ServerPublicKey = {
    keyId: string;
    publicKeyJwk: JsonWebKey;
};

/** Coalesce sync-config reads into one SW round-trip per loader lifetime. */
export function createCachedSyncConfigLoader(
    loader: () => Promise<VaultUtilTypes.LinkedDevices>,
): () => Promise<VaultUtilTypes.LinkedDevices> {
    let cached: Promise<VaultUtilTypes.LinkedDevices> | undefined;
    return () => (cached ??= loader());
}

const getItems = async (
    serverPublicKey: ServerPublicKey,
    items: VaultUtilTypes.SyncItemReference[],
): Promise<VaultUtilTypes.SyncDataResponseMessage> => {
    const envelope = await createPopupEnvelope(
        MessageType.SyncGetItems,
        { items },
        serverPublicKey,
    );

    const res = await sendEnvelope(envelope);
    if (isEncryptedEnvelope(res)) {
        const decryptedPayload = await decryptResponseEnvelope<
            | { ok: false; error: string }
            | {
                  ok: true;
                  credentials: VaultUtilTypes.Credential[];
                  directories: VaultUtilTypes.Directory[];
                  shareLinks?: VaultUtilTypes.ShareLink[];
                  /** Base64 protobuf, see connectedAgentsToTransport. */
                  connectedAgents?: string[];
                  backupDestinations?: VaultUtilTypes.BackupDestination[];
              }
        >(res, envelope.requestId);
        const result = decryptedPayload.ok
            ? decryptedPayload.payload
            : decryptedPayload;
        if (result.ok) {
            return {
                Credentials: result.credentials,
                Directories: result.directories,
                ShareLinks: result.shareLinks ?? [],
                ConnectedAgents: connectedAgentsFromTransport(
                    result.connectedAgents,
                ),
                BackupDestinations: result.backupDestinations ?? [],
            };
        }
        syncLog.error("Could not read sync records", result.error);
    } else {
        syncLog.error(
            "Expected an encrypted SyncGetItems response",
            res.payload,
        );
    }
    throw new Error("Could not read the requested sync records.");
};

const getVersionVectors = async (serverPublicKey: ServerPublicKey) => {
    const envelope = await createPopupEnvelope(
        MessageType.SyncGetVersionVectors,
        null,
        serverPublicKey,
    );

    const res = await sendEnvelope(envelope);
    if (isEncryptedEnvelope(res)) {
        const decryptedPayload = await decryptResponseEnvelope<
            | { ok: false; error: string }
            | {
                  ok: true;
                  credentialVersionVectors: VaultUtilTypes.VersionVector[];
                  directoryVersionVectors: VaultUtilTypes.VersionVector[];
                  shareLinkVersionVectors?: VaultUtilTypes.VersionVector[];
                  connectedAgentVersionVectors?: VaultUtilTypes.VersionVector[];
                  backupDestinationVersionVectors?: VaultUtilTypes.VersionVector[];
              }
        >(res, envelope.requestId);
        const result = decryptedPayload.ok
            ? decryptedPayload.payload
            : decryptedPayload;
        if (result.ok) {
            return {
                ...result,
                shareLinkVersionVectors: result.shareLinkVersionVectors ?? [],
                connectedAgentVersionVectors:
                    result.connectedAgentVersionVectors ?? [],
                backupDestinationVersionVectors:
                    result.backupDestinationVersionVectors ?? [],
            };
        }
        syncLog.error("Could not read sync versions", result.error);
    } else {
        syncLog.error(
            "Expected an encrypted SyncGetVersionVectors response",
            res.payload,
        );
    }
    throw new Error("Could not read the vault for sync.");
};

export const getSynchronizationConfig = async (
    serverPublicKey: ServerPublicKey,
): Promise<VaultUtilTypes.LinkedDevices> => {
    const envelope = await createPopupEnvelope(
        MessageType.SyncGetConfiguration,
        null,
        serverPublicKey,
    );

    const res = await sendEnvelope(envelope);
    if (isEncryptedEnvelope(res)) {
        const decryptedPayload = await decryptResponseEnvelope<
            | { ok: false; error: string }
            | { ok: true; config: VaultUtilTypes.LinkedDevices }
        >(res, envelope.requestId);
        const result = decryptedPayload.ok
            ? decryptedPayload.payload
            : decryptedPayload;
        if (result.ok) return result.config;
        syncLog.error("Could not read the sync configuration", result.error);
    } else {
        syncLog.error(
            "Expected an encrypted SyncGetConfiguration response",
            res.payload,
        );
    }
    throw new Error("Could not read the sync configuration.");
};

const updateItems = async (
    serverPublicKey: ServerPublicKey,
    directories: VaultUtilTypes.Directory[],
    credentials: VaultUtilTypes.Credential[],
    shareLinks: VaultUtilTypes.ShareLink[],
    connectedAgents: VaultUtilTypes.ConnectedAgent[],
    backupDestinations: VaultUtilTypes.BackupDestination[],
) => {
    const envelope = await createPopupEnvelope(
        MessageType.SyncUpdateItems,
        {
            directories,
            credentials,
            shareLinks,
            connectedAgents: connectedAgentsToTransport(connectedAgents),
            backupDestinations,
        },
        serverPublicKey,
    );

    const res = await sendEnvelope(envelope);

    if (isEncryptedEnvelope(res)) {
        const decryptedPayload = await decryptResponseEnvelope<
            { ok: true } | { ok: false; error: string }
        >(res, envelope.requestId);
        if (!decryptedPayload?.ok) {
            syncLog.error(
                "Failed to update credentials and diffs",
                decryptedPayload?.error,
            );
            throw new Error("Failed to authenticate the sync save response.");
        }
        if (!decryptedPayload.payload.ok) {
            throw new Error(decryptedPayload.payload.error);
        }
    } else {
        syncLog.error("Failed to update credentials and diffs", res.payload);
        throw new Error("Expected an encrypted sync save response.");
    }
};

export const createVaultOperations = (
    serverPublicKey: ServerPublicKey,
    onCredentialsUpdated?: () => void | Promise<void>,
    options?: {
        loadConfig?: () => Promise<VaultUtilTypes.LinkedDevices>;
    },
): VaultOperations => {
    const loadConfig = createCachedSyncConfigLoader(
        options?.loadConfig ??
            (() => getSynchronizationConfig(serverPublicKey)),
    );

    return {
        getCredentialVersionVectors: async () => {
            return (await getVersionVectors(serverPublicKey))
                .credentialVersionVectors;
        },
        getDirectoryVersionVectors: async () => {
            return (await getVersionVectors(serverPublicKey))
                .directoryVersionVectors;
        },
        getShareLinkVersionVectors: async () => {
            return (await getVersionVectors(serverPublicKey))
                .shareLinkVersionVectors;
        },
        getConnectedAgentVersionVectors: async () => {
            return (await getVersionVectors(serverPublicKey))
                .connectedAgentVersionVectors;
        },
        getBackupDestinationVersionVectors: async () => {
            return (await getVersionVectors(serverPublicKey))
                .backupDestinationVersionVectors;
        },
        getItems: (items) => getItems(serverPublicKey, items),
        updateItems: async (
            directories,
            credentials,
            shareLinks,
            connectedAgents,
            backupDestinations,
        ) => {
            await updateItems(
                serverPublicKey,
                directories,
                credentials,
                shareLinks,
                connectedAgents,
                backupDestinations,
            );
            await onCredentialsUpdated?.();
        },
        getSynchronizationConfig: loadConfig,
        getSyncSigningPublicKey: async () => {
            const config = await loadConfig();
            return config.SyncSigningPublicKey || null;
        },
        getSyncSigningPrivateKey: async () => {
            const config = await loadConfig();
            return config.SyncSigningPrivateKey || null;
        },
        getSyncKemPublicKey: async () => {
            const config = await loadConfig();
            return config.SyncKemPublicKey || null;
        },
        getSyncKemPrivateKey: async () => {
            const config = await loadConfig();
            return config.SyncKemPrivateKey || null;
        },
        getRemoteSyncPublicKey: async (linkedDeviceId: string) => {
            const config = await loadConfig();
            const device = config.Devices.find(
                (entry) => entry.ID === linkedDeviceId,
            );
            return device?.RemoteSyncPublicKey || null;
        },
        getRemoteSyncKemPublicKey: async (linkedDeviceId: string) => {
            const config = await loadConfig();
            const device = config.Devices.find(
                (entry) => entry.ID === linkedDeviceId,
            );
            return device?.RemoteSyncKemPublicKey || null;
        },
    };
};
