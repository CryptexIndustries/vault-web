import type {
    CredentialURL,
    CredentialURLMatchMode,
    ItemType,
    PasskeyData,
    AdditionalKeyProtectionKind,
    Vault,
} from "@cryptex-industries/vault-core/proto";
import { type CredentialDraftFormSchemaType } from "@cryptex-industries/vault-core/vault-utils/vault";
import type { LogEntry } from "@/utils/logging";

export const UNLOCKED_VAULT_KEY = "UV";

// Session storage holds agent keys as base64 because JSON cannot store typed arrays.
export type SessionVault = Omit<Vault, "ConnectedAgents"> & {
    ConnectedAgents?: unknown;
};

export enum MessageType {
    GetState = 0,
    Unlock = 2,
    Lock = 3,
    GetCredentials = 4,
    GetCredential = 5,
    CreateCredential = 6,
    UpdateCredential = 7,
    DeleteCredential = 8,
    GetLinkedDevices = 9,
    GetPublicKey = 10,

    SyncGetItems = 11,
    SyncGetVersionVectors = 12,
    SyncGetConfiguration = 13,
    SyncUpdateItems = 14,

    /**
     * Proxied tRPC fetch from a UI context (popup/link page) to the SW.
     * The SW is solely responsible for attaching the Authorization header
     * and performing/refreshing the Online Services session. Body is the
     * raw fetch payload; SW returns the deserialized HTTP response shape.
     */
    ProxyFetch = 15,

    /**
     * Bootstraps an Online Services session in the SW using the device
     * credentials decrypted out of a link package. Used during the link
     * receive flow, before the vault has been persisted.
     */
    OnlineServicesEstablish = 16,

    /** Discards any cached Online Services session token in the SW. */
    OnlineServicesClear = 17,

    /** Refreshes or re-establishes the SW Online Services session. */
    OnlineServicesEnsureFresh = 18,

    /** Forces a full Online Services re-auth in the SW after UNAUTHORIZED. */
    OnlineServicesForceReauthenticate = 28,

    /**
     * Autofill: list credentials authorized for the sender-derived page URL.
     * Never returns secrets.
     */
    GetCredentialsForOrigin = 19,

    /**
     * Autofill: one-shot fetch of a credential's secret material
     * (username + password + optional TOTP secret). The SW does not cache
     * the response; the caller is expected to wipe the values immediately
     * after injecting them into the page.
     */
    GetCredentialSecret = 20,

    /**
     * Autofill: stash a "would you like to save this login?" prompt
     * payload in SW-owned session storage and surface a UI cue (badge +
     * best-effort `chrome.action.openPopup()`). The popup later reads the
     * payload through `GetPendingSavePrompt`.
     */
    SaveCredentialPrompt = 21,

    /** Autofill: popup reads a pending save-credential prompt (if any). */
    GetPendingSavePrompt = 22,

    /** Autofill: popup clears a pending save-credential prompt. */
    ConsumePendingSavePrompt = 23,

    /**
     * Autofill: content script asks the SW to open the action popup so
     * the user can unlock the vault. The SW invokes
     * `chrome.action.openPopup()` (best-effort; not all Chrome versions
     * honour it outside a user gesture).
     */
    OpenPopup = 24,

    /**
     * Autofill: compute a fresh TOTP code for a credential. Used by the
     * inline menu when the focused field is `one-time-code`.
     */
    GenerateTOTP = 25,

    /**
     * Autofill: content script registers an iframe bootstrap nonce with
     * the SW before loading an extension iframe on a host page.
     */
    RegisterAutofillFrame = 26,

    /**
     * Autofill: extension iframe claims its bootstrap nonce from the SW.
     * The host page can see the mount id in the iframe URL, but cannot
     * call this extension-only message to learn the secret nonce.
     */
    ClaimAutofillFrame = 27,
    GetDirectories = 29,

    /** Popup: read the sender-verified origin context for the active tab. */
    GetActivePageOrigin = 30,

    /** Content script: refresh its tab's sender-verified page origin. */
    ReportPageOrigin = 31,

    /**
     * Popup: record a completed synchronization with a linked device so the
     * persisted `LinkedDevice.LastSync` can feed the last-sync UI.
     */
    SyncSetLastSync = 32,

