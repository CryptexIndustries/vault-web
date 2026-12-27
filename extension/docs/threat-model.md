# Extension Threat Model

| Field                      | Value                                                                                     |
| -------------------------- | ----------------------------------------------------------------------------------------- |
| Product                    | Cryptex Vault browser extension (Chromium and Firefox)                                    |
| Updated                    | 16 December 2026                                                                          |
| Audience                   | Engineering and security reviewers                                                        |
| Status                     | Internal engineering review                                                               |
| Risk owners and acceptance | Milivoj Bošnjak (8l4cksmith) owns every risk below; acceptance requires an assigned owner |

This document describes trust boundaries, assets, attackers, controls, and
residual risks for the Cryptex Vault browser extension. It synthesizes the
architecture docs under `extension/docs/`.

## Scope

| In scope                                                                          | Out of scope                                               |
| --------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| MV3 extension (SW, popup/full-page vault, link, content script, autofill iframes) | Cryptex web app (separate codebase)                        |
| Local vault storage and session                                                   | Backend API compromise (assumed honest tRPC + TLS)         |
| Autofill on host pages                                                            | Physical device compromise (assumed out of band)           |
| Sync and link over Pusher/WebRTC                                                  | Malicious browser or OS (assumed honest Chrome or Firefox) |
| Backup Center and Vault Settings security mutations                               | Fresh-device restore and Recovery Kit flows (web app only) |
| One-time share links (share dialog, Shared links list)                            | Share server internals and the recipient page              |

In this document, SW means the extension's background context: an MV3 service
worker in Chromium and a non-persistent event page in Firefox, which has no MV3
service workers. Both run the same code and are suspended when idle. Differences
that affect a control are stated where they apply; see
[Build and release](platform/build-and-release.md).

## Assets

| Asset                         | Location while at risk                                                          | Impact if exposed                                       |
| ----------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------- |
| Master password               | Encrypted in unlock/assertion envelope; ephemeral in popup memory               | Full vault decryption                                   |
| Protection phrase/key         | Phrase in encrypted UI request; derived key in local IndexedDB                  | Completes primary-slot key derivation                   |
| Vault recovery code           | One-time encrypted response and dialog memory after rotation                    | Fallback vault decryption                               |
| Vault DEK                     | `chrome.storage.session` `SESSION_DEK:*`                                        | Decrypt vault blob at rest                              |
| Decrypted vault               | `chrome.storage.session` `UV`; one frozen copy in memory while the SW is awake  | All passwords, TOTP secrets, notes                      |
| Credential secrets (autofill) | CS → SW → fill path; pending save in session                                    | Per-credential exposure                                 |
| Passkey private JWK           | Encrypted vault; briefly imported non-extractable in SW                         | Authentication as that credential                       |
| Assertion ceremony            | `chrome.storage.session` for at most 2 minutes                                  | RP/challenge/candidate metadata; signing authorization  |
| Credential form draft         | `chrome.storage.session` `DRAFT_SAVE` (SW-owned)                                | Draft and original field values, including passwords    |
| Online Services JWT           | `chrome.storage.session` `OS_SESSION`                                           | API access as device                                    |
| Device signing key JWK        | `OS_SESSION`, vault `OnlineServices`                                            | Re-auth without user gesture                            |
| ECDH messaging private key    | IndexedDB `keyPairs` (non-extractable)                                          | Decrypt captured envelopes                              |
| Mnemonic (link receive)       | Link page memory during flow                                                    | Decrypt link package                                    |
| Diagnostic logs               | In-memory `vaultLogger` per page and SW; unlocked log inspector; console        | Metadata leakage (deviceId, vaultId, errors)            |
| Encrypted `.cryx` ciphertext  | IndexedDB `cryptex-backup-staging` (one-shot); popup after take; user Downloads | Vault at rest if the vault secret is also stolen        |
| Local backup receipt          | `chrome.storage.local` `cryptex:local-backup-receipt:{vaultId}`                 | Last-backup time and blob fingerprint; not vault bytes  |
| Clipboard                     | OS clipboard after copy actions                                                 | Credential field exposure                               |
| One-time share link           | Popup memory and clipboard after the user copies it                             | Opens the share once                                    |
| Share manage tokens, settings | Vault `ShareLinks` and `ShareSettings` (in `UV` while unlocked)                 | Revoke shares; use a self-hosted creation token         |
| Backup destination keys       | Vault `BackupDestinations` (in `UV` while unlocked), synced and in every backup | Read, overwrite or delete bucket objects the key allows |
| Backup device ID, marker key  | Vault `LinkedDevices` (device-local); marker HMAC in `chrome.storage.local`     | Folder name and change detection; no vault contents     |

## Trust boundaries

