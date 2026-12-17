import * as Storage from "@/app_lib/vault-utils/storage";
import * as Vault from "@cryptex-industries/vault-core/vault-utils/vault";
import "./vault-core-runtime";
import { MessageType } from "./types/sw-messaging";
import type {
    AttachPasskeyRequest,
    EncryptedEnvelope,
    EnvelopeOrigin,
    GetSecurityBackupJobResponse,
    LiteCredential,
    PlaintextEnvelope,
    VaultSecurityMutationResponse,
    VaultSecurityStateResponse,
} from "./types/sw-messaging";
import * as VaultUtilTypes from "@cryptex-industries/vault-core/proto";
import { mergeReceivedShareLinks } from "@cryptex-industries/vault-core/vault-utils/share-records";
import {
    connectedAgentsFromTransport,
    connectedAgentsToTransport,
    mergeReceivedConnectedAgents,
} from "@cryptex-industries/vault-core/vault-utils/connected-agents";
import {
    parseShareLinksPayload,
    parseShareSettingsPayload,
} from "./background/share-links";
import {
    BACKUP_DESTINATION_ALARM,
    createServiceWorkerBackupDestinations,
    withBackupDeviceIdentity,
    parseBackupDestinationChangePayload,
    parseBackupDestinationNowPayload,
    parseSyncedBackupDestinations,
} from "./background/backup-destinations";
import {
    applyBackupDestinationChange,
    mergeReceivedBackupDestinations,
    visibleBackupDestinations,
} from "@cryptex-industries/vault-core/vault-utils/backup-destinations";
import { S3Error } from "@cryptex-industries/vault-core/vault-utils/s3-client";
import { getSyncVersionVectors } from "@cryptex-industries/vault-core/sync-operations";
import { KeyDerivationConfig_Argon2ID } from "@cryptex-industries/vault-core/vault-utils/encryption";
import {
    hasMlDsaSeed,
    withMlDsaSeed,
} from "@cryptex-industries/vault-core/vault-utils/device-signing-key";
import {
    type VaultWriteKind,
    vaultWriteCoordinator,
} from "@cryptex-industries/vault-core/vault-utils/vault-write-coordinator";
import { generateECDHKeyPair } from "./utils/crypto-utils";
import { rotateKeyPair } from "./background/message-key-rotation";
import {
    createEncryptedResponseEnvelope,
    decryptEnvelope,
    createPlaintextEnvelope,
    isEncryptedEnvelope,
    isPlaintextEnvelope,
} from "./utils/session-utils";
import { validateEnvelope } from "./utils/security-utils";
import { handleProxyFetch } from "./background/request-auth-interceptor";
import {
    claimAutofillFrameBootstrap,
    registerAutofillFrameBootstrap,
} from "./background/autofill-frame-bootstrap";
import {
    handleConsumePendingSavePrompt,
    handleGenerateTOTP,
    handleGetCredentialsForOrigin,
    handleGetCredentialSecret,
    handleGetPendingSavePrompt,
    handleOpenPopup,
    handleSaveCredentialPrompt,
    PENDING_SAVE_KEY,
    toLiteCredential,
    toSearchableLiteCredential,
} from "./background/autofill-router";
import type { AutofillRequestOrigin } from "./background/autofill-router";
import {
    allowOnlineServicesSessionEstablishment,
    clearOnlineServicesSession as clearOnlineServicesSessionInSW,
    ensureFreshOnlineServicesSession,
    ensureOnlineServicesSessionFromUnlockedVault,
    establishOnlineServicesSession,
    forceOnlineServicesSessionReauthentication,
    getOnlineServicesStateSnapshot,
} from "./app_lib/auth-session-ext";
import {
    clearAllVaultKeyMaterial,
    clearSessionDEK,
    getSessionDEK,
    setSessionDEK,
    setSessionDEKFromVaultMetadata,
} from "./background/session-dek-store";
import { registerVaultActionStateIndicator } from "./background/action-icon";
import { registerContextMenu } from "./background/context-menu";
import {
    clearCredentialDraft,
    getCredentialDraft,
    normalizeDraftForm,
    setCredentialDraft,
    validateCredentialDraftAgainstVault,
    validateSaveCredentialDraftRequest,
} from "./background/credential-draft-store";
import {
    clearPageOrigin,
    getActivePageOrigin,
    isTopOrSameOriginFrame,
    recordPageOrigin,
} from "./background/page-origin-context";
import {
    beginPasskeyAssertion,
    cancelPasskeyAssertion,
    completePasskeyAssertion,
    consumePasskeyAssertionResult,
    declinePasskeyAssertion,
    getPendingPasskeyAssertion,
} from "./background/passkey-assertion-service";
import {
    createEncryptedBackupBytes,
    createChromeLocalBackupReceiptStore,
    handleCreateEncryptedBackupRequest,
    handleGetBackupContextRequest,
    parseCreateEncryptedBackupRequest,
} from "./background/backup-service";
import { createIndexedDbBackupBlobStore } from "./utils/backup-staging";
import {
    generalLog,
    LEGACY_EXT_LOGS_STORAGE_KEY,
    onlineServicesLog,
} from "./utils/ext-logging";
import { vaultLogger } from "@/utils/logging";
import { readWorkerLogs } from "./background/worker-logs";
import {
    getLatestSecurityBackupJobId,
    getSecurityBackupJob,
    queueSecurityManagedBackup,
    runSecurityManagedBackup,
    SECURITY_BACKUP_ALARM_PREFIX,
} from "./background/security-backup-job";
import {
    parseReconfigureVaultSecurityRequest,
    parseRotateVaultRecoveryCodeRequest,
    reconfigureExtensionVaultSecurity,
    rotateExtensionVaultRecoveryCode,
} from "./background/vault-security-service";

const UNLOCKED_VAULT_METADATA_KEY = "UVM";
const UNLOCKED_VAULT_KEY = "UV";
const ACTIVE_VAULT_DB_INDEX_KEY = "AVI";

const backupBlobStore = createIndexedDbBackupBlobStore();

registerVaultActionStateIndicator();
registerContextMenu();

const backupDestinations = createServiceWorkerBackupDestinations({
    getUnlocked: async () => {
        const vault = await getVaultFromSessionStorage();
        const metadata = await getVaultMetadataFromSessionStorage();
        const dek = await getVaultDEKFromSessionStorage();
        return vault && metadata && dek ? { vault, metadata, dek } : null;
    },
    saveVault: (update) =>
        vaultWriteCoordinator.run("backup.device", async () => {
            const vault = await getVaultFromSessionStorage();
            const metadata = await getVaultMetadataFromSessionStorage();
            const dek = await getVaultDEKFromSessionStorage();
            if (!vault || !metadata || !dek) {
                throw new Error("VAULT_NOT_UNLOCKED");
            }
            const next = update(vault);
            if (next !== vault) {
                const metadataInstance = Object.assign(
                    new Storage.VaultMetadata(),
                    metadata,
                );
                await metadataInstance.save(next, dek);
                await setVaultInSessionStorage(
                    metadataInstance,
                    next,
                    metadata.DBIndex!,
                );
            }
            return next;
        }),
});
// The worker may have stopped with uploads pending while the vault stayed
// unlocked.
void backupDestinations.ensureStarted();

chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === BACKUP_DESTINATION_ALARM) {
        void backupDestinations.onAlarm();
        return;
    }
    if (!alarm.name.startsWith(SECURITY_BACKUP_ALARM_PREFIX)) return;
    const jobId = alarm.name.slice(SECURITY_BACKUP_ALARM_PREFIX.length);
    void (async () => {
        await runSecurityManagedBackup({
            jobId,
            prepareBackup: (onlineServicesDeviceId, vaultId) =>
                vaultWriteCoordinator.runSnapshot(async () => {
                    const metadata = await getVaultMetadataFromSessionStorage();
                    const vault = await getVaultFromSessionStorage();
                    const dek = await getVaultDEKFromSessionStorage();
                    if (
                        !metadata?.Blob ||
                        metadata.Blob.Envelope?.VaultID !== vaultId ||
                        !vault ||
                        vault.OnlineServices?.DeviceId !==
                            onlineServicesDeviceId ||
                        !dek
                    ) {
                        return null;
                    }
                    return createEncryptedBackupBytes(
                        vault,
                        metadata.Blob,
                        dek,
                    );
                }),
        });
    })();
});

const passkeyConfirmationPorts = new Map<string, Set<chrome.runtime.Port>>();

chrome.runtime.onConnect.addListener((port) => {
    const prefix = "passkey-confirmation:";
    if (
        !port.name.startsWith(prefix) ||
        !port.sender?.url?.startsWith(chrome.runtime.getURL("/popup.html"))
    ) {
        return;
    }
    const ceremonyId = port.name.slice(prefix.length);
    const ports = passkeyConfirmationPorts.get(ceremonyId) ?? new Set();
    ports.add(port);
    passkeyConfirmationPorts.set(ceremonyId, ports);
    port.onDisconnect.addListener(() => {
        ports.delete(port);
        if (ports.size) return;
        passkeyConfirmationPorts.delete(ceremonyId);
        void declinePasskeyAssertion({ ceremonyId });
    });
});

type LegacyMessage = {
    type: -1;
    payload: {
        error: string;
    };
};