    /**
     * Popup: read the stashed in-flight credential form draft (if any).
     * The SW validates the draft against the live unlocked vault before
     * returning it and drops stale drafts (e.g. the edited credential was
     * deleted or its version changed via sync).
     */
    GetCredentialDraft = 33,

    /** Popup: stash/replace the in-flight credential form draft. */
    SaveCredentialDraft = 34,

    /** Popup: clear the stashed credential form draft. */
    ClearCredentialDraft = 35,

    /** Trusted save UI: attach newly generated passkey material to a login. */
    AttachPasskey = 36,

    /** Content script: discover vault passkeys eligible for a WebAuthn get. */
    BeginPasskeyAssertion = 37,

    /** Popup: verify the vault password and complete an assertion. */
    CompletePasskeyAssertion = 38,

    /** Content script: cancel a pending assertion ceremony. */
    CancelPasskeyAssertion = 39,

    /** Popup: read the assertion waiting for user confirmation. */
    GetPendingPasskeyAssertion = 40,

    /** Content script: check whether popup confirmation has finished. */
    ConsumePasskeyAssertionResult = 41,

    /** Popup: decline the assertion and return to the native authenticator. */
    DeclinePasskeyAssertion = 42,

    /** Popup: create a directory in the unlocked vault. */
    CreateDirectory = 43,

    /** Popup: rename a directory in the unlocked vault. */
    UpdateDirectory = 44,

    /** Popup: delete a directory and every credential it contains. */
    DeleteDirectory = 45,

    /**
     * Popup: serialize an encrypted `.cryx` backup from the unlocked vault.
     * The DEK never leaves the SW. Ciphertext is staged in IndexedDB; the
     * response carries a one-shot staging id, not backup bytes.
     */
    CreateEncryptedBackup = 46,

    /**
     * Popup: local backup receipt plus whether an Online Services session
     * exists. Does not return tokens or vault secrets.
     */
    GetBackupContext = 47,

    /** Popup: inspect envelope protection settings without exposing key data. */
    GetVaultSecurity = 48,

    /** Popup: change password/additional protection, optionally rotating the DEK. */
    ReconfigureVaultSecurity = 49,

    /** Popup: generate a recovery code, optionally rotating the DEK. */
    RotateVaultRecoveryCode = 50,

    /** Popup: read the separate managed-backup job spawned by a security change. */
    GetSecurityBackupJob = 51,

    /** Popup: read one-time share link records and the share server settings. */
    GetShareLinks = 52,

    /** Popup: merge updated share link records into the vault by version. */
    UpdateShareLinks = 53,

    /** Popup: save which share server this device uses. */
    SaveShareSettings = 54,

    /** Popup: backup destinations and this device's upload status for each. */
    GetBackupDestinations = 55,

    /** Popup: add, edit, pause or remove one backup destination. */
    SaveBackupDestinations = 56,

    /** Popup: upload to one backup destination now. */
    BackupDestinationNow = 57,

    /** Popup: the worker's in-memory logs, optionally only newer ones. */
    GetLogs = 58,

    /** Popup: clear the worker's in-memory logs. */
    ClearLogs = 59,

    /** Popup: move one credential to another directory. */
    MoveCredential = 60,
}

/**
 * The set of in-extension contexts that may originate envelope traffic.
 * "link" covers the dedicated `link.html` page used for the receive-link
 * flow, which historically wasn't recognised by the origin validator.
 * The "autofill-*" origins cover the page-injected autofill surfaces:
 *   - `autofill-cs`: content script running in the host page (isolated
 *     world). Only accepted from the top frame or a sub-frame with the
 *     top frame's origin, so clickjacked cross-origin frames cannot use it.
 *   - `autofill-menu`: shared inline picker/unlock iframe loaded from the
 *     extension.
 *   - `autofill-generator`: inline password generator iframe loaded from
 *     the extension.
 *   - `autofill-save`: persistent save-login iframe loaded from the
 *     extension.
 */
export type EnvelopeOrigin =
    | "popup"
    | "worker"
    | "link"
    | "autofill-cs"
    | "autofill-menu"
    | "autofill-generator"
    | "autofill-save";