```mermaid
flowchart LR
    subgraph attackers["Attacker positions"]
        MalPage["Malicious host page"]
        MalPeer["Malicious sync/link peer"]
        MalNet["Network observer"]
        Local["Local attacker / shared machine"]
    end

    subgraph boundaries["Trust boundaries"]
        B1["B1: Host page ↔ CS/iframes"]
        B2["B2: Extension contexts ↔ SW"]
        B3["B3: SW ↔ Cryptex API"]
        B4["B4: SW ↔ WebRTC peer"]
        B5["B5: SW session storage"]
        B6["B6: Popup ↔ share server"]
    end

    MalPage --> B1
    MalPage --> B2
    MalPeer --> B4
    MalNet --> B3
    MalNet --> B6
    Local --> B5
```

### B1 — Host page ↔ content script / autofill iframes

**Trust assumption:** Host page is hostile. Content script runs in isolated world
but shares the DOM.

**Controls:**

- Top frame and same-origin sub-frames only (`isSameOriginFrameChain()` in the
  content script, `isTopOrSameOriginFrame()` in the SW)
- Iframe bootstrap nonce registered in SW; host cannot learn nonce or hijack
  MessageChannel ([autofill/iframe-bootstrap.md](autofill/iframe-bootstrap.md))
- Exact, domain, and wildcard credential release rules ([autofill/origin-matching.md](autofill/origin-matching.md))
- WebAuthn RP IDs are sender-derived or validated registrable suffixes; public
  suffixes and cross-site RP IDs are rejected
- Assertion ceremonies bind the exact origin, RP ID, challenge, vault, eligible
  authenticator IDs, tab, frame, and, in Chromium, document; records expire, are capped, and
  are consumed after signing
- WAR limited to autofill HTML + assets (not popup/link/logs)
- Only the browser's right-click menu sends `CONTEXT_MENU_GENERATE`. The message
  carries no data, the menu title is fixed, and the content script accepts it
  only from the extension itself. It opens the password generator, and filling
  still needs a click in that panel

**Residual:** Host can DoS autofill (mount-id race, remove iframes). Host can
probe `GetState` (locked/unlocked). Host can trigger `SaveCredentialPrompt` with
arbitrary data (user must confirm in save UI). A host can invoke WebAuthn and
cause the toolbar popup to open, but the popup is extension-controlled and the
vault password never enters the host tab. A login can redirect to another host,
so any site opened in the same tab within 5 minutes also gets the pending save
prompt, password included. It goes to our content script there, and the site's
own scripts can't read it. In a cross-origin frame the right-click menu opens
the toolbar popup, which lists the top page's logins. A user could copy one into
the frame, as they could after opening the popup from the toolbar. A click in
the menu grants `activeTab`, so the popup can read that tab's URL, as after a
toolbar click.

### B2 — Extension contexts ↔ service worker

**Trust assumption:** Extension pages and CS are semi-trusted; SW is root of trust.

**Controls:**

- ECDH per-request encryption with SW long-term key
- Origin URL validation per context
- Per-origin message type allowlists ([service-worker/messaging.md](service-worker/messaging.md))
- Replay protection (ULID `requestId`, ±2 min timestamp)
- Link origin restricted to proxy + OS only ([ui/README.md](ui/README.md))
- ProxyFetch strips caller `Authorization`
- The worker accepts draft messages only from the popup, validates the fields
  and discards drafts for other vaults. Each editor replaces only its own draft.
  If the item changed, the popup lists the changed fields. The worker checks
  the version and hash again before applying a confirmed overwrite. If the
  item was deleted, the popup can only save the draft as a new item.
- Passkey assertion messages are content-script-only; request sizes and active
  ceremonies are bounded, exact sender/origin bindings are rechecked on completion,
  and private key material never leaves the SW
- Backup messages (`CreateEncryptedBackup`, `GetBackupContext`) are popup-only.
  The SW serializes with the session DEK and stages ciphertext in IndexedDB
  (`cryptex-backup-staging`). The envelope returns a one-shot `stagingId` and
  `byteLength`, not backup bytes. The DEK never leaves the SW.
  `CreateEncryptedBackup` rejects extra or non-boolean payload fields. Vault IDs
  used as receipt keys are bounded (`[A-Za-z0-9_-]{1,64}`). Staged blobs above
  128 MiB are refused. Debug logs redact `stagingId`. `GetBackupContext` returns
  a session-presence boolean and the opened receipt — not JWTs or vault secrets
- Vault security messages are popup-only, encrypted, shape/range validated,
  and serialized with every other vault write. Passwords and optional phrases
  reach only the SW mutation handler. The popup receives one-time display
  secrets, but never the DEK, derived protection key, or decrypted vault. DEK
  rotation rebuilds both slots, returns only a non-extractable session key from
  shared code, and reopens the committed primary slot inside the SW before
  replacing session storage
- Decrypted envelope payloads and handler results are not logged. Only message
  type and a boolean `ok` summary may reach debug output