const POPUP_MESSAGE_TYPES = new Set<MessageType>([
    MessageType.GetState,
    MessageType.Unlock,
    MessageType.Lock,
    MessageType.GetCredentials,
    MessageType.GetCredential,
    MessageType.CreateCredential,
    MessageType.UpdateCredential,
    MessageType.DeleteCredential,
    MessageType.MoveCredential,
    MessageType.CreateDirectory,
    MessageType.UpdateDirectory,
    MessageType.DeleteDirectory,
    MessageType.GetLinkedDevices,
    MessageType.GetDirectories,
    MessageType.SyncGetItems,
    MessageType.SyncGetVersionVectors,
    MessageType.SyncGetConfiguration,
    MessageType.SyncUpdateItems,
    MessageType.ProxyFetch,
    MessageType.OnlineServicesEnsureFresh,
    MessageType.OnlineServicesForceReauthenticate,
    MessageType.GetPendingSavePrompt,
    MessageType.ConsumePendingSavePrompt,
    MessageType.GetActivePageOrigin,
    MessageType.SyncSetLastSync,
    MessageType.GetCredentialDraft,
    MessageType.SaveCredentialDraft,
    MessageType.ClearCredentialDraft,
    MessageType.AttachPasskey,
    MessageType.CompletePasskeyAssertion,
    MessageType.GetPendingPasskeyAssertion,
    MessageType.DeclinePasskeyAssertion,
    MessageType.CreateEncryptedBackup,
    MessageType.GetBackupContext,
    MessageType.GetVaultSecurity,
    MessageType.ReconfigureVaultSecurity,
    MessageType.GetShareLinks,
    MessageType.UpdateShareLinks,
    MessageType.SaveShareSettings,
    MessageType.GetBackupDestinations,
    MessageType.SaveBackupDestinations,
    MessageType.BackupDestinationNow,
    MessageType.RotateVaultRecoveryCode,
    MessageType.GetSecurityBackupJob,
    MessageType.GetLogs,
    MessageType.ClearLogs,
]);

const ALLOWED_ENCRYPTED_MESSAGE_TYPES_BY_ORIGIN: Record<
    EnvelopeOrigin,
    ReadonlySet<MessageType>
> = {
    popup: POPUP_MESSAGE_TYPES,
    link: new Set<MessageType>([
        MessageType.ProxyFetch,
        MessageType.OnlineServicesEstablish,
        MessageType.OnlineServicesClear,
        MessageType.OnlineServicesEnsureFresh,
        MessageType.OnlineServicesForceReauthenticate,
    ]),
    worker: new Set<MessageType>(),
    "autofill-cs": new Set<MessageType>([
        MessageType.GetState,
        MessageType.GetCredentialsForOrigin,
        MessageType.GetCredentialSecret,
        MessageType.GenerateTOTP,
        MessageType.SaveCredentialPrompt,
        MessageType.GetPendingSavePrompt,
        MessageType.OpenPopup,
        MessageType.RegisterAutofillFrame,
        MessageType.ReportPageOrigin,
        MessageType.BeginPasskeyAssertion,
        MessageType.CancelPasskeyAssertion,
        MessageType.ConsumePasskeyAssertionResult,
    ]),
    "autofill-menu": new Set<MessageType>([MessageType.ClaimAutofillFrame]),
    "autofill-generator": new Set<MessageType>([
        MessageType.ClaimAutofillFrame,
    ]),
    "autofill-save": new Set<MessageType>([
        MessageType.GetCredentials,
        MessageType.CreateCredential,
        MessageType.AttachPasskey,
        MessageType.ConsumePendingSavePrompt,
        MessageType.ClaimAutofillFrame,
    ]),
};

function isEncryptedMessageAllowedForOrigin(
    origin: EnvelopeOrigin,
    type: MessageType,
): boolean {
    return ALLOWED_ENCRYPTED_MESSAGE_TYPES_BY_ORIGIN[origin].has(type);
}

function getAutofillRequestOrigin(
    sender: chrome.runtime.MessageSender,
): AutofillRequestOrigin | null {
    const sourceUrl = sender.url ?? sender.tab?.url;
    if (!sourceUrl) return null;

    try {
        const url = new URL(sourceUrl);
        if (url.protocol !== "http:" && url.protocol !== "https:") {
            return null;
        }

        const host = url.hostname.toLowerCase().replace(/\.$/, "");
        if (!host) return null;
        return { url: url.href, host };
    } catch {
        return null;
    }
}

/**
 * Processes an envelope-based message and returns the appropriate response envelope.
 */
async function processEnvelope(
    envelope: EncryptedEnvelope | PlaintextEnvelope,
    sender: chrome.runtime.MessageSender,
): Promise<EncryptedEnvelope | PlaintextEnvelope> {
    // Validate envelope security properties
    const validation = validateEnvelope(envelope, sender);
    if (!validation.valid) {
        // Return error response in plaintext for security errors
        return createPlaintextEnvelope(
            envelope.type,
            { ok: false, error: validation.error, code: validation.code },
            "worker",
        );
    }

    if (
        envelope.origin === "autofill-cs" &&
        !(await isTopOrSameOriginFrame(sender))
    ) {
        return createPlaintextEnvelope(
            envelope.type,
            {
                ok: false,
                error: "autofill-cs is only allowed in the top frame or a same-origin sub-frame",
                code: "INVALID_FRAME",
            },
            "worker",
        );
    }

    let decryptedPayload: any = null;
    let sessionKey: CryptoKey | null = null;

    // Handle encrypted envelopes
    if (isEncryptedEnvelope(envelope)) {
        if (
            !isEncryptedMessageAllowedForOrigin(envelope.origin, envelope.type)
        ) {
            return createPlaintextEnvelope(
                envelope.type,
                {
                    ok: false,
                    error: "Message type is not allowed for this origin",
                    code: "MESSAGE_TYPE_NOT_ALLOWED",
                    origin: envelope.origin,
                    messageType:
                        MessageType[envelope.type] ?? String(envelope.type),
                },
                "worker",
            );
        }

        try {
            // Get the active key pair
            const activeKey = await Storage.db.keyPairs
                .where("status")
                .equals("active")
                .first();
            if (!activeKey) {
                return createPlaintextEnvelope(
                    envelope.type,
                    {
                        ok: false,
                        error: "No active key available",
                        code: "NO_ACTIVE_KEY",
                    },
                    "worker",
                );
            }

            // Check if key ID matches
            if (envelope.keyId !== activeKey.keyId) {
                // Try to find the key by ID (might be decommissioned)
                const requestedKey = await Storage.db.keyPairs.get(
                    envelope.keyId,
                );
                if (requestedKey) {
                    return createPlaintextEnvelope(
                        envelope.type,
                        {
                            ok: false,
                            error: "Key has been rotated",
                            code: "STALE_KEY",
                            latestKeyId: activeKey.keyId,
                        },
                        "worker",
                    );
                } else {
                    return createPlaintextEnvelope(
                        envelope.type,
                        {
                            ok: false,
                            error: "Unknown key ID",
                            code: "INVALID_KEY",
                        },
                        "worker",
                    );
                }
            }

            // Decrypt the envelope
            const decrypted = await decryptEnvelope(
                envelope,
                activeKey.privateKey,
            );

            if (!decrypted.ok) {
                const decryptErrorRaw = decrypted.error.error;
                const decryptErrorMessage =
                    typeof decryptErrorRaw === "string"
                        ? decryptErrorRaw
                        : "UNKNOWN_DECRYPTION_ERROR";

                return createPlaintextEnvelope(
                    envelope.type,
                    {
                        ok: false,
                        error: decryptErrorMessage,
                    },
                    "worker",
                );
            }

            // The response is encrypted with the request's session key.
            sessionKey = decrypted.sessionKey;
            decryptedPayload = decrypted.payload;
        } catch (error) {
            generalLog.error("Failed to decrypt envelope", error);
            return createPlaintextEnvelope(
                envelope.type,
                {
                    ok: false,
                    error: "Decryption failed",
                    code: "DECRYPTION_FAILED",
                },
                "worker",
            );
        }
    } else {
        // The only clear text messages allowed are GetPublicKey
        if (envelope.type !== MessageType.GetPublicKey) {
            return createPlaintextEnvelope(
                envelope.type,
                {
                    ok: false,
                    error: "Only GetPublicKey messages are allowed in plaintext envelopes",
                    code: "INVALID_ENVELOPE_TYPE",
                },
                "worker",
            );
        }

        const publicKey = await retrieveActivePublicKey();
        if (!publicKey.ok) {
            return createPlaintextEnvelope(
                envelope.type,
                {
                    ok: false,
                    error: "Failed to retrieve an active public key",
                    code: "FAILED_TO_RETRIEVE_ACTIVE_PUBLIC_KEY",
                },
                "worker",
            );
        }

        return createPlaintextEnvelope(envelope.type, publicKey, "worker");
    }

    // NOTE: Here on out, we know that the envelope is an encrypted envelope and that we have a valid session key

    // Never log decrypted envelope payloads. Unlock/security requests contain
    // passwords and one-time secrets; credential responses contain vault data.
    console.debug(
        "[SW] Processing encrypted message:",
        MessageType[envelope.type],
    );

    // Process the message based on type
    const result = await processMessage(
        envelope.type,
        decryptedPayload,
        sender,
    );

    console.debug(
        "[SW] Processed encrypted message:",
        MessageType[envelope.type],
        typeof result === "object" && result !== null && "ok" in result
            ? { ok: result.ok }
            : undefined,
    );

    // Re-encrypt the response envelope
    return await createEncryptedResponseEnvelope(envelope, result, sessionKey);
}

/**
 * Processes a decrypted message payload and returns the response.
 */
async function processMessage(
    type: MessageType,
    payload: any,
    sender: chrome.runtime.MessageSender,
): Promise<any> {
    const writeKind = VAULT_WRITE_MESSAGE_TYPES[type];
    if (writeKind) {
        return vaultWriteCoordinator.run(writeKind, () =>
            processMessageUncoordinated(type, payload, sender),
        );
    }

    return processMessageUncoordinated(type, payload, sender);
}