/**
 * Wire shape used by `MessageType.ProxyFetch` request payloads.
 * Only string bodies are supported (sufficient for tRPC `httpBatchLink`).
 */
export interface ProxyFetchRequestPayload {
    url: string;
    method: string;
    headers: Record<string, string>;
    body: string | null;
}

/** Wire shape returned to the caller after the SW executes the proxied fetch. */
export interface ProxyFetchResponsePayload {
    ok: boolean;
    status: number;
    statusText: string;
    headers: Record<string, string>;
    body: string;
    error?: string;
}

// The payload is defined by the message type
// export type Message<T extends MessageType> = {
//     type: T;
//     payload: MessagePayload[T];
// };

// export type MessagePayload = {
//     [MessageType.GetState]: undefined;
//     [MessageType.Unlock]: {
//         index?: number;
//         form: EncryptionFormGroupSchemaType;
//     };
//     [MessageType.Lock]: undefined;
//     [MessageType.GetCredentials]: undefined;
//     [MessageType.GetCredential]: {
//         id: string;
//     };
//     [MessageType.CreateCredential]: {
//         form: CredentialFormSchemaType;
//     };
//     [MessageType.UpdateCredential]: {
//         id: string;
//         form: CredentialFormSchemaType;
//     };
//     [MessageType.DeleteCredential]: {
//         id: string;
//     };
//     [MessageType.GetPublicKey]: undefined;
// };

export type LiteCredential = {
    id: string;
    name: string;
    username: string;
    /** Search-only metadata returned to privileged extension views. */
    tags?: string;
    notes?: string;
    url: string;
    urlMatchMode: CredentialURLMatchMode;
    additionalUrls: CredentialURL[];
    hasTOTP?: boolean;
    /** Returned only to privileged extension views. */
    hasPassword?: boolean;
    directoryId: string;
    type: ItemType;
    passkey?: Pick<PasskeyData, "RPID" | "UserName" | "UserDisplayName">;
    /** Public details of an SSH key item. Never carries the private key. */
    sshKey?: LiteSSHKey;
};

export type LiteSSHKey = {
    /** "Ed25519", "RSA 4096"; empty if the stored key can't be read. */
    label: string;
    fingerprint: string;
    comment: string;
};

export interface CreateDirectoryRequest {
    name: string;
}

export interface UpdateDirectoryRequest {
    id: string;
    name: string;
}

export interface DeleteDirectoryRequest {
    id: string;
    credentialIDs: string[];
}

export interface MoveCredentialRequest {
    id: string;
    /** Empty for Root. */
    directoryId: string;
}

export interface ActivePageOrigin {
    tabId: number;
    host: string;
    url: string;
    etldPlus1: string;
}

export interface GetActivePageOriginResponse {
    ok: true;
    context: ActivePageOrigin | null;
}

/** Internal SW-to-content-script query used to validate the current document. */
export const ACTIVE_PAGE_ORIGIN_QUERY = "cryptex:active-page-origin" as const;

/** Internal SW-to-content-script request from the browser's right-click menu. */
export const CONTEXT_MENU_GENERATE = "cryptex:context-menu-generate" as const;

/** Response for `MessageType.GetCredentialsForOrigin`. */
export interface GetCredentialsForOriginResponse {
    ok: boolean;
    matches: LiteCredential[];
    error?: string;
}
export type AutofillFrameKind =
    | "autofill-menu"
    | "autofill-generator"
    | "autofill-save";

export interface RegisterAutofillFrameRequest {
    mountId: string;
    nonce: string;
    kind: AutofillFrameKind;
}

export interface ClaimAutofillFrameRequest {
    mountId: string;
    kind: AutofillFrameKind;
}

export interface ClaimAutofillFrameResponse {
    ok: boolean;
    nonce?: string;
    error?: string;
}

/** Payload for `MessageType.GetCredentialSecret`. */
export interface GetCredentialSecretRequest {
    id: string;
}

/** Response for `MessageType.GetCredentialSecret`. */
export interface GetCredentialSecretResponse {
    ok: boolean;
    username?: string;
    password?: string;
    totpSecret?: {
        secret: string;
        algorithm: number;
        digits: number;
        period: number;
    } | null;
    error?: string;
}