**Residual:** Full vault in session while unlocked — any SW bug or extension
compromise is total loss. `worker` origin binding is weak (public key only).
Replay cache resets on SW eviction.
A popup that can take a staged backup receives a portable encrypted vault file;
that is intended, and unlocking it still needs the vault secret. An unused
staging row lasts until lock/idle or the next create (which clears the store).

In Firefox the background is a page, so code in any extension page can reach its
`window` directly and skip the envelope checks. That removes no confidentiality
barrier: in both browsers, code in an extension page can already read
`chrome.storage.session` and IndexedDB. Content scripts cannot reach it. Firefox
also has no `sender.documentId`, so passkey ceremonies there bind to a random
per-document ID held in the content script, which the page cannot read.

### B3 — Service worker ↔ Cryptex API

**Trust assumption:** API is honest; TLS protects wire.

**Controls:**

- tRPC URL allowlist on configured app origin
- GET/POST only; `credentials: omit`
- JWT owned by SW; UI cannot inject auth headers
- Managed backup tRPC (`v1.backup.*`) uses `ProxyFetch` like other authenticated
  APIs. Object-store PUT/GET uses the signed URL from that tRPC response via
  native `fetch` in the popup (`credentials: "omit"`). Those URLs must **not**
  go through `ProxyFetch`, which would attach the Online Services JWT to a
  non-tRPC origin. Download checks byte length and SHA-256 against the snapshot
  metadata before the file is saved
- A security-setting commit with an Online Services binding queues an
  alarm-backed SW upload. Optional history deletion starts only after
  replacement completion. Backup bytes are captured as one
  coordinator-exclusive snapshot, while network work happens after the queue
  is released. The job binds that snapshot to its vault ID and Online Services
  device ID; every authenticated request rechecks the device identity. Backup
  jobs are serialized separately so concurrent purge requests cannot delete
  each other's replacements. Their status is separate from the local mutation,
  so network/delete errors cannot roll back the vault

**Residual:** Compromised API or DNS hijack on dev wildcard host permissions.
Mitigated in production by narrowed `host_permissions`. Object-store PUT/GET
from the popup is a CORS request from `chrome-extension://<id>`, not a
`host_permissions` fetch. It works when the bucket already allows that origin
(or `*`) — the same CORS the web vault uses for signed URLs. Adding the object
store to production `host_permissions` would bypass CORS and widen the install
warning; do not add it unless CORS cannot include the extension origin. A
browser shutdown can interrupt an alarm-backed upload or purge. The safe
failure mode retains older restore points; the user must retry after unlock.

### B4 — Extension ↔ sync/link peer (Pusher + WebRTC)

**Trust assumption:** Signaling infrastructure may be observed; peer may be malicious.

**Controls:**

- Pusher channel auth via proxied tRPC + JWT
- PQ KEM + ML-DSA handshake signatures on sync sessions and link vault transfers
- AEAD on sync and link vault transfer payloads
- Link package encrypted with mnemonic (never on wire)

**Residual:** Signaling MITM can disrupt or metadata-probe sessions; app-layer
crypto mitigates payload disclosure but does not remove signaling trust.
`SyncUpdateCredentials` merges inbound credentials without deep schema validation.

### B5 — Session and local persistence

**Trust assumption:** Browser session storage is confidential within the browser profile.

**Controls:**

- Lock + idle clear all session keys and the SW's in-memory vault copy
- DEK `TRUSTED_CONTEXTS` access level in Chromium. Firefox has no
  `setAccessLevel` and never exposes `storage.session` to content scripts
- The SW keeps one decrypted vault in memory, so requests don't each read and
  copy it from session storage. It is dropped on every vault write, any `UV`
  change, and lock. Read-only handlers share it deep-frozen, so a handler bug
  throws instead of changing what other requests read; writers get their own copy
- Vault encrypted at rest in IndexedDB
- Generated-phrase keys persist device-locally across lock so the
  normal profile needs only the master password. They are never synced; a
  restore or cleared profile needs the saved phrase
- Credential form draft (`DRAFT_SAVE`) session-scoped: cleared on lock, idle lock, browser shutdown, successful save, and explicit user discard
- Local backup receipts are DEK-authenticated AES-GCM with vault-id AAD, size-bounded
  (`<=512` stored chars), and treated as hostile on read. Lock does not delete them;
  without the DEK they are indistinguishable from corrupt or forged input

**Residual:** Unlocked vault is plaintext in `chrome.storage.session` and in SW
memory. Malware with browser profile access reads `UV`. JavaScript cannot zero
memory, so dropping the SW's copy does not wipe it. One intact copy is slightly
easier to find for an attacker reading browser process memory, but it adds no new
reader: anything that can reach SW memory can already read `UV`. A suspended SW
loses the copy. Firefox's idle API has no `locked` state, so a screen lock does
not lock the vault there; only the 30-minute idle timeout does. Pending save holds password up to 5 minutes.
Form drafts can hold both original and edited passwords throughout an unlocked
session, including up to 30 minutes of idle time.
Logs persist device/vault metadata to `chrome.storage.local`. Receipts persist
across lock and restart; they do not contain vault plaintext. A local `.cryx`
download lives in the user's Downloads folder — encrypted, user-held, and not
proven to still exist by the receipt.