const VAULT_WRITE_MESSAGE_TYPES: Partial<Record<MessageType, VaultWriteKind>> =
    {
        [MessageType.Unlock]: "vault.unlock",
        [MessageType.Lock]: "vault.lock",
        [MessageType.CreateCredential]: "credential.upsert",
        [MessageType.UpdateCredential]: "credential.upsert",
        [MessageType.AttachPasskey]: "credential.upsert",
        [MessageType.DeleteCredential]: "credential.delete",
        [MessageType.MoveCredential]: "credentials.move",
        [MessageType.CreateDirectory]: "directory.create",
        [MessageType.UpdateDirectory]: "directory.rename",
        [MessageType.DeleteDirectory]: "directory.delete",
        [MessageType.SyncUpdateItems]: "synchronization.apply",
        [MessageType.SyncSetLastSync]: "synchronization.apply",
        [MessageType.UpdateShareLinks]: "share.update",
        [MessageType.SaveShareSettings]: "share.settings",
        [MessageType.SaveBackupDestinations]: "backup.destinations",
        [MessageType.ReconfigureVaultSecurity]: "vault.security.reconfigure",
        [MessageType.RotateVaultRecoveryCode]: "vault.recovery.rotate",
    };

async function processMessageUncoordinated(
    type: MessageType,
    payload: any,
    sender: chrome.runtime.MessageSender,
): Promise<any> {
    try {
        if (type === MessageType.RegisterAutofillFrame) {
            return registerAutofillFrameBootstrap(payload, sender);
        }
        if (type === MessageType.ClaimAutofillFrame) {
            return claimAutofillFrameBootstrap(payload, sender);
        }

        switch (type) {
            case MessageType.Unlock: {
                if (!payload.index) {
                    return { ok: false, error: "METADATA_INDEX_NULL" };
                }
                if (
                    payload.protectionPhrase !== undefined &&
                    (typeof payload.protectionPhrase !== "string" ||
                        payload.protectionPhrase.length > 8_192)
                ) {
                    return {
                        ok: false,
                        error: "INVALID_PROTECTION_PHRASE",
                    };
                }

                const rec = await Storage.db.vaults.get(payload.index);
                if (!rec) {
                    return { ok: false, error: "METADATA_NOT_FOUND" };
                }

                const metadata =
                    Storage.VaultMetadata.deserializeMetadataBinary(
                        rec.data,
                        payload.index,
                    );

                const res = await metadata.decryptVault(
                    payload.form.Secret,
                    payload.form.Encryption,
                    payload.form.EncryptionKeyDerivationFunction,
                    payload.form.EncryptionConfig,
                    {
                        masterPassword: payload.form.Secret,
                        protectionPhrase:
                            typeof payload.protectionPhrase === "string"
                                ? payload.protectionPhrase
                                : undefined,
                        // The session store exports the DEK, so open it
                        // extractable instead of deriving it a second time.
                        extractableDek: true,
                    },
                );

                if (res.isErr()) {
                    return { ok: false, error: res.error };
                }

                const { vault, dek } = res.value;

                if (metadata.DBIndex == null) {
                    return { ok: false, error: "METADATA_INDEX_NULL" };
                }

                // Sign-in uses the seed as soon as the key has one, so drop a
                // seed that can't be saved.
                const account = vault.OnlineServices;
                if (
                    account?.PrivateKeyJWK &&
                    !hasMlDsaSeed(account.PrivateKeyJWK)
                ) {
                    const savedKey = account.PrivateKeyJWK;
                    account.PrivateKeyJWK = withMlDsaSeed(savedKey);
                    await metadata.save(vault, dek).catch(() => {
                        account.PrivateKeyJWK = savedKey;
                    });
                }

                await setSessionDEK(metadata.DBIndex, dek);
                await setVaultInSessionStorage(
                    metadata,
                    vault,
                    metadata.DBIndex,
                );
                allowOnlineServicesSessionEstablishment();
                void backupDestinations.ensureStarted();

                // Seed the Online Services session from the just-unlocked
                // vault so the SW has both the credentials AND a fresh JWT
                // before any tRPC call reaches the proxy-fetch interceptor.
                // Fire-and-forget keeps unlock latency unaffected; the
                // interceptor will await any in-flight establish via
                // `ensureFreshOnlineServicesSession`'s singleton.
                void ensureOnlineServicesSessionFromUnlockedVault()
                    .then((established) => {
                        if (!established && vault.OnlineServices) {
                            onlineServicesLog.warn(
                                "Online Services session bootstrap on unlock did not establish a session",
                            );
                        }
                    })
                    .catch((error) => {
                        onlineServicesLog.warn(
                            "Online Services session bootstrap on unlock failed",
                            error,
                        );
                    });

                return { ok: true };
            }

            case MessageType.Lock: {
                await backupDestinations.flushBeforeLock();
                // The OS session is tied to the unlocked vault's identity.
                // Its bearer is captured and local auth is invalidated before
                // remote revocation; then all vault material is removed.
                await clearOnlineServicesSessionInSW();
                await clearSessionStorage();

                return { ok: true };
            }

            case MessageType.GetState: {
                // TODO: await ensureOffscreenDocument();
                const meta = await getVaultMetadataFromSessionStorage();

                if (!meta) {
                    return { unlocked: false, metadata: null };
                }

                return {
                    unlocked: true,
                    metadata: {
                        id: meta.DBIndex,
                        name: meta.Name,
                    },
                };
            }

            case MessageType.GetCredentials: {
                const vault = await getVaultForReading();

                if (!vault) {
                    return {
                        ok: false,
                        credentials: [],
                        error: "VAULT_NOT_UNLOCKED",
                    };
                }

                const list: LiteCredential[] = (vault?.Credentials ?? [])
                    .filter((c) => !c.Deleted)
                    .map((credential) =>
                        toSearchableLiteCredential(credential),
                    );
                return { ok: true, credentials: list };
            }

            case MessageType.GetCredential: {
                const vault = await getVaultForReading();

                if (!vault) {
                    return {
                        ok: false,
                        credential: null,
                        error: "VAULT_NOT_UNLOCKED",
                    };
                }

                const cred = (vault?.Credentials ?? []).find(
                    (c) => c.ID === payload.id,
                );
                if (!cred) {
                    return { ok: false, credential: null, error: "NOT_FOUND" };
                }
                return { ok: true, credential: cred };
            }

            case MessageType.CreateCredential: {
                const vault = await getVaultFromSessionStorage();
                const metadata = await getVaultMetadataFromSessionStorage();
                const dek = await getVaultDEKFromSessionStorage();

                if (!vault || !metadata || !dek) {
                    return {
                        ok: false,
                        credential: null,
                        error: "VAULT_NOT_UNLOCKED",
                    };
                }

                const data = await Vault.createCredential(payload.form);
                vault.Credentials.push(data);

                // TODO: Remove the unnecessary object assignment when we clean up the storage layer
                const metadataInstance = Object.assign(
                    new Storage.VaultMetadata(),
                    metadata,
                );

                console.log(
                    metadata.Blob?.Envelope?.Slots.map((s) => ({
                        isUint8: s.WrappedDEK instanceof Uint8Array,
                        ctor: s.WrappedDEK?.constructor?.name,
                        len: s.WrappedDEK?.length,
                    })),
                );

                await metadataInstance.save(vault, dek);

                await setVaultInSessionStorage(
                    metadataInstance,
                    vault,
                    metadata.DBIndex!,
                );

                const lightCredential: LiteCredential = toLiteCredential(data);

                return { ok: true, credential: lightCredential };
            }

            case MessageType.UpdateCredential: {
                const vault = await getVaultFromSessionStorage();
                const metadata = await getVaultMetadataFromSessionStorage();
                const dek = await getVaultDEKFromSessionStorage();

                if (!vault || !metadata || !dek) {
                    return {
                        ok: false,
                        credential: null,
                        error: "VAULT_NOT_UNLOCKED",
                    };
                }

                const existingIndex = vault.Credentials.findIndex(
                    (c) => c.ID === payload.id,
                );

                if (existingIndex === -1) {
                    return { ok: false, credential: null, error: "NOT_FOUND" };
                }

                const existing = vault.Credentials[existingIndex];
                const data = await Vault.updateCredentialFromForm(
                    existing,
                    payload.form,
                );
                vault.Credentials[existingIndex] = data;

                // TODO: Remove the unnecessary object assignment when we clean up the storage layer
                const metadataInstance = Object.assign(
                    new Storage.VaultMetadata(),
                    metadata,
                );
                await metadataInstance.save(vault, dek);

                await setVaultInSessionStorage(
                    metadataInstance,
                    vault,
                    metadata.DBIndex!,
                );

                return { ok: true };
            }

            case MessageType.AttachPasskey: {
                const request = payload as AttachPasskeyRequest | undefined;
                if (
                    !request ||
                    typeof request.credentialId !== "string" ||
                    !request.passkey
                ) {
                    return { ok: false, error: "INVALID_PAYLOAD" };
                }

                const vault = await getVaultFromSessionStorage();
                const metadata = await getVaultMetadataFromSessionStorage();
                const dek = await getVaultDEKFromSessionStorage();
                if (!vault || !metadata || !dek) {
                    return { ok: false, error: "VAULT_NOT_UNLOCKED" };
                }

                const existingIndex = vault.Credentials.findIndex(
                    (credential) =>
                        credential.ID === request.credentialId &&
                        !credential.Deleted,
                );
                if (existingIndex === -1) {
                    return { ok: false, error: "NOT_FOUND" };
                }

                const existing = vault.Credentials[existingIndex];
                if (existing.Type !== VaultUtilTypes.ItemType.Credentials) {
                    return { ok: false, error: "NOT_A_LOGIN_CREDENTIAL" };
                }
                if (existing.Passkey) {
                    return { ok: false, error: "PASSKEY_ALREADY_ATTACHED" };
                }

                const parsedForm = Vault.CredentialFormSchema.safeParse({
                    ID: existing.ID,
                    Type: existing.Type,
                    DirectoryID: existing.DirectoryID,
                    Name: existing.Name,
                    Username: existing.Username,
                    Password: existing.Password,
                    TOTP: existing.TOTP ?? null,
                    Tags: existing.Tags ?? "",
                    URL: existing.URL,
                    URLMatchMode:
                        existing.URLMatchMode ??
                        VaultUtilTypes.CredentialURLMatchMode.ExactHost,
                    AdditionalURLs: existing.AdditionalURLs ?? [],
                    Passkey: request.passkey,
                    Notes: existing.Notes,
                    CustomFields: existing.CustomFields ?? [],
                });
                if (!parsedForm.success) {
                    return { ok: false, error: "INVALID_PASSKEY" };
                }

                const updated = await Vault.updateCredentialFromForm(
                    existing,
                    parsedForm.data,
                );
                vault.Credentials[existingIndex] = updated;

                const metadataInstance = Object.assign(
                    new Storage.VaultMetadata(),
                    metadata,
                );
                await metadataInstance.save(vault, dek);
                await setVaultInSessionStorage(
                    metadataInstance,
                    vault,
                    metadata.DBIndex!,
                );

                return { ok: true, credential: toLiteCredential(updated) };
            }

            case MessageType.DeleteCredential: {
                const vault = await getVaultFromSessionStorage();
                const metadata = await getVaultMetadataFromSessionStorage();
                const dek = await getVaultDEKFromSessionStorage();

                if (!vault || !metadata || !dek) {
                    return { ok: false, error: "VAULT_NOT_UNLOCKED" };
                }

                const index = vault.Credentials.findIndex(
                    (c) => c.ID === payload.id,
                );

                if (index === -1) {
                    return { ok: false, error: "NOT_FOUND" };
                }

                const credListResult = await Vault.deleteCredential(
                    vault.Credentials,
                    payload.id,
                );
                if (credListResult.isErr()) {
                    return { ok: false, error: credListResult.error };
                }
                vault.Credentials = [...credListResult.value];

                // TODO: Remove the unnecessary object assignment when we clean up the storage layer
                const metadataInstance = Object.assign(
                    new Storage.VaultMetadata(),
                    metadata,
                );
                await metadataInstance.save(vault, dek);

                await setVaultInSessionStorage(
                    metadataInstance,
                    vault,
                    metadata.DBIndex!,
                );

                return { ok: true };
            }

            case MessageType.CreateDirectory: {
                if (!payload || typeof payload.name !== "string") {
                    return { ok: false, error: "INVALID_DIRECTORY_PAYLOAD" };
                }
                const vault = await getVaultFromSessionStorage();
                const metadata = await getVaultMetadataFromSessionStorage();
                const dek = await getVaultDEKFromSessionStorage();

                if (!vault || !metadata || !dek) {
                    return { ok: false, error: "VAULT_NOT_UNLOCKED" };
                }

                const directory = await Vault.createDirectory(
                    vault.Directories,
                    { ID: null, Name: payload.name },
                );
                const metadataInstance = Object.assign(
                    new Storage.VaultMetadata(),
                    metadata,
                );
                await metadataInstance.save(vault, dek);
                await setVaultInSessionStorage(
                    metadataInstance,
                    vault,
                    metadata.DBIndex!,
                );

                return { ok: true, directory };
            }

            case MessageType.UpdateDirectory: {
                if (
                    !payload ||
                    typeof payload.id !== "string" ||
                    typeof payload.name !== "string"
                ) {
                    return { ok: false, error: "INVALID_DIRECTORY_PAYLOAD" };
                }
                const vault = await getVaultFromSessionStorage();
                const metadata = await getVaultMetadataFromSessionStorage();
                const dek = await getVaultDEKFromSessionStorage();

                if (!vault || !metadata || !dek) {
                    return { ok: false, error: "VAULT_NOT_UNLOCKED" };
                }

                const directory = await Vault.updateDirectory(
                    vault.Directories,
                    payload.id,
                    { Name: payload.name },
                );
                const metadataInstance = Object.assign(
                    new Storage.VaultMetadata(),
                    metadata,
                );
                await metadataInstance.save(vault, dek);
                await setVaultInSessionStorage(
                    metadataInstance,
                    vault,
                    metadata.DBIndex!,
                );

                return { ok: true, directory };
            }

            case MessageType.DeleteDirectory: {
                if (!payload || typeof payload.id !== "string") {
                    return { ok: false, error: "INVALID_DIRECTORY_PAYLOAD" };
                }
                const vault = await getVaultFromSessionStorage();
                const metadata = await getVaultMetadataFromSessionStorage();
                const dek = await getVaultDEKFromSessionStorage();

                if (!vault || !metadata || !dek) {
                    return { ok: false, error: "VAULT_NOT_UNLOCKED" };
                }

                const result = await Vault.deleteDirectory(
                    vault.Directories,
                    vault.Credentials,
                    payload.id,
                );
                const metadataInstance = Object.assign(
                    new Storage.VaultMetadata(),
                    metadata,
                );
                await metadataInstance.save(vault, dek);
                await setVaultInSessionStorage(
                    metadataInstance,
                    vault,
                    metadata.DBIndex!,
                );

                return { ok: true, ...result };
            }

            case MessageType.MoveCredential: {
                if (
                    !payload ||
                    typeof payload.id !== "string" ||
                    typeof payload.directoryId !== "string"
                ) {
                    return { ok: false, error: "INVALID_MOVE_PAYLOAD" };
                }
                const vault = await getVaultFromSessionStorage();
                const metadata = await getVaultMetadataFromSessionStorage();
                const dek = await getVaultDEKFromSessionStorage();

                if (!vault || !metadata || !dek) {
                    return { ok: false, error: "VAULT_NOT_UNLOCKED" };
                }

                const found = vault.Credentials.some(
                    (c) => c.ID === payload.id && !c.Deleted,
                );
                if (!found) return { ok: false, error: "NOT_FOUND" };

                await Vault.moveCredentialsToDirectory(
                    vault.Credentials,
                    [payload.id],
                    payload.directoryId,
                    vault.Directories,
                );
                const metadataInstance = Object.assign(
                    new Storage.VaultMetadata(),
                    metadata,
                );
                await metadataInstance.save(vault, dek);
                await setVaultInSessionStorage(
                    metadataInstance,
                    vault,
                    metadata.DBIndex!,
                );

                return { ok: true };
            }

            case MessageType.GetLinkedDevices: {
                const vault = await getVaultForReading();

                if (!vault) {
                    return {
                        ok: false,
                        devices: [],
                        error: "VAULT_NOT_UNLOCKED",
                    };
                }

                if (!vault.LinkedDevices) {
                    return {
                        ok: false,
                        devices: [],
                        error: "NO_SYNCHRONIZATION_CONFIGURATION",
                    };
                }

                return { ok: true, devices: vault.LinkedDevices.Devices };
            }

            case MessageType.GetDirectories: {
                const vault = await getVaultForReading();
                return vault
                    ? {
                          ok: true,
                          directories: vault.Directories.filter(
                              (directory) => !directory.Deleted,
                          ),
                      }
                    : {
                          ok: false,
                          directories: [],
                          error: "VAULT_NOT_UNLOCKED",
                      };
            }
            case MessageType.SyncGetItems: {
                const vault = await getVaultFromSessionStorage();
                if (!vault) {
                    return {
                        ok: false,
                        credentials: [],
                        directories: [],
                        error: "VAULT_NOT_UNLOCKED",
                    };
                }

                const credentialIDs = new Set(
                    payload.items
                        .filter(
                            (item: VaultUtilTypes.SyncItemReference) =>
                                item.Type ===
                                VaultUtilTypes.SyncItemType.CredentialItem,
                        )
                        .map(
                            (item: VaultUtilTypes.SyncItemReference) => item.ID,
                        ),
                );
                const directoryIDs = new Set(
                    payload.items
                        .filter(
                            (item: VaultUtilTypes.SyncItemReference) =>
                                item.Type ===
                                VaultUtilTypes.SyncItemType.DirectoryItem,
                        )
                        .map(
                            (item: VaultUtilTypes.SyncItemReference) => item.ID,
                        ),
                );
                const credentials = vault.Credentials.filter((credential) =>
                    credentialIDs.has(credential.ID),
                );
                const directories = vault.Directories.filter((directory) =>
                    directoryIDs.has(directory.ID),
                );
                const shareLinkIDs = new Set(
                    payload.items
                        .filter(
                            (item: VaultUtilTypes.SyncItemReference) =>
                                item.Type ===
                                VaultUtilTypes.SyncItemType.ShareLinkItem,
                        )
                        .map(
                            (item: VaultUtilTypes.SyncItemReference) => item.ID,
                        ),
                );
                const shareLinks = (vault.ShareLinks ?? []).filter(
                    (shareLink) => shareLinkIDs.has(shareLink.ID),
                );
                const connectedAgentIDs = new Set(
                    payload.items
                        .filter(
                            (item: VaultUtilTypes.SyncItemReference) =>
                                item.Type ===
                                VaultUtilTypes.SyncItemType.ConnectedAgentItem,
                        )
                        .map(
                            (item: VaultUtilTypes.SyncItemReference) => item.ID,
                        ),
                );
                const connectedAgents = connectedAgentsToTransport(
                    (vault.ConnectedAgents ?? []).filter((agent) =>
                        connectedAgentIDs.has(agent.ID),
                    ),
                );
                const backupDestinationIDs = new Set(
                    payload.items
                        .filter(
                            (item: VaultUtilTypes.SyncItemReference) =>
                                item.Type ===
                                VaultUtilTypes.SyncItemType
                                    .BackupDestinationItem,
                        )
                        .map(
                            (item: VaultUtilTypes.SyncItemReference) => item.ID,
                        ),
                );
                return {
                    ok: true,
                    credentials,
                    directories,
                    shareLinks,
                    connectedAgents,
                    backupDestinations: (vault.BackupDestinations ?? []).filter(
                        (destination) =>
                            backupDestinationIDs.has(destination.ID),
                    ),
                };
            }
            case MessageType.SyncGetVersionVectors: {
                const vault = await getVaultFromSessionStorage();
                if (!vault) {
                    return {
                        ok: false,
                        credentialVersionVectors: [],
                        directoryVersionVectors: [],
                        shareLinkVersionVectors: [],
                        connectedAgentVersionVectors: [],
                        backupDestinationVersionVectors: [],
                        error: "VAULT_NOT_UNLOCKED",
                    };
                }

                const credentialVersionVectors = vault.Credentials.map((c) => ({
                    ID: c.ID,
                    Hash: c.Hash ?? "",
                    Version: c.Version,
                    DateModifiedTimestamp: c.DateModifiedTimestamp,
                    Deleted: c.Deleted,
                }));
                const directoryVersionVectors = vault.Directories.map(
                    (directory) => ({
                        ID: directory.ID,
                        Hash: directory.Hash ?? "",
                        Version: directory.Version,
                        DateModifiedTimestamp: directory.DateModifiedTimestamp,
                        Deleted: directory.Deleted,
                    }),
                );

                return {
                    ok: true,
                    credentialVersionVectors,
                    directoryVersionVectors,
                    shareLinkVersionVectors: getSyncVersionVectors(
                        vault.ShareLinks ?? [],
                    ),
                    connectedAgentVersionVectors: getSyncVersionVectors(
                        vault.ConnectedAgents ?? [],
                    ),
                    backupDestinationVersionVectors: getSyncVersionVectors(
                        vault.BackupDestinations ?? [],
                    ),
                };
            }
            case MessageType.SyncGetConfiguration: {
                const vault = await getVaultForReading();
                if (!vault) {
                    return {
                        ok: false,
                        configuration: null,
                        error: "VAULT_NOT_UNLOCKED",
                    };
                }
                return { ok: true, config: vault.LinkedDevices };
            }
            case MessageType.SyncUpdateItems: {
                const vault = await getVaultFromSessionStorage();
                const metadata = await getVaultMetadataFromSessionStorage();
                const dek = await getVaultDEKFromSessionStorage();

                if (!vault || !metadata || !dek) {
                    return { ok: false, error: "VAULT_NOT_UNLOCKED" };
                }

                for (const directory of payload.directories) {
                    const existingIndex = vault.Directories.findIndex(
                        (entry) => entry.ID === directory.ID,
                    );
                    const existing = vault.Directories[existingIndex];
                    if (
                        !Vault.shouldAcceptVersionedRecord(existing, directory)
                    ) {
                        continue;
                    }
                    if (existingIndex === -1) vault.Directories.push(directory);
                    else vault.Directories[existingIndex] = directory;
                }

                const deletedDirectoryIDs = new Set(
                    vault.Directories.filter(
                        (directory) => directory.Deleted,
                    ).map((directory) => directory.ID),
                );
                for (const existing of vault.Credentials) {
                    if (
                        existing.Deleted ||
                        !deletedDirectoryIDs.has(existing.DirectoryID)
                    ) {
                        continue;
                    }
                    existing.Deleted = true;
                    existing.Name = "Unnamed item";
                    existing.Username = "";
                    existing.Password = "";
                    existing.TOTP = undefined;
                    existing.Tags = "";
                    existing.URL = "";
                    existing.URLMatchMode =
                        VaultUtilTypes.CredentialURLMatchMode.ExactHost;
                    existing.Notes = "";
                    existing.AdditionalURLs = [];
                    existing.CustomFields = [];
                    existing.Version += 1;
                    existing.Hash = await Vault.hashCredential(
                        Object.assign(new Vault.VaultCredential(), existing),
                    );
                }

                for (const credential of payload.credentials) {
                    const existingIndex = vault.Credentials.findIndex(
                        (entry) => entry.ID === credential.ID,
                    );
                    const existing = vault.Credentials[existingIndex];
                    if (
                        !Vault.shouldAcceptVersionedRecord(existing, credential)
                    ) {
                        continue;
                    }
                    const directory = credential.DirectoryID
                        ? vault.Directories.find(
                              (entry) => entry.ID === credential.DirectoryID,
                          )
                        : undefined;
                    if (
                        credential.DirectoryID &&
                        (!directory || directory.Deleted)
                    ) {
                        credential.Deleted = true;
                        credential.Name = "Unnamed item";
                        credential.Username = "";
                        credential.Password = "";
                        credential.TOTP = undefined;
                        credential.Tags = "";
                        credential.URL = "";
                        credential.URLMatchMode =
                            VaultUtilTypes.CredentialURLMatchMode.ExactHost;
                        credential.Notes = "";
                        credential.AdditionalURLs = [];
                        credential.CustomFields = [];
                        credential.Hash = await Vault.hashCredential(
                            Object.assign(
                                new Vault.VaultCredential(),
                                credential,
                            ),
                        );
                    }
                    if (existingIndex !== -1) {
                        vault.Credentials[existingIndex] = credential;
                    } else {
                        vault.Credentials.push(credential);
                    }
                }

                vault.ShareLinks = mergeReceivedShareLinks(
                    vault.ShareLinks ?? [],
                    payload.shareLinks ?? [],
                );
                vault.ConnectedAgents = mergeReceivedConnectedAgents(
                    vault.ConnectedAgents ?? [],
                    connectedAgentsFromTransport(payload.connectedAgents),
                );
                vault.BackupDestinations = mergeReceivedBackupDestinations(
                    vault.BackupDestinations ?? [],
                    parseSyncedBackupDestinations(payload.backupDestinations),
                );

                // TODO: Remove the unnecessary object assignment when we clean up the storage layer
                const metadataInstance = Object.assign(
                    new Storage.VaultMetadata(),
                    metadata,
                );
                await metadataInstance.save(vault, dek);

                await setVaultInSessionStorage(
                    metadataInstance,
                    vault,
                    metadata.DBIndex!,
                );

                return { ok: true };
            }

            case MessageType.SyncSetLastSync: {
                const vault = await getVaultFromSessionStorage();
                const metadata = await getVaultMetadataFromSessionStorage();
                const dek = await getVaultDEKFromSessionStorage();

                if (!vault || !metadata || !dek) {
                    return { ok: false, error: "VAULT_NOT_UNLOCKED" };
                }

                if (
                    !payload ||
                    typeof payload.deviceId !== "string" ||
                    typeof payload.timestamp !== "string"
                ) {
                    return { ok: false, error: "INVALID_LAST_SYNC_PAYLOAD" };
                }

                const device = vault.LinkedDevices?.Devices?.find(
                    (entry) => entry.ID === payload.deviceId,
                );
                if (!device) {
                    return { ok: false, error: "DEVICE_NOT_FOUND" };
                }

                device.LastSync = payload.timestamp;

                // TODO: Remove the unnecessary object assignment when we clean up the storage layer
                const metadataInstance = Object.assign(
                    new Storage.VaultMetadata(),
                    metadata,
                );
                await metadataInstance.save(vault, dek);

                await setVaultInSessionStorage(
                    metadataInstance,
                    vault,
                    metadata.DBIndex!,
                );

                return { ok: true };
            }

            case MessageType.ProxyFetch: {
                // Forward to the request-auth-interceptor, which owns the
                // logic that decides if/which Authorization header to attach.
                const response = await handleProxyFetch(payload);
                return response;
            }

            case MessageType.OnlineServicesEstablish: {
                if (
                    !payload ||
                    typeof payload.deviceId !== "string" ||
                    typeof payload.privateKeyJWK !== "string"
                ) {
                    return {
                        ok: false,
                        error: "INVALID_ESTABLISH_PAYLOAD",
                    };
                }
                allowOnlineServicesSessionEstablishment();
                const result = await establishOnlineServicesSession({
                    deviceId: payload.deviceId,
                    privateKeyJWK: payload.privateKeyJWK,
                });
                return result;
            }

            case MessageType.OnlineServicesClear: {
                await clearOnlineServicesSessionInSW();
                return { ok: true };
            }

            case MessageType.OnlineServicesEnsureFresh: {
                const ok = await ensureFreshOnlineServicesSession();
                return { ok };
            }

            case MessageType.OnlineServicesForceReauthenticate: {
                const ok = await forceOnlineServicesSessionReauthentication();
                return { ok };
            }

            case MessageType.GetCredentialsForOrigin: {
                const vault = await getVaultForReading();
                const requestOrigin = getAutofillRequestOrigin(sender);
                if (!requestOrigin) {
                    return { ok: false, error: "REQUEST_ORIGIN_UNAVAILABLE" };
                }
                return await handleGetCredentialsForOrigin(
                    vault,
                    requestOrigin,
                );
            }

            case MessageType.BeginPasskeyAssertion: {
                const vault = await getVaultFromSessionStorage();
                const metadata = await getVaultMetadataFromSessionStorage();
                const requestOrigin = getAutofillRequestOrigin(sender);
                if (!requestOrigin) {
                    return { ok: false, error: "REQUEST_ORIGIN_UNAVAILABLE" };
                }
                const result = await beginPasskeyAssertion(
                    payload,
                    vault,
                    metadata?.DBIndex,
                    requestOrigin,
                    sender,
                );
                if (result.ok && result.ceremonyId) {
                    void handleOpenPopup();
                }
                return result;
            }

            case MessageType.CompletePasskeyAssertion: {
                const vault = await getVaultFromSessionStorage();
                const metadata = await getVaultMetadataFromSessionStorage();
                return completePasskeyAssertion(payload, vault, metadata);
            }

            case MessageType.CancelPasskeyAssertion:
                return cancelPasskeyAssertion(payload, sender);

            case MessageType.GetPendingPasskeyAssertion: {
                const vault = await getVaultFromSessionStorage();
                return getPendingPasskeyAssertion(vault);
            }

            case MessageType.ConsumePasskeyAssertionResult: {
                const requestOrigin = getAutofillRequestOrigin(sender);
                if (!requestOrigin) {
                    return { ok: false, error: "REQUEST_ORIGIN_UNAVAILABLE" };
                }
                return consumePasskeyAssertionResult(
                    payload,
                    await getActiveVaultDbIndex(),
                    requestOrigin,
                    sender,
                );
            }

            case MessageType.DeclinePasskeyAssertion:
                return declinePasskeyAssertion(payload);

            case MessageType.GetActivePageOrigin: {
                return {
                    ok: true,
                    context: await getActivePageOrigin(),
                };
            }

            case MessageType.GetCredentialSecret: {
                const vault = await getVaultForReading();
                const requestOrigin = getAutofillRequestOrigin(sender);
                if (!requestOrigin) {
                    return { ok: false, error: "REQUEST_ORIGIN_UNAVAILABLE" };
                }
                return await handleGetCredentialSecret(
                    payload,
                    vault,
                    requestOrigin,
                );
            }

            case MessageType.GenerateTOTP: {
                const vault = await getVaultFromSessionStorage();
                const requestOrigin = getAutofillRequestOrigin(sender);
                if (!requestOrigin) {
                    return { ok: false, error: "REQUEST_ORIGIN_UNAVAILABLE" };
                }
                return await handleGenerateTOTP(payload, vault, requestOrigin);
            }

            case MessageType.SaveCredentialPrompt: {
                return await handleSaveCredentialPrompt(payload, sender);
            }

            case MessageType.GetPendingSavePrompt: {
                return await handleGetPendingSavePrompt(sender);
            }

            case MessageType.ConsumePendingSavePrompt: {
                return await handleConsumePendingSavePrompt(payload, sender);
            }

            case MessageType.GetCredentialDraft: {
                const vault = await getVaultForReading();
                const dbIndex = vault ? await getActiveVaultDbIndex() : null;
                if (!vault || dbIndex == null) {
                    return { ok: true, draft: null };
                }
                const draft = await getCredentialDraft();
                if (!draft) return { ok: true, draft: null };
                if (
                    !validateCredentialDraftAgainstVault(draft, vault, dbIndex)
                ) {
                    // Stale (edited credential deleted/version-changed, or the
                    // draft belongs to a different vault): drop it so the popup
                    // is not re-presented with data it cannot apply.
                    await clearCredentialDraft();
                    return { ok: true, draft: null };
                }
                return { ok: true, draft };
            }

            case MessageType.SaveCredentialDraft: {
                const validation = validateSaveCredentialDraftRequest(payload);
                if (!validation.ok) {
                    return { ok: false, error: validation.error };
                }
                const vault = await getVaultFromSessionStorage();
                const dbIndex = vault ? await getActiveVaultDbIndex() : null;
                if (!vault || dbIndex == null) {
                    return { ok: false, error: "VAULT_LOCKED" };
                }
                let credentialVersion: number | null = null;
                if (validation.request.mode === "edit") {
                    const id = validation.request.credentialId;
                    if (!id)
                        return {
                            ok: false,
                            error: "DRAFT_CREDENTIAL_ID_REQUIRED",
                        };
                    const credential = vault.Credentials.find(
                        (c) => c.ID === id,
                    );
                    if (!credential || credential.Deleted) {
                        return {
                            ok: false,
                            error: "DRAFT_CREDENTIAL_NOT_FOUND",
                        };
                    }
                    credentialVersion = credential.Version;
                }
                await setCredentialDraft({
                    vaultDbIndex: dbIndex,
                    mode: validation.request.mode,
                    credentialId:
                        validation.request.mode === "edit"
                            ? validation.request.credentialId!
                            : null,
                    credentialVersion,
                    form: normalizeDraftForm(
                        validation.request.form,
                        validation.request.mode,
                        validation.request.mode === "edit"
                            ? validation.request.credentialId!
                            : null,
                    ),
                    stashedAt: Date.now(),
                    ...(validation.request.sshKeySource
                        ? { sshKeySource: validation.request.sshKeySource }
                        : {}),
                });
                return { ok: true };
            }

            case MessageType.ClearCredentialDraft: {
                await clearCredentialDraft();
                return { ok: true };
            }

            // Logs hold device and vault IDs, so only while unlocked. The
            // viewer polls every second: check the index, not the whole vault.
            case MessageType.GetLogs: {
                if ((await getActiveVaultDbIndex()) == null) {
                    return { ok: false, error: "VAULT_NOT_UNLOCKED" };
                }
                return readWorkerLogs(payload);
            }

            case MessageType.ClearLogs: {
                if ((await getActiveVaultDbIndex()) == null) {
                    return { ok: false, error: "VAULT_NOT_UNLOCKED" };
                }
                vaultLogger.clearAll();
                return { ok: true };
            }

            case MessageType.OpenPopup: {
                await recordPageOrigin(sender);
                return await handleOpenPopup();
            }

            case MessageType.ReportPageOrigin: {
                const context = await recordPageOrigin(sender);
                return context
                    ? { ok: true }
                    : { ok: false, error: "PAGE_ORIGIN_UNAVAILABLE" };
            }

            case MessageType.CreateEncryptedBackup: {
                const request = parseCreateEncryptedBackupRequest(payload);
                if (!request) {
                    return { ok: false, error: "INVALID_BACKUP_REQUEST" };
                }
                return handleCreateEncryptedBackupRequest({
                    vault: await getVaultFromSessionStorage(),
                    blob: (await getVaultMetadataFromSessionStorage())?.Blob,
                    dek: await getVaultDEKFromSessionStorage(),
                    store: createChromeLocalBackupReceiptStore(),
                    blobs: backupBlobStore,
                    recordLocalReceipt: request.recordLocalReceipt,
                });
            }

            case MessageType.GetShareLinks: {
                const vault = await getVaultForReading();
                if (!vault) return { ok: false, error: "VAULT_NOT_UNLOCKED" };
                const session = await getOnlineServicesStateSnapshot();
                return {
                    ok: true,
                    shareLinks: vault.ShareLinks ?? [],
                    settings: vault.ShareSettings ?? null,
                    hasOnlineServicesSession: session.hasSession,
                    vaultDbIndex: await getActiveVaultDbIndex(),
                };
            }

            case MessageType.GetBackupDestinations: {
                const view = await backupDestinations.getView();
                return view
                    ? { ok: true, ...view }
                    : { ok: false, error: "VAULT_NOT_UNLOCKED" };
            }

            case MessageType.SaveBackupDestinations: {
                const vault = await getVaultFromSessionStorage();
                const metadata = await getVaultMetadataFromSessionStorage();
                const dek = await getVaultDEKFromSessionStorage();
                if (!vault || !metadata || !dek) {
                    return { ok: false, error: "VAULT_NOT_UNLOCKED" };
                }
                const change = parseBackupDestinationChangePayload(payload);
                if (!change) {
                    return { ok: false, error: "INVALID_BACKUP_DESTINATIONS" };
                }
                try {
                    vault.BackupDestinations = applyBackupDestinationChange(
                        vault.BackupDestinations ?? [],
                        change,
                    );
                } catch {
                    return { ok: false, error: "INVALID_BACKUP_DESTINATIONS" };
                }
                // Name this device's folder now, outside any later lock.
                const updated = withBackupDeviceIdentity(vault);
                const metadataInstance = Object.assign(
                    new Storage.VaultMetadata(),
                    metadata,
                );
                await metadataInstance.save(updated, dek);
                await setVaultInSessionStorage(
                    metadataInstance,
                    updated,
                    metadata.DBIndex!,
                );
                return { ok: true };
            }

            case MessageType.BackupDestinationNow: {
                const id = parseBackupDestinationNowPayload(payload);
                if (!id) return { ok: false, error: "INVALID_REQUEST" };
                try {
                    await backupDestinations.backupNow(id);
                    return { ok: true };
                } catch (error) {
                    return {
                        ok: false,
                        error:
                            error instanceof S3Error
                                ? error.message
                                : "The backup couldn't be created.",
                    };
                }
            }

            case MessageType.UpdateShareLinks:
            case MessageType.SaveShareSettings: {
                const vault = await getVaultFromSessionStorage();
                const metadata = await getVaultMetadataFromSessionStorage();
                const dek = await getVaultDEKFromSessionStorage();
                if (!vault || !metadata || !dek) {
                    return { ok: false, error: "VAULT_NOT_UNLOCKED" };
                }
                if (type === MessageType.UpdateShareLinks) {
                    const shareLinks = parseShareLinksPayload(payload);
                    if (!shareLinks) {
                        return { ok: false, error: "INVALID_SHARE_LINKS" };
                    }
                    vault.ShareLinks = mergeReceivedShareLinks(
                        vault.ShareLinks ?? [],
                        shareLinks,
                    );
                } else {
                    const settings = parseShareSettingsPayload(payload);
                    if (!settings) {
                        return { ok: false, error: "INVALID_SHARE_SETTINGS" };
                    }
                    vault.ShareSettings = settings;
                }
                const metadataInstance = Object.assign(
                    new Storage.VaultMetadata(),
                    metadata,
                );
                await metadataInstance.save(vault, dek);
                await setVaultInSessionStorage(
                    metadataInstance,
                    vault,
                    metadata.DBIndex!,
                );
                return { ok: true, shareLinks: vault.ShareLinks };
            }

            case MessageType.GetBackupContext: {
                const session = await getOnlineServicesStateSnapshot();
                return handleGetBackupContextRequest({
                    blob: (await getVaultMetadataFromSessionStorage())?.Blob,
                    dek: await getVaultDEKFromSessionStorage(),
                    hasOnlineServicesSession: session.hasSession,
                    store: createChromeLocalBackupReceiptStore(),
                });
            }

            case MessageType.GetVaultSecurity: {
                const metadata = await getVaultMetadataFromSessionStorage();
                const envelope = metadata?.Blob?.Envelope;
                if (!metadata || !envelope) {
                    return {
                        ok: false,
                        error: "VAULT_NOT_UNLOCKED",
                    } satisfies VaultSecurityStateResponse;
                }
                return {
                    ok: true,
                    additionalKeyProtectionKind: envelope.PrimaryProtectionKind,
                    kdf: {
                        memLimit:
                            metadata.Blob?.KDFConfigArgon2ID?.memLimit ??
                            KeyDerivationConfig_Argon2ID.DEFAULT_MEM_LIMIT,
                        opsLimit:
                            metadata.Blob?.KDFConfigArgon2ID?.opsLimit ??
                            KeyDerivationConfig_Argon2ID.DEFAULT_OPS_LIMIT,
                    },
                    webAuthnUnsupported:
                        envelope.PrimaryProtectionKind ===
                        VaultUtilTypes.AdditionalKeyProtectionKind.WEBAUTHN_PRF,
                    hasBackupDestinations:
                        visibleBackupDestinations(
                            (await getVaultFromSessionStorage())
                                ?.BackupDestinations ?? [],
                        ).length > 0,
                    latestBackupJobId: await getLatestSecurityBackupJobId(
                        envelope.VaultID,
                    ),
                } satisfies VaultSecurityStateResponse;
            }

            case MessageType.ReconfigureVaultSecurity:
            case MessageType.RotateVaultRecoveryCode: {
                const metadata = await getVaultMetadataFromSessionStorage();
                const vault = await getVaultFromSessionStorage();
                const vaultDbIndex = await getActiveVaultDbIndex();
                if (!metadata || !vault || vaultDbIndex == null) {
                    return {
                        ok: false,
                        error: "VAULT_NOT_UNLOCKED",
                    } satisfies VaultSecurityMutationResponse;
                }

                const metadataInstance = Object.assign(
                    new Storage.VaultMetadata(),
                    metadata,
                    { DBIndex: vaultDbIndex },
                );
                let sessionMasterPassword: string;
                let currentProtectionPhrase: string | undefined;
                let deleteOlderManagedBackups: boolean;
                let deleteOlderDestinationBackups: boolean;
                let mutation: Awaited<
                    ReturnType<typeof reconfigureExtensionVaultSecurity>
                >;
                if (type === MessageType.ReconfigureVaultSecurity) {
                    const request =
                        parseReconfigureVaultSecurityRequest(payload);
                    if (!request.ok) {
                        return {
                            ok: false,
                            error: request.error,
                        } satisfies VaultSecurityMutationResponse;
                    }
                    mutation = await reconfigureExtensionVaultSecurity(
                        metadataInstance,
                        request.value,
                    );
                    sessionMasterPassword =
                        request.value.newMasterPassword ??
                        request.value.currentMasterPassword;
                    currentProtectionPhrase =
                        request.value.currentProtectionPhrase;
                    deleteOlderManagedBackups =
                        request.value.deleteOlderManagedBackups;
                    deleteOlderDestinationBackups =
                        request.value.deleteOlderDestinationBackups;
                } else {
                    const request =
                        parseRotateVaultRecoveryCodeRequest(payload);
                    if (!request.ok) {
                        return {
                            ok: false,
                            error: request.error,
                        } satisfies VaultSecurityMutationResponse;
                    }
                    mutation = await rotateExtensionVaultRecoveryCode(
                        metadataInstance,
                        request.value,
                    );
                    sessionMasterPassword = request.value.currentMasterPassword;
                    currentProtectionPhrase =
                        request.value.currentProtectionPhrase;
                    deleteOlderManagedBackups =
                        request.value.deleteOlderManagedBackups;
                    deleteOlderDestinationBackups =
                        request.value.deleteOlderDestinationBackups;
                }
                if (!mutation.ok) {
                    return {
                        ok: false,
                        error: mutation.error,
                    } satisfies VaultSecurityMutationResponse;
                }

                let sessionContinued = true;
                try {
                    if (mutation.value.sessionDek) {
                        await setSessionDEKFromVaultMetadata(
                            vaultDbIndex,
                            metadataInstance,
                            {
                                masterPassword: sessionMasterPassword,
                                protectionPhrase:
                                    mutation.value.protectionPhrase ??
                                    currentProtectionPhrase,
                            },
                        );
                    }
                    await setVaultInSessionStorage(
                        metadataInstance,
                        vault,
                        vaultDbIndex,
                    );
                } catch {
                    sessionContinued = false;
                    await clearSessionStorage().catch(() => undefined);
                }

                if (sessionContinued) {
                    void backupDestinations
                        .replaceAfterSecurityChange(
                            deleteOlderDestinationBackups,
                        )
                        .catch(() => undefined);
                }

                let backupJobId: string | undefined;
                let backupError: string | undefined;
                const hasOnlineServicesBinding = Boolean(
                    vault.OnlineServices?.DeviceId &&
                    vault.OnlineServices.PrivateKeyJWK,
                );
                if (sessionContinued && hasOnlineServicesBinding) {
                    try {
                        backupJobId = await queueSecurityManagedBackup(
                            deleteOlderManagedBackups,
                            vault.OnlineServices!.DeviceId,
                            metadataInstance.Blob!.Envelope!.VaultID,
                        );
                    } catch {
                        backupError = "BACKUP_QUEUE_FAILED";
                    }
                } else if (!sessionContinued) {
                    backupError = "BACKUP_VAULT_UNAVAILABLE";
                }

                return {
                    ok: true,
                    dataKeyRotated: mutation.value.dataKeyRotated,
                    ...(mutation.value.recoveryCode
                        ? { recoveryCode: mutation.value.recoveryCode }
                        : {}),
                    ...(mutation.value.protectionPhrase
                        ? {
                              protectionPhrase: mutation.value.protectionPhrase,
                          }
                        : {}),
                    additionalKeyProtectionKind:
                        mutation.value.additionalKeyProtectionKind ??
                        metadataInstance.Blob?.Envelope
                            ?.PrimaryProtectionKind ??
                        VaultUtilTypes.AdditionalKeyProtectionKind.NONE,
                    deviceKeyProtectionCached:
                        mutation.value.deviceKeyProtectionCached,
                    sessionContinued,
                    ...(backupJobId ? { backupJobId } : {}),
                    ...(backupError ? { backupError } : {}),
                } satisfies VaultSecurityMutationResponse;
            }

            case MessageType.GetSecurityBackupJob: {
                if (
                    !payload ||
                    typeof payload !== "object" ||
                    typeof payload.id !== "string"
                ) {
                    return {
                        ok: false,
                        error: "INVALID_BACKUP_JOB_REQUEST",
                    } satisfies GetSecurityBackupJobResponse;
                }
                return {
                    ok: true,
                    job: await getSecurityBackupJob(payload.id),
                } satisfies GetSecurityBackupJobResponse;
            }

            default:
                return { ok: false, error: "UNKNOWN_ENCRYPTED_MESSAGE_TYPE" };
        }
    } catch (error) {
        generalLog.error(
            `Error processing encrypted message type "${MessageType[type]}"`,
            error,
        );
        return {
            ok: false,
            error: error instanceof Error ? error.message : "UNKNOWN_ERROR",
        };
    }
}