/** Payload for `MessageType.SaveCredentialPrompt`. */
export interface SaveCredentialPromptRequest {
    kind?: "login" | "passkey";
    host: string;
    url: string;
    username: string;
    password: string;
    passkey?: PasskeyData;
}

/** Response shape returned from `MessageType.GetPendingSavePrompt`. */
export interface PendingSavePrompt {
    kind?: "login" | "passkey";
    host: string;
    url: string;
    username: string;
    password: string;
    passkey?: PasskeyData;
    /** Tab that stashed the prompt. Set by the service worker. */
    tabId?: number;
    /** Epoch millis when the prompt was stashed. Used to enforce a TTL. */
    stashedAt: number;
}

export interface AttachPasskeyRequest {
    credentialId: string;
    passkey: PasskeyData;
}

export type PasskeyRequestOptionsDTO = {
    challenge: string;
    rpId?: string;
    allowCredentials: Array<{
        type: "public-key";
        id: string;
    }>;
    userVerification: UserVerificationRequirement;
};

export type PasskeyAssertionCandidate = {
    credentialId: string;
    userName: string;
    userDisplayName: string;
};

export interface BeginPasskeyAssertionRequest {
    publicKey: PasskeyRequestOptionsDTO;
    documentToken?: string;
}

export type BeginPasskeyAssertionResponse =
    | { ok: true; ceremonyId: string | null }
    | { ok: false; error: string };

export interface CompletePasskeyAssertionRequest {
    ceremonyId: string;
    credentialId: string;
    vaultPassword?: string;
}

export type CompletePasskeyAssertionResponse =
    | { ok: true }
    | { ok: false; error: string };

export interface CancelPasskeyAssertionRequest {
    ceremonyId: string;
    documentToken?: string;
}

export type PendingPasskeyAssertion = {
    ceremonyId: string;
    rpId: string;
    candidates: PasskeyAssertionCandidate[];
    requiresPassword: boolean;
};

export type GetPendingPasskeyAssertionResponse =
    | { ok: true; pending: PendingPasskeyAssertion | null }
    | { ok: false; error: string };

export type ConsumePasskeyAssertionResultResponse =
    | { ok: true; status: "pending" }
    | {
          ok: true;
          status: "authenticated";
          assertion: import("../content/passkey-assertion").SerializedPasskeyAssertion;
      }
    | { ok: true; status: "fallback" }
    | { ok: false; error: string };

export type CredentialDraftMode = "create" | "edit";

/**
 * Which option the SSH key form was on. Only "import" is recorded: the popup
 * stashes it when Choose file hands off to the full-page tab, so the tab
 * reopens the form on "Use an existing key".
 */
export type CredentialDraftSSHKeySource = "import";

/**
 * In-flight credential form draft owned by the SW in session storage.
 * Modeled on the Proton Pass extension's item drafts: a single active
 * draft whose form data is captured while the user types. Session-scoped:
 * cleared on vault lock, idle lock, and browser shutdown (session
 * storage semantics), plus explicit save/discard.
 */
export interface CredentialDraft {
    /** `VaultMetadata.DBIndex` of the vault the draft belongs to. */
    vaultDbIndex: number;
    mode: CredentialDraftMode;
    /** Edit mode only: ID of the credential being edited. */
    credentialId: string | null;
    /**
     * Edit mode only: `Credential.Version` at stash time. Used to detect
     * stale drafts when the credential changed (sync) while the popup was closed.
     */
    credentialVersion: number | null;
    form: CredentialDraftFormSchemaType;
    /** Epoch millis when the draft was stashed. */
    stashedAt: number;
    sshKeySource?: CredentialDraftSSHKeySource;
}

/** Payload for `MessageType.SaveCredentialDraft`. */
export interface SaveCredentialDraftRequest {
    mode: CredentialDraftMode;
    /** Required in edit mode. */
    credentialId?: string;
    form: CredentialDraftFormSchemaType;
    sshKeySource?: CredentialDraftSSHKeySource;
}