Old downloaded or retained backups are independent encrypted artifacts. A
password, recovery-code, or DEK change to the current vault cannot revoke a
file already in Downloads; that file may still open with its previous
credentials. Managed history deletion is an explicit account-wide operation,
including older linked-device snapshots, because the API exposes no stable
device/vault filter. It reduces hosted exposure but cannot make copies held
elsewhere disappear.

### B6 — Popup ↔ share server

**Trust assumption:** The share server stores only ciphertext and token hashes;
TLS protects the wire. A custom server the user configures is not trusted with
Online Services tickets.

**Controls:**

- The popup encrypts the share with a fresh link secret before upload. The key
  stays in the link fragment and never reaches the server or the SW
- Share API calls use native `fetch` from the popup with no cookies and no
  Online Services JWT. Tickets come from `v1.share.ticket` through the SW-owned
  tRPC path
- The client reads `aud` from each ticket and sends it only to the server it
  names, so a custom server that claims ticket auth gets nothing
- Share records go through popup-only SW messages (`GetShareLinks`,
  `UpdateShareLinks`, `SaveShareSettings`). The SW validates them with zod,
  accepts at most 1000 records per message, and merges by version: removed
  records stay removed, server and manage token can't change, and non-HTTPS
  servers other than localhost are rejected
- Device linking strips `ShareSettings`, so a creation token stays on the
  device where it was entered

**Residual:** A link copied to the clipboard or sent through an insecure channel
opens the share for whoever gets it first. Links on a custom server are only as
trustworthy as that server's recipient page. See the
[share server threat model](../../services/cmd/share-server/threat-model.md).

### B7: Service worker and backup destination buckets

**Trust assumption:** The bucket belongs to the user. Its provider stores
ciphertext, sees request metadata and is not trusted with plaintext. The access
key stored in the vault can do whatever the bucket policy allows.

**Controls:**

- The SW uploads the same encrypted `.cryx` a manual backup produces, using
  native `fetch` (`credentials: "omit"`, no Online Services JWT) and SigV4. The
  signed payload hash lets the provider reject a corrupted body
- Endpoints must be `https://` origins with no path, user info, query or
  fragment. Plain `http://` is accepted only for `localhost`, `127.0.0.1`,
  `[::1]` and `10.0.2.2`
- Object keys are `<prefix><destination ID>/<device ID>/<timestamp>.cryx`. The
  prefix rejects `.` and `..` segments and control characters, the destination
  ID is a ULID and the device ID is `extension-<ULID>`. Pruning lists only this
  device's folder and deletes only keys in it that parse as backups
- Pruning keeps every backup from the last 24 hours, the newest per UTC day for
  30 days and the newest per UTC month for a year, unless the destination keeps
  everything. A pruning run stops deleting once its session ends (lock or
  another vault)
- After a security change, "Delete older destination backups" uploads the
  replacement first and deletes this device's other backups only after that
  upload succeeds
- Destination records go through popup-only SW messages
  (`GetBackupDestinations`, `SaveBackupDestinations`, `BackupDestinationNow`)
  that the SW validates with zod. Synced records merge by version: a removal is
  final and erases the record's keys
- The device ID and marker key live in `LinkedDevices`, which never syncs and
  never goes into a backup. The per-destination state in
  `chrome.storage.local` holds an HMAC of the vault keyed with the marker key,
  so it reveals nothing about the contents without the vault

**Residual:** The provider sees ciphertext size, upload times, device folder
names and how many devices back up. Bucket keys sync to every linked device and
are inside every backup, so a linked device, or anyone who opens a backup, can
overwrite or delete whatever the key allows. A key without delete rights plus
"Keep every backup" limits that. Backups made under an old master password stay
in other devices' folders, and in this one unless the user chose to delete
older destination backups. The production extension can still reach plain
`http://` at the four local hosts, because its content scripts grant access to
every site. A synced record can therefore send ciphertext, the access key ID
and request signatures in the clear to whatever answers at `10.0.2.2` on the
user's network. Only a linked device can add such a record, and it already
holds the whole vault.

## Attacker models

### A1 — Malicious website (top frame, user has extension installed)

**Goals:** Steal credentials, probe vault state, inject saved logins, disrupt autofill.