/**
 * Retrieves the active public key from the database.
 * @returns The active public key if successful, otherwise an error.
 */
async function retrieveActivePublicKey(): Promise<
    | {
          ok: boolean;
          keyId: string;
          curve: string;
          publicKeyJwk: JsonWebKey;
          createdAt: string;
      }
    | { ok: false; error: string }
> {
    try {
        const activeKey = await Storage.db.keyPairs
            .where("status")
            .equals("active")
            .first();

        if (!activeKey) {
            return { ok: false, error: "NO_ACTIVE_KEY" };
        }

        return {
            ok: true,
            keyId: activeKey.keyId,
            curve: "P-256",
            publicKeyJwk: activeKey.publicKeyJwk,
            createdAt: activeKey.createdAt,
        };
    } catch (error) {
        generalLog.error("Failed to retrieve active public key", error);
        return { ok: false, error: "FAILED_TO_RETRIEVE_ACTIVE_PUBLIC_KEY" };
    }
}

/**
 * Checks if key rotation is needed (30-day cadence) and performs rotation if necessary.
 */
async function checkAndRotateKeysIfNeeded(): Promise<void> {
    try {
        const activeKey = await Storage.db.keyPairs
            .where("status")
            .equals("active")
            .first();
        if (!activeKey) return;

        const keyAge = Date.now() - new Date(activeKey.createdAt).getTime();
        const thirtyDaysInMs = 30 * 24 * 60 * 60 * 1000;

        if (keyAge > thirtyDaysInMs) {
            console.debug("[SW] Active key is older than 30 days, rotating...");
            await rotateKeyPair();
        }
    } catch (error) {
        generalLog.error("Failed to check key rotation", error);
    }
}