/** Response for `MessageType.GetCredentialDraft`. */
export interface GetCredentialDraftResponse {
    ok: true;
    draft: CredentialDraft | null;
}

/** A worker log entry as it crosses the JSON envelope. */
export type TransportLogEntry = Omit<LogEntry, "timestamp"> & {
    timestamp: string;
};

/** Response for `MessageType.GetLogs`. */
export interface GetLogsResponse {
    ok: true;
    logs: TransportLogEntry[];
}

/** Response for `MessageType.GenerateTOTP`. */
export interface GenerateTOTPResponse {
    ok: boolean;
    code?: string;
    timeRemaining?: number;
    error?: string;
}

/** Payload for `MessageType.SyncSetLastSync`. */
export interface SyncSetLastSyncRequest {
    deviceId: string;
    /** ISO-8601 timestamp of the completed synchronization. */
    timestamp: string;
}

export type CreateEncryptedBackupRequest = {
    recordLocalReceipt: boolean;
};

export type CreateEncryptedBackupResponse =
    | {
          ok: true;
          /** One-shot IndexedDB key for the staged `.cryx`. */
          stagingId: string;
          byteLength: number;
          /** ISO-8601 timestamp recorded on the local backup receipt. */
          completedAt: string;
      }
    | { ok: false; error: string };

export type BackupContextLocalReceipt = {
    /** ISO-8601 timestamp of the last local backup initiated here. */
    completedAt: string;
    isCurrent: boolean;
};

export type GetBackupContextResponse =
    | {
          ok: true;
          hasOnlineServicesSession: boolean;
          localReceipt: BackupContextLocalReceipt | null;
      }
    | { ok: false; error: string };

export type ExtensionVaultAdditionalKeyProtectionKind =
    | AdditionalKeyProtectionKind.NONE
    | AdditionalKeyProtectionKind.PROTECTION_PHRASE_128
    | AdditionalKeyProtectionKind.PROTECTION_PHRASE_256;

export type VaultSecurityStateResponse =
    | {
          ok: true;
          additionalKeyProtectionKind: AdditionalKeyProtectionKind;
          kdf: { memLimit: number; opsLimit: number };
          webAuthnUnsupported: boolean;
          hasBackupDestinations: boolean;
          latestBackupJobId?: string;
      }
    | { ok: false; error: string };

export type VaultSecurityAuthorization = {
    currentMasterPassword: string;
    currentProtectionPhrase?: string;
};

export type ReconfigureVaultSecurityRequest = VaultSecurityAuthorization & {
    newMasterPassword?: string;
    additionalKeyProtectionKind: ExtensionVaultAdditionalKeyProtectionKind;
    kdf: { memLimit: number; opsLimit: number };
    rotateDataKey: boolean;
    deleteOlderManagedBackups: boolean;
    deleteOlderDestinationBackups: boolean;
};

export type RotateVaultRecoveryCodeRequest = VaultSecurityAuthorization & {
    rotateDataKey: boolean;
    deleteOlderManagedBackups: boolean;
    deleteOlderDestinationBackups: boolean;
};

export type VaultSecurityMutationResponse =
    | {
          ok: true;
          dataKeyRotated: boolean;
          recoveryCode?: string;
          protectionPhrase?: string;
          additionalKeyProtectionKind: AdditionalKeyProtectionKind;
          deviceKeyProtectionCached: boolean;
          sessionContinued: boolean;
          backupJobId?: string;
          backupError?: string;
      }
    | { ok: false; error: string };

export type SecurityBackupJobStatus =
    | "queued"
    | "preparing"
    | "uploading"
    | "deleting"
    | "success"
    | "skipped"
    | "error";

export type SecurityBackupJob = {
    id: string;
    status: SecurityBackupJobStatus;
    deleteOlderSnapshots: boolean;
    onlineServicesDeviceId: string;
    vaultId: string;
    updatedAt: number;
    error?: string;
};

export type GetSecurityBackupJobResponse =
    | { ok: true; job: SecurityBackupJob | null }
    | { ok: false; error: string };