| Technique                                    | Control                                        | Residual risk                                                   |
| -------------------------------------------- | ---------------------------------------------- | --------------------------------------------------------------- |
| Request secrets outside configured URL rules | Shared URL rule matcher                        | Low - blocked                                                   |
| Abuse a broad domain or wildcard rule        | Explicit per-rule mode                         | **Medium** - user-approved scope may include a compromised host |
| Request secrets for an authorized phish host | Sender-derived URL recheck                     | **Medium** - works when a saved rule authorizes that host       |
| Probe vault locked/unlocked                  | `GetState` from CS                             | Low - metadata only                                             |
| Hijack iframe MessageChannel                 | SW nonce bootstrap                             | Low - blocked                                                   |
| Stash fake login for save prompt             | `SaveCredentialPrompt`                         | Low - user must confirm                                         |
| Detect the extension via WAR                 | Panel pages only, per-session URL in Chromium  | Low - fixed-ID probes blocked; an open panel shows its URL      |
| Request assertions for another RP            | RP/origin + PSL validation                     | Low - blocked                                                   |
| Reuse or swap an eligible passkey            | Bound one-shot ceremony                        | Low - exact authenticator ID is rechecked                       |
| Flood assertion ceremonies                   | Per-document serialization, TTL and global cap | Low - bounded availability impact                               |
| Spoof password confirmation visually         | Password is accepted only in the toolbar popup | Low - a page lookalike cannot complete the ceremony             |

### A2 — Malicious website (subframe)

**Goals:** Same as A1 from embedded iframe.

| Technique           | Control                             | Residual risk |
| ------------------- | ----------------------------------- | ------------- |
| Pose as autofill-cs | Same-origin frame gate in CS and SW | Low: blocked  |

### A3 — Network attacker

**Goals:** Intercept API traffic, replay envelopes, MITM sync signaling.

| Technique                            | Control                               | Residual risk                        |
| ------------------------------------ | ------------------------------------- | ------------------------------------ |
| Replay SW envelopes                  | Nonce cache + timestamp               | Low–medium — cache resets on SW wake |
| Forge API requests from extension UI | ProxyFetch allowlist + JWT in SW      | Low                                  |
| Attach JWT to object-store transfer  | Native fetch; ProxyFetch is tRPC-only | Low - signed URL is capability       |
| Read sync/link payloads on wire      | AEAD session encryption               | Low                                  |
| MITM signaling                       | Channel auth + handshake signatures   | Medium — availability/metadata       |
| Fake share server collects a ticket  | Ticket `aud` checked before sending   | Low                                  |
| Read share payloads on wire          | Client-side AES-256-GCM; key in link  | Low                                  |

### A4 — Malicious sync or link peer

**Goals:** Inject credentials, exfiltrate vault during sync/link.

| Technique                     | Control                                  | Residual risk                                                |
| ----------------------------- | ---------------------------------------- | ------------------------------------------------------------ |
| Send crafted sync credentials | Encrypted session + SW merge             | Medium — merge trusts peer ciphertext after crypto verify    |
| Impersonate link sender       | Mnemonic MAC + ML-DSA transfer signature | Low — transfer must match the sender key in the link package |

### A5 — Local attacker / shared machine

**Goals:** Read vault from disk, logs, clipboard, or unlocked session.

| Technique                      | Control                     | Residual risk                                                    |
| ------------------------------ | --------------------------- | ---------------------------------------------------------------- |
| Read IndexedDB vault blobs     | Encrypted at rest           | Low without master password                                      |
| Read session while unlocked    | Lock on idle                | **High** - `UV` is plaintext                                     |
| Read SW memory while unlocked  | Copy dropped on lock        | **High** - same exposure as `UV`, as one intact copy             |
| Use vault across a screen lock | 30-minute idle timeout      | Medium - Firefox has no `locked` idle state                      |
| Read form draft while unlocked | Session-scoped `DRAFT_SAVE` | Medium - original and edited passwords until lock/save/discard   |
| Read persisted diagnostic logs | Browser profile access      | Medium - metadata                                                |
| Read local backup receipts     | DEK-authenticated AES-GCM   | Low without DEK; Medium while unlocked (time + fingerprint only) |
| Read downloaded `.cryx`        | Encrypted vault file        | Low without vault secret; user-held like any backup              |
| Read clipboard after copy      | OS clipboard                | Medium - expected PM behavior                                    |

### A6 — Extension supply chain / developer mistake

**Goals:** N/A — integrity failure.

| Technique                             | Control                                   | Residual risk                                        |
| ------------------------------------- | ----------------------------------------- | ---------------------------------------------------- |
| Dev wildcard host_permissions shipped | Prod manifest rewrite                     | Low if checklist followed                            |
| Debug logging of decrypted payloads   | SW logs message type/boolean outcome only | Low; contributor rule still required                 |
| Incomplete VaultOperations            | Missing KEM/signing key getters           | **Mitigated** — full bridge in `vault-operations.ts` |
| Third-party code rewritten at build   | Build fails if the rewrite stops applying | Low - only libsodium's unused JavaScript fallback    |
| Add-on ID changed after release       | Release needs `VITE_FIREFOX_EXTENSION_ID` | Low - a new ID would strand local vaults             |