/**
 * Ensures an active ECDH key pair exists for secure messaging.
 * Generates a new key pair if none exists.
 */
async function ensureActiveKeyPair(): Promise<void> {
    try {
        const existingActiveKey = await Storage.db.keyPairs
            .where("status")
            .equals("active")
            .first();
        if (existingActiveKey) {
            return; // Active key already exists
        }

        console.debug(
            "[SW] No active ECDH key pair found, generating new key pair...",
        );
        const keyPair = await generateECDHKeyPair();

        await Storage.db.keyPairs.add({
            keyId: keyPair.keyId,
            createdAt: keyPair.createdAt,
            status: "active",
            privateKey: keyPair.privateKey,
            publicKeyJwk: keyPair.publicKeyJwk,
        });

        console.debug(
            `[SW] Generated new ECDH key pair with ID: ${keyPair.keyId}`,
        );
    } catch (error) {
        generalLog.error("Failed to ensure active key pair", error);
        throw error;
    }
}

// chrome.storage.session stores JSON, which can't hold the Uint8Array keys in
// ConnectedAgents. They are kept as base64 protobuf and restored on read.
type SessionVault = Omit<VaultUtilTypes.Vault, "ConnectedAgents"> & {
    ConnectedAgents?: unknown;
};

// Reading the whole vault from chrome.storage.session takes tens of
// milliseconds, and opening the popup alone sends several requests that each
// need it. The worker keeps the last read until the vault changes.
let sessionVaultRead: Promise<SessionVault | null> | null = null;

