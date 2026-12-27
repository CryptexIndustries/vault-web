# Persistence

## IndexedDB `vaultDB` (`web/src/app_lib/vault-utils/storage.ts`)

| Store      | Contents                                     | Extension access                                     |
| ---------- | -------------------------------------------- | ---------------------------------------------------- |
| `vaults`   | Encrypted vault metadata blobs               | Popup unlock picker, SW vault CRUD, link `saveVault` |
| `keyPairs` | ECDH messaging keys (`keyId`, `status`, JWK) | SW envelope transport                                |

Persistent across browser restarts. Vault blobs remain encrypted at rest; DEK is
**not** stored here.

## IndexedDB `cryptex-backup-staging`

| Store   | Contents                         | Cleared on lock? |
| ------- | -------------------------------- | ---------------- |
| `blobs` | One-shot encrypted `.cryx` bytes | Yes              |

Shared by the service worker (put/clear) and the popup (take). Each create
replaces any previous row. The envelope never carries backup bytes; it carries
a UUID `stagingId`. Take is read-and-delete. Lock and idle clear the store.

## IndexedDB `vaultKeyStore`

| Store                            | Contents                             | Cleared on lock?                  |
| -------------------------------- | ------------------------------------ | --------------------------------- |
| `deviceAdditionalKeyProtections` | Device-local derived protection keys | No; replaced on protection change |

The extension supports generated 128- and 256-bit protection phrases. Their
derived key survives lock so a normal same-profile unlock needs only the
master password. A restore or cleared profile requires the saved phrase.
WebAuthn PRF remains unsupported in the extension.

The schema upgrade copies keys from the legacy store into
`deviceAdditionalKeyProtections` before removing the old store, so the
terminology change does not discard an existing same-profile unlock cache.

## `chrome.storage.session`

Memory-backed. Cleared on browser shutdown, `Lock`, system idle, or explicit
`session.clear()`.

| Key                          | Owner                                | Contents                                                     |
| ---------------------------- | ------------------------------------ | ------------------------------------------------------------ |
| `UV`                         | `background.ts`                      | Full decrypted `Vault` protobuf                              |
| `UVM`                        | `background.ts`                      | Base64-encoded vault metadata                                |
| `AVI`                        | `background.ts`                      | Active vault DB index                                        |
| `SESSION_DEK:{n}`            | `session-dek-store.ts`               | Raw vault DEK (base64); `TRUSTED_CONTEXTS`                   |
| `OS_SESSION`                 | `online-services-session-storage.ts` | JWT, expiry, deviceId, privateKeyJWK                         |
| `PENDING_SAVE`               | `autofill-router.ts`                 | Captured login incl. password (5 min TTL)                    |
| `DRAFT_SAVE`                 | `credential-draft-store.ts`          | Credential drafts with original values for each edited field |
| `SECURITY_BACKUP_JOB:{id}`   | `security-backup-job.ts`             | Non-secret status for a post-security-change backup job      |
| `LATEST_SECURITY_BACKUP_JOB` | `security-backup-job.ts`             | Latest security backup job id                                |

`UV` is the highest-sensitivity session key: all credential secrets while
unlocked.

The popup saves a draft to `DRAFT_SAVE` 500 ms after the last edit and checks
required fields on submit. For existing items, the draft keeps the opening
revision and the original values of edited fields, including passwords.
When the popup reopens, the worker can tell which fields changed elsewhere.
If the item was deleted, the user can save the draft as a new item.

Saving or discarding a draft clears it. Switching vaults, locking the vault
or closing the browser clears all drafts.

## `chrome.storage.local`

| Key                                      | Owner                          | Contents                                    |
| ---------------------------------------- | ------------------------------ | ------------------------------------------- |
| `cryptex:local-backup-receipt:{vaultId}` | `background/backup-service.ts` | DEK-authenticated last-local-backup receipt |

Survives browser restart and vault lock. Receipts are AES-GCM sealed with the
session DEK and vault-id AAD (`web/src/app_lib/backup-status.ts`). Stored
strings longer than 512 characters, corrupt boxes, and forged input all open as
`null`. They hold a timestamp and a SHA-256 fingerprint of the session blob -
not vault plaintext. Lock does not delete them.

## `localStorage`

| Key                             | Owner              | Contents                  |
| ------------------------------- | ------------------ | ------------------------- |
| `extension-last-selected-vault` | `popup-unlock.tsx` | Vault DB index preference |

Non-secret metadata only.

## In-memory (non-persistent)

| Location                  | Contents                        | Lifetime                           |
| ------------------------- | ------------------------------- | ---------------------------------- |
| SW nonce cache            | `origin:requestId` replay guard | 10 min TTL; lost on SW eviction    |
| SW autofill bootstrap map | mountId → nonce registry        | 2 min TTL; single-use claim        |
| CS icon handles           | DOM references                  | Page navigation                    |
| CS last-filled creds      | Fill state                      | Page navigation                    |
| Client session key cache  | `requestId` → derived AES key   | Per-request; deleted after decrypt |
| React state (popup)       | Full credentials in VaultView   | Until lock or popup close          |

## Boundary rule

Encrypted vault blobs live in IndexedDB. Decrypted vault and DEK live only in
`chrome.storage.session` while unlocked. Never persist plaintext credentials to
`chrome.storage.local` or `localStorage`. Local backup receipts in
`chrome.storage.local` are DEK-authenticated metadata, not vault bytes.