## Controls matrix

| Control                             | Protects against                          | Location                                        |
| ----------------------------------- | ----------------------------------------- | ----------------------------------------------- |
| ECDH envelope encryption            | Eavesdropping on extension message bus    | `session-utils.ts`                              |
| Origin + capability ACL             | Unauthorized SW operations                | `security-utils.ts`, `background.ts`            |
| Same-origin frame gate              | Cross-origin subframe autofill attacks    | `origin-utils.ts`, `page-origin-context.ts`     |
| Iframe nonce bootstrap              | Host hijack of MessageChannel             | `autofill-frame-bootstrap.ts`                   |
| RP-bound assertion ceremony         | Cross-origin/replay/passkey substitution  | `passkey-assertion-service.ts`                  |
| Vault-password assertion UV         | Signing without requested verification    | `session-dek-store.ts`                          |
| Per-rule autofill release           | Credential theft outside saved URL rules  | `credential-url.ts`, `autofill-router.ts`       |
| SW-owned JWT                        | UI token injection                        | `request-auth-interceptor.ts`                   |
| tRPC allowlist                      | Arbitrary fetch from proxy                | `trpc-auth-url.ts`                              |
| Lock + idle session clear           | Stale session exposure                    | `background.ts`                                 |
| Draft shape + staleness validation  | Untrusted or stale form data re-presented | `credential-draft-store.ts`, `vault-view.tsx`   |
| Link ACL restriction                | Link page vault unlock/CRUD               | `background.ts` allowlist                       |
| Signed KEM + AEAD sync/link wire    | Network peer disclosure or injection      | `synchronization.ts`, `linking.ts`              |
| Argon2id vault sealing              | Offline vault blob cracking               | shared vault utils                              |
| Popup-only backup messages          | CS/link cannot mint `.cryx` or receipts   | `background.ts`, `backup-service.ts`            |
| IndexedDB backup staging            | Ciphertext not copied through envelopes   | `backup-staging.ts`                             |
| DEK-sealed local backup receipts    | Forged coverage / cross-vault receipt use | `backup-status.ts`, `backup-service.ts`         |
| Signed-URL fetch off ProxyFetch     | JWT sent to object-store origin           | `managed-backups.ts`                            |
| Queued SW security mutations        | Key/state races and popup key exposure    | `background.ts`, `vault-security-service.ts`    |
| Persist-then-session DEK reopen     | Publishing an uncommitted rotated key     | `storage.ts`, `session-dek-store.ts`            |
| Replacement-before-delete backup    | Losing all managed recovery points        | `security-backup-job.ts`                        |
| Account- and vault-bound backup job | Cross-vault upload or history deletion    | `security-backup-job.ts`, `auth-session-ext.ts` |
| Client-side share encryption        | Share server reading shared secrets       | `share-link.ts`, `share-service.ts`             |
| Ticket audience check               | Tickets handed to a foreign share server  | `share-service.ts`                              |
| Popup-only, validated share records | CS/link writes; malformed or hostile sync | `background/share-links.ts`, `share-records.ts` |
| Device-folder-only pruning          | Deleting other devices' or foreign keys   | `backup-destination-transfers.ts`               |
| Session-bound destination scheduler | Pruning after lock or vault switch        | `backup-destination-scheduler.ts`               |
| Endpoint and prefix validation      | Plain http, key injection via prefix      | `backup-destinations.ts`                        |
| Frozen shared vault for readers     | Handler bug changing what others read     | `background.ts`                                 |
| One-transaction ECDH key rotation   | A moment with no active messaging key     | `message-key-rotation.ts`                       |
| Response request ID check           | Replayed or crossed worker response       | `session-utils.ts`                              |
| Per-document passkey ID (Firefox)   | Later document finishing a ceremony       | `passkey-assertion-service.ts`                  |
| libsodium rewrite bundle check      | Shipping a rewrite that no longer applies | `vite.config.ts`                                |

## Residual risks (prioritized)