chrome.storage.session.onChanged.addListener((changes) => {
    // Covers writers outside the worker, such as the e2e bootstrap page.
    if (UNLOCKED_VAULT_KEY in changes) sessionVaultRead = null;
});

/** The stored vault, frozen because every reader shares it. */
async function readSessionVault(): Promise<SessionVault | null> {
    const read = (sessionVaultRead ??= chrome.storage.session
        .get([UNLOCKED_VAULT_KEY])
        .then((items) => {
            const stored = items[UNLOCKED_VAULT_KEY] as
                | SessionVault
                | undefined;
            return stored ? deepFreeze(stored) : null;
        }));
    try {
        return await read;
    } catch (error) {
        if (sessionVaultRead === read) sessionVaultRead = null;
        throw error;
    }
}

function deepFreeze<T>(value: T): T {
    // Typed arrays with elements can't be frozen.
    if (
        value &&
        typeof value === "object" &&
        !ArrayBuffer.isView(value) &&
        !Object.isFrozen(value)
    ) {
        Object.freeze(value);
        for (const child of Object.values(value)) deepFreeze(child);
    }
    return value;
}

/** A copy of the unlocked vault that the caller may change. */
async function getVaultFromSessionStorage(): Promise<VaultUtilTypes.Vault | null> {
    const stored = await readSessionVault();
    if (!stored) return null;
    const copy = structuredClone(stored);
    return {
        ...copy,
        ConnectedAgents: connectedAgentsFromTransport(copy.ConnectedAgents),
    };
}