// type MessageResponsePayload = {
//     [-1]: { error: string }; // Error response
//     [MessageType.GetState]: {
//         unlocked: boolean;
//         metadata: { id?: number; name: string } | null;
//     };
//     [MessageType.Unlock]: { ok: boolean; error?: string };
//     [MessageType.Lock]: { ok: boolean };
//     [MessageType.GetCredentials]: {
//         ok: boolean;
//         credentials: LiteCredential[];
//     };
//     [MessageType.GetCredential]: {
//         ok: boolean;
//         credential: VaultCredential | null;
//         error?: string;
//     };
//     [MessageType.CreateCredential]: {
//         ok: boolean;
//         credential: VaultCredential | null;
//         error?: string;
//     };
//     [MessageType.UpdateCredential]: {
//         ok: boolean;
//         credential: VaultCredential | null;
//         error?: string;
//     };
//     [MessageType.DeleteCredential]: { ok: boolean; error?: string };
//     [MessageType.GetPublicKey]: {
//         ok: boolean;
//         keyId: string;
//         curve: string;
//         publicKeyJwk: JsonWebKey;
//         createdAt: string;
//         error?: string;
//     };
// };

// Discriminated unions for better type-narrowing on message handlers
// export type AnyMessage =
//     | { type: MessageType.GetState; payload: MessagePayload[MessageType.GetState] }
//     | { type: MessageType.Unlock; payload: MessagePayload[MessageType.Unlock] }
//     | { type: MessageType.Lock; payload: MessagePayload[MessageType.Lock] }
//     | { type: MessageType.GetCredentials; payload: MessagePayload[MessageType.GetCredentials] }
//     | { type: MessageType.GetCredential; payload: MessagePayload[MessageType.GetCredential] }
//     | { type: MessageType.CreateCredential; payload: MessagePayload[MessageType.CreateCredential] }
//     | { type: MessageType.UpdateCredential; payload: MessagePayload[MessageType.UpdateCredential] }
//     | { type: MessageType.DeleteCredential; payload: MessagePayload[MessageType.DeleteCredential] }
//     | { type: MessageType.EnsureOffscreen; payload: MessagePayload[MessageType.EnsureOffscreen] }
//     | { type: MessageType.GetPublicKey; payload: MessagePayload[MessageType.GetPublicKey] }

// export type AnyMessageResponse =
//     | { type: -1; payload: MessageResponsePayload[-1] } // Error response
//     | { type: MessageType.GetState; payload: MessageResponsePayload[MessageType.GetState] }
//     | { type: MessageType.Unlock; payload: MessageResponsePayload[MessageType.Unlock] }
//     | { type: MessageType.Lock; payload: MessageResponsePayload[MessageType.Lock] }
//     | { type: MessageType.GetCredentials; payload: MessageResponsePayload[MessageType.GetCredentials] }
//     | { type: MessageType.GetCredential; payload: MessageResponsePayload[MessageType.GetCredential] }
//     | { type: MessageType.CreateCredential; payload: MessageResponsePayload[MessageType.CreateCredential] }
//     | { type: MessageType.UpdateCredential; payload: MessageResponsePayload[MessageType.UpdateCredential] }
//     | { type: MessageType.DeleteCredential; payload: MessageResponsePayload[MessageType.DeleteCredential] }
//     | { type: MessageType.EnsureOffscreen; payload: MessageResponsePayload[MessageType.EnsureOffscreen] }
//     | { type: MessageType.GetPublicKey; payload: MessageResponsePayload[MessageType.GetPublicKey] }

// Encrypted envelope structure for secure messaging
export interface EncryptedEnvelope {
    type: MessageType;
    requestId: string;
    origin: EnvelopeOrigin;
    keyId: string;
    timestamp: string;
    payload: {
        wrappedKey: string; // base64url encoded ephemeral public key
        ephemeralPub: JsonWebKey;
        salt: string; // base64url encoded salt
        ciphertext: string | null; // base64url encoded encrypted data
        iv: string | null; // base64url encoded IV
    };
}

// Plaintext envelope for non-sensitive messages (like GET_PUBLIC_KEY)
export interface PlaintextEnvelope {
    type: MessageType;
    requestId: string;
    origin: EnvelopeOrigin;
    timestamp: string;
    payload: ({ ok: boolean } & any) | { ok: false; error: string };
}