| Priority | Risk                                                | Mitigation status | Notes                                                                                              | Owner                        |
| -------- | --------------------------------------------------- | ----------------- | -------------------------------------------------------------------------------------------------- | ---------------------------- |
| P0       | Plaintext vault in session and memory when unlocked | Accepted design   | Central assumption; lock reduces window                                                            | Milivoj Bošnjak (8l4cksmith) |
| P1       | Broad domain or wildcard autofill rule              | Partial           | Explicit mode, UI warning, safe wildcard validation                                                | Milivoj Bošnjak (8l4cksmith) |
| P1       | In-page vault-password prompt is visually spoofable | Fixed             | Confirmation now lives in the toolbar popup                                                        | Milivoj Bošnjak (8l4cksmith) |
| P1       | Extension sync `VaultOperations` incomplete         | Fixed             | Full bridge + cached `SyncGetConfiguration`                                                        | Milivoj Bošnjak (8l4cksmith) |
| P2       | `window.open` without `noopener` on credential URLs | Fixed             | `noopener,noreferrer` on credential URL opens                                                      | Milivoj Bošnjak (8l4cksmith) |
| P2       | Pending save password in session (5 min)            | Accepted          | Bounded TTL; limited to the login's tab and the popup; user confirmation required                  | Milivoj Bošnjak (8l4cksmith) |
| P2       | Draft password in session (unlocked window)         | Accepted          | Session-scoped; explicit discard confirmation; shape-validated at SW boundary                      | Milivoj Bošnjak (8l4cksmith) |
| P2       | OS device private key in session                    | Accepted          | Enables refresh; cleared on lock                                                                   | Milivoj Bošnjak (8l4cksmith) |
| P2       | Web/SW auth-session split for signaling/TURN        | Fixed             | `onlineServicesSessionPort` + tRPC/SW proxy                                                        | Milivoj Bošnjak (8l4cksmith) |
| P2       | Firefox screen lock does not lock the vault         | Accepted          | Its idle API has no `locked` state; only the 30-minute idle timeout applies                        | Milivoj Bošnjak (8l4cksmith) |
| P3       | Response envelope validation                        | Fixed             | A response must carry the request's ID; AES-GCM ties it to that request's key                      | Milivoj Bošnjak (8l4cksmith) |
| P3       | Replay cache lost on SW eviction                    | Accepted          | Short window                                                                                       | Milivoj Bošnjak (8l4cksmith) |
| P3       | Logs persist metadata locally                       | Accepted          | Cleared with extension local data                                                                  | Milivoj Bošnjak (8l4cksmith) |
| P3       | Local backup receipts persist after lock            | Accepted          | DEK-authenticated; opaque without session DEK                                                      | Milivoj Bošnjak (8l4cksmith) |
| P3       | Downloaded `.cryx` on disk                          | Accepted          | Encrypted; receipt cannot prove the file still exists                                              | Milivoj Bošnjak (8l4cksmith) |
| P3       | Object-store CORS vs extension origin               | Accepted          | Signed URL fetch uses CORS, not `host_permissions`; bucket must allow `chrome-extension://` or `*` | Milivoj Bošnjak (8l4cksmith) |
| P3       | WAR exposes bundle hashes                           | Partial           | Fixed-ID probes blocked; a page with an open panel can read its URL and bundle names               | Milivoj Bošnjak (8l4cksmith) |
| P3       | `SyncUpdateCredentials` trusts peer after crypto    | Partial           | Crypto verifies channel, not semantic content                                                      | Milivoj Bošnjak (8l4cksmith) |
| P3       | Share link intercepted before the recipient         | Accepted          | One view; optional passphrase; sender sees "Opened"                                                | Milivoj Bošnjak (8l4cksmith) |
| P3       | Custom share server serves the recipient page       | Accepted          | Inherent to self-hosting; managed tickets never go to it                                           | Milivoj Bošnjak (8l4cksmith) |
| P3       | Synced share record names an attacker's server      | Accepted          | Only a linked device can add one, and it already holds the whole vault                             | Milivoj Bošnjak (8l4cksmith) |
| P3       | Backup destination keys sync and go into backups    | Accepted          | Linked devices can delete what the key allows; no delete rights plus Keep every backup limit it    | Milivoj Bošnjak (8l4cksmith) |
| P3       | Plain http to local hosts in production             | Accepted          | `10.0.2.2` and loopback stay allowed so emulators and local buckets work; see B7                   | Milivoj Bošnjak (8l4cksmith) |
| P3       | Old-password backups in destination folders         | Accepted          | Optional deletion covers this device's folder only; other devices keep theirs                      | Milivoj Bošnjak (8l4cksmith) |
| P3       | Firefox passkey document binding                    | Fixed             | Random per-document ID from the content script replaces `sender.documentId`                        | Milivoj Bošnjak (8l4cksmith) |
| P4       | `worker` origin weak binding                        | Accepted          | Public key only                                                                                    | Milivoj Bošnjak (8l4cksmith) |
| P4       | Firefox extension pages can reach the event page    | Accepted          | Skips envelope checks, but extension pages can already read session storage and IndexedDB          | Milivoj Bošnjak (8l4cksmith) |
| P4       | Extension WebAuthn PRF unsupported                  | Accepted          | Protection phrases supported; PRF changes remain web-app-only                                      | Milivoj Bošnjak (8l4cksmith) |

## Data flow diagrams

### Unlock

```mermaid
sequenceDiagram
    participant Popup
    participant SW
    participant IDB as IndexedDB
    participant Session as storage.session

    Popup->>SW: Unlock (encrypted, master password)
    SW->>IDB: Load encrypted vault
    SW->>SW: decryptVault
    SW->>Session: UV, UVM, AVI, SESSION_DEK
    SW->>Session: OS_SESSION (bootstrap)
    SW-->>Popup: ok
```