/**
 * The unlocked vault for handlers that only read it. Copying it costs a few
 * milliseconds per request, so readers share it, and it is frozen so that a
 * change throws instead of reaching the other readers.
 */
async function getVaultForReading(): Promise<VaultUtilTypes.Vault | null> {
    const stored = await readSessionVault();
    if (!stored) return null;
    return Object.freeze({
        ...stored,
        ConnectedAgents: connectedAgentsFromTransport(stored.ConnectedAgents),
    });
}

async function getVaultMetadataFromSessionStorage(): Promise<VaultUtilTypes.VaultMetadata | null> {
    const _metadata = await chrome.storage.session.get([
        UNLOCKED_VAULT_METADATA_KEY,
    ]);
    const encodedMetadata = _metadata[UNLOCKED_VAULT_METADATA_KEY];
    if (encodedMetadata == null) return null;
    const vaultDbIndex = await getActiveVaultDbIndex();
    return Storage.VaultMetadata.deserializeMetadataBinary(
        Uint8Array.fromBase64(encodedMetadata),
        vaultDbIndex ?? undefined,
    );
}

async function getActiveVaultDbIndex(): Promise<number | null> {
    const stored = await chrome.storage.session.get([
        ACTIVE_VAULT_DB_INDEX_KEY,
    ]);
    const idx = stored[ACTIVE_VAULT_DB_INDEX_KEY];
    return typeof idx === "number" ? idx : null;
}