### Autofill secret release

```mermaid
sequenceDiagram
    participant Page as Host page
    participant CS as autofill-cs
    participant SW
    participant Menu as autofill-menu

    CS->>SW: RegisterAutofillFrame (nonce)
    CS->>Menu: iframe + MessageChannel init
    Menu->>SW: ClaimAutofillFrame
    Menu->>CS: credentials-request
    CS->>SW: GetCredentialsForOrigin
    SW->>SW: match saved URLs against sender URL
    CS->>SW: GetCredentialSecret
    SW->>SW: repeat sender URL match
    SW-->>CS: username, password
    CS->>Page: fill fields
```

### Vault security / optional DEK rotation

```mermaid
sequenceDiagram
    participant Popup
    participant SW
    participant IDB as IndexedDB
    participant Session as storage.session
    participant Backup as Managed backup job

    Popup->>SW: Reconfigure/rotate (encrypted current credentials + choices)
    SW->>SW: enter single-writer queue; unwrap current DEK
    alt rewrap only (default)
        SW->>SW: rebuild requested key slot(s)
    else rotate local DEK
        SW->>SW: fresh DEK + IV; re-encrypt; rebuild both slots
    end
    SW->>IDB: persist complete candidate metadata
    IDB-->>SW: committed
    SW->>SW: reopen committed primary slot
    SW->>Session: replace metadata and rotated DEK bytes
    SW-->>Popup: display secrets + status (encrypted; no DEK)
    SW->>Backup: queue independent replacement upload
    opt delete older managed history
        Backup->>Backup: delete only after replacement completes
    end
```

### Passkey assertion

```mermaid
sequenceDiagram
    participant Page as Host page
    participant CS as isolated content script
    participant UI as toolbar popup
    participant SW as service worker

    Page->>CS: navigator.credentials.get options
    CS->>SW: Begin assertion (encrypted)
    SW->>SW: validate RP/origin, filter passkeys, bind capped 2-minute ceremony
    SW->>UI: eligible candidates (encrypted)
    UI->>SW: selected vault item + vault password (encrypted)
    SW->>SW: recheck sender/origin/vault/exact credential; verify password
    SW->>SW: sign authenticatorData + clientData hash; consume ceremony
    CS->>SW: poll bound ceremony
    SW-->>CS: public assertion only
    CS-->>Page: PublicKeyCredential assertion
```

### tRPC proxy

```mermaid
sequenceDiagram
    participant UI as popup/link
    participant SW
    participant API as Cryptex API

    UI->>SW: ProxyFetch (encrypted)
    SW->>SW: strip caller Authorization
    SW->>SW: inject JWT if required
    SW->>API: fetch (credentials omit)
    API-->>SW: response
    SW-->>UI: encrypted response
```

### Backup Center

```mermaid
sequenceDiagram
    participant Popup
    participant SW
    participant Session as storage.session
    participant Local as storage.local
    participant Staging as IndexedDB staging
    participant API as Cryptex tRPC
    participant Store as Object store

    Popup->>SW: GetBackupContext
    SW->>Session: blob, DEK, OS session presence
    SW->>Local: open DEK-authenticated receipt
    SW-->>Popup: hasSession, localReceipt

    Popup->>SW: CreateEncryptedBackup
    SW->>SW: serializeVault (DEK stays in SW)
    SW->>Staging: put one-shot .cryx
    alt local download
        SW->>Local: seal receipt
        SW-->>Popup: stagingId, byteLength
        Popup->>Staging: take (read + delete)
        Popup->>Popup: download .cryx
    else managed upload
        SW-->>Popup: stagingId, byteLength
        Popup->>Staging: take (read + delete)
        Popup->>SW: ProxyFetch backup.createUpload
        SW->>API: tRPC + JWT
        API-->>SW: signed URL
        SW-->>Popup: transfer intent
        Popup->>Store: PUT ciphertext (native fetch, no JWT)
        Popup->>SW: ProxyFetch backup.completeUpload
    end
```

## Hardening roadmap

Ordered by threat-model priority:

1. Broadcast `KEY_ROTATED` on ECDH rotation.
2. Schema validation on `SyncUpdateCredentials` inbound credentials.
3. Document contributor policy: never log credential fields.

## Related documentation

- [Architecture overview](architecture/overview.md)
- [Service worker messaging](service-worker/messaging.md)
- [Session and keys](service-worker/session-and-keys.md)
- [UI surfaces](ui/README.md)
- [Sync and link](sync-and-link/README.md)
- [Online Services](sync-and-link/online-services.md)
- [Platform layer](platform/README.md)
- [Build and release](platform/build-and-release.md)
- [Autofill security](autofill/README.md)
- [Share server threat model](../../services/cmd/share-server/threat-model.md)