async function getVaultDEKFromSessionStorage(): Promise<CryptoKey | null> {
    const vaultDbIndex = await getActiveVaultDbIndex();
    if (vaultDbIndex == null) return null;
    return getSessionDEK(vaultDbIndex);
}

async function setVaultInSessionStorage(
    metadata: VaultUtilTypes.VaultMetadata,
    vault: VaultUtilTypes.Vault,
    vaultDbIndex: number,
): Promise<void> {
    const encodedMetadata = VaultUtilTypes.VaultMetadata.encode(metadata)
        .finish()
        .toBase64();
    await chrome.storage.session.set({
        [UNLOCKED_VAULT_METADATA_KEY]: encodedMetadata,
        [UNLOCKED_VAULT_KEY]: {
            ...vault,
            ConnectedAgents: connectedAgentsToTransport(
                vault.ConnectedAgents ?? [],
            ),
        } satisfies SessionVault,
        [ACTIVE_VAULT_DB_INDEX_KEY]: vaultDbIndex,
    });
    // onChanged fires later, after reads that may follow this save.
    sessionVaultRead = null;
    backupDestinations.vaultSaved(vault, metadata);
}

async function clearSessionStorage(): Promise<void> {
    backupDestinations.stop();
    const idx = await getActiveVaultDbIndex();
    if (idx != null) {
        await clearSessionDEK(idx);
    }
    await clearAllVaultKeyMaterial();
    await backupBlobStore.clear();
    // updatePendingSaves() writes back what it read, so it can't run during this.
    await navigator.locks.request(PENDING_SAVE_KEY, () =>
        chrome.storage.session.clear(),
    );
    sessionVaultRead = null;
}

chrome.runtime.onMessage.addListener(
    (
        message: EncryptedEnvelope | PlaintextEnvelope,
        sender: chrome.runtime.MessageSender,
        sendResponse: (
            response: EncryptedEnvelope | PlaintextEnvelope | LegacyMessage,
        ) => void,
    ) => {
        void (async () => {
            try {
                // Check if this is an envelope-based message
                if (
                    isEncryptedEnvelope(message) ||
                    isPlaintextEnvelope(message)
                ) {
                    const responseEnvelope = await processEnvelope(
                        message,
                        sender,
                    );
                    sendResponse(responseEnvelope);
                    return;
                }

                // Legacy message handling (for backward compatibility during transition)
                // This can be removed once all clients use envelope-based messaging
                // Not the message itself: the viewer can export it.
                generalLog.warn(
                    "Received legacy message format, should migrate to envelope-based messaging",
                );
                sendResponse({
                    type: -1,
                    payload: { error: "LEGACY_MESSAGE_FORMAT_NOT_SUPPORTED" },
                });
            } catch (e) {
                generalLog.error("Message handling error", e);
                sendResponse({
                    type: -1,
                    payload: { error: "An unknown error occurred." },
                });
            }
        })();

        return true;
    },
);

// Ensure active key pair exists on service worker activation
chrome.runtime.onInstalled.addListener(async () => {
    console.debug(
        "[SW] Service worker installed/updated, ensuring active key pair...",
    );
    await ensureActiveKeyPair();
    // Also check if rotation is needed on install/update
    await checkAndRotateKeysIfNeeded();
    await chrome.storage.local.remove(LEGACY_EXT_LOGS_STORAGE_KEY);
});

// Also ensure key pair exists on startup
chrome.runtime.onStartup.addListener(async () => {
    console.debug("[SW] Service worker started, ensuring active key pair...");
    await ensureActiveKeyPair();
    // Check for key rotation on startup
    await checkAndRotateKeysIfNeeded();
});

// Invalidate site-specific popup context before a navigation can expose
// credentials for the page that used to occupy this tab. The new top-level
// content script records the destination origin once it starts.
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (changeInfo.status === "loading" || typeof changeInfo.url === "string") {
        void clearPageOrigin(tabId);
    }
});

chrome.tabs.onRemoved.addListener((tabId) => {
    void clearPageOrigin(tabId);
});

// Lock the vault after 30 minutes of inactivity or when the OS screen locks.
// A screen lock before the idle threshold goes active -> locked -> active
// and never reports "idle".
// Firefox never reports "locked", so only the idle timeout applies there.
chrome.idle.setDetectionInterval(60 * 30);
chrome.idle.onStateChanged.addListener(async (newState) => {
    if (newState === "idle" || newState === "locked") {
        console.debug("[SW] Vault locked due to inactivity");

        await vaultWriteCoordinator.run("vault.lock", async () => {
            await backupDestinations.flushBeforeLock();
            // Match explicit lock ordering: invalidate/capture Online Services,
            // revoke remotely, then remove every local session value.
            await clearOnlineServicesSessionInSW();
            await clearSessionStorage();
        });
    }
});
