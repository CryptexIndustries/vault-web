# Web app threat model

| Field                      | Value                                                                                     |
| -------------------------- | ----------------------------------------------------------------------------------------- |
| Product                    | Cryptex Vault web app                                                                     |
| Document revision          | 1.1                                                                                       |
| Updated                    | October 2026                                                                              |
| Audience                   | Engineering and security reviewers                                                        |
| Status                     | Internal engineering review                                                               |
| Risk owners and acceptance | Milivoj Bošnjak (8l4cksmith) owns every risk below; acceptance requires an assigned owner |

## 1. Purpose and method

Cryptex Vault is a local-first password manager. The web app stores an encrypted vault in the browser and decrypts it locally after unlock. Optional services support account operations, device linking, synchronization, and encrypted backups.

This document uses the [OWASP threat modeling process](https://cheatsheetseries.owasp.org/cheatsheets/Threat_Modeling_Cheat_Sheet.html): describe the system, identify threats, record mitigations, and review the result. STRIDE classifies the threat scenarios.

This internal review covers the web app and its shared client code. Code references identify the implementations relevant to each control. Backend enforcement and deployed-service behavior require separate validation.

## 2. Scope and security objectives

### Scope

| In scope                                                                            | Outside this assessment                                                                                          |
| ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Web UI, vault lifecycle, browser memory, and IndexedDB                              | Extension and native mobile internals                                                                            |
| Shared vault crypto and sync/link code used by the web app                          | Hosted Cloud API implementation and operations                                                                   |
| Shared UI and API contracts used by the web app                                     | Server-side authentication, revocation, billing, and retention enforcement                                       |
| Web calls to Cloud API, signaling, STUN/TURN, Stripe, Turnstile, and backup storage | Third-party infrastructure internals                                                                             |
| Import, export, clipboard, recovery, and logging                                    | Support operations, social recovery, and other human processes outside this repository                           |
| Client deployment configuration in the Docker Compose files                         | Compromised operating system, browser, browser profile, or malware reading unlocked memory                       |
| One-time share links: share dialog, Shared links list, and the `/s/` recipient page | Share server internals, covered by the [share server threat model](../services/cmd/share-server/threat-model.md) |

Extension and mobile devices can be sync/link peers. Their internal controls are not web-app controls. See the [extension threat model](../extension/docs/threat-model.md) for that client.

### Security objectives

1. Keep persisted vault contents encrypted. A locked web vault must not retain its master password or usable DEK in application state.
2. Derive unlock keys locally. Configured cloud, signaling, payment, and captcha services should not receive the master password or vault plaintext.
3. Authenticate and encrypt sync/link payloads independently of the transport services.
4. Limit the lifetime of unlocked secrets through explicit lock and idle lock.
5. Keep cloud recovery authorization separate from vault decryption. Access to backup ciphertext must not itself unlock the vault.
6. Encrypt one-time shares in the browser. The share server must never receive a share's plaintext or the key in the link.

### Deployment assumptions and limits

- Local-only mode uses `NEXT_PUBLIC_CLOUD_ENABLED=false`. Cloud-enabled deployments may contact the services listed in section 8.
- Configured app, API, Pusher, and TURN URLs identify the intended services. The model relies on the browser's origin isolation and applicable content security policy behaving correctly.
- Web Crypto, IndexedDB, libsodium, `@noble/post-quantum`, and `@scure/bip39` behave correctly for the operations used here.
- Users choose sufficiently strong master passwords and protect recovery codes and linking mnemonics.
- Locked-state protection assumes the attacker has not already captured unlock material. Encryption at rest cannot protect plaintext from a compromised runtime while unlocked.
- Developers use test accounts and disposable vault data when verbose development logging is enabled.
- Backend security claims require separate evidence. Client code and API contracts cannot prove server enforcement or operational controls.

This review does not establish compliance with a regulatory framework or deployment certification.

## 3. Assets and secret lifecycle

| ID  | Asset                                            | Location or lifetime                                              | Consequence of exposure                                                                            |
| --- | ------------------------------------------------ | ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| A1  | Vault plaintext                                  | Web memory while unlocked                                         | Credentials, TOTP secrets, notes, groups, linked-device data, and Online Services material exposed |
| A2  | Encrypted vault blob                             | IndexedDB `vaultDB.vaults`; downloaded or managed `.cryx` backups | Offline password guessing; ciphertext size and history disclosed                                   |
| A3  | Master password and KEK material                 | Unlock/create input and key derivation operations                 | DEK unwrapping or rewrapping                                                                       |
| A4  | Data encryption key, DEK                         | Web module memory while unlocked                                  | Vault decryption                                                                                   |
| A5  | Vault recovery code                              | Creation/rotation display and user-controlled storage             | Recovery-slot unlock                                                                               |
| A6  | Device-bound second-factor material              | IndexedDB `vaultKeyStore`                                         | Additional material used to unlock a protected vault on the same device                            |
| A7  | Online Services device private key               | Encrypted vault; available to client code after unlock            | Device impersonation through signed authentication challenges                                      |
| A8  | Online Services JWT                              | Web memory/Jotai session state                                    | Authorized API access until expiry or revocation                                                   |
| A9  | Sync/link keys and custom signaling/TURN secrets | Vault linked-device and connectivity configuration                | Peer impersonation, payload access, or service use                                                 |
| A10 | Linking mnemonic and package                     | Device-link transfer flow                                         | Mnemonic and package together permit receipt of the transferred vault                              |
| A11 | Online Services Recovery Kit                     | Recovery dialog and user-controlled offline storage               | Root-backup recovery authorization and destructive account recovery                                |
| A12 | Managed-backup recovery session token            | Ephemeral browser session                                         | Five-minute list/download access to eligible root ciphertext                                       |
| A13 | Captcha token                                    | Ephemeral UI and API request                                      | Bot-protection proof exposed or reused                                                             |
| A14 | Clipboard, exports, and logs                     | OS clipboard, browser downloads, console                          | Secrets or metadata escape the vault's storage controls                                            |
| A15 | One-time share link and its key                  | Share dialog until copied; wherever the sender sends it           | Anyone holding it can open the share once                                                          |
| A16 | Share manage tokens and share settings           | Encrypted vault (`ShareLinks`, `ShareSettings`), synced           | Revoke the sender's shares and read their status; creation token use on a self-hosted server       |
| A17 | Backup destination keys                          | Encrypted vault (`BackupDestinations`), synced and in backups     | Read, overwrite or delete whatever the key allows in the user's bucket                             |
| A18 | Backup device ID and marker key                  | Vault `LinkedDevices` (device-local); marker HMAC in localStorage | Folder name and change detection only; the HMAC reveals nothing without the key                    |

| State    | Expected secret handling                                                               | Remaining exposure                                                                             |
| -------- | -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Locked   | Persist encrypted vault bytes; clear master-password and DEK references from app state | Offline guessing against stolen ciphertext; user-held recovery material                        |
| Unlocked | Hold plaintext and sufficient key material to display, edit, copy, sync, and save      | Same-origin script, malicious extensions, local access, screen capture, and runtime compromise |

JavaScript zeroization is best effort. Immutable strings, engine copies, library buffers, and garbage-collected Web Crypto keys cannot be synchronously erased by application code.

## 4. Architecture and data flows

```mermaid
flowchart LR
    User["User"]
    subgraph Browser["Browser origin and runtime"]
        App["Web vault UI and shared client crypto"]
        Memory["Unlocked vault, DEK, and API session"]
        IDB[("IndexedDB: encrypted vault and device-bound material")]
    end
    Files["OS clipboard and user files"]
    API["External Cryptex Cloud API"]
    Store[("Managed backup object storage")]
    Signal["Pusher signaling"]
    Relay["STUN/TURN"]
    Peer["Linked device"]
    Providers["Stripe and Turnstile"]
    Share["Share server (same origin, /share-api)"]
    Recipient["Share recipient browser"]
    Bucket[("User's S3-compatible bucket")]

    User -->|"F1: unlock and vault actions"| App
    App <-->|"F2: encrypted persistence"| IDB
    App <-->|"F3: unlocked session"| Memory
    App <-->|"F4: import, export, copy"| Files
    App <-->|"F5: auth, device, backup and recovery requests"| API
    App <-->|"F6: signed URL ciphertext transfer"| Store
    App <-->|"F7: presence and signaling"| Signal
    App <-->|"F8: connectivity and relay"| Relay
    App <-->|"F9: encrypted WebRTC sync/link payloads"| Peer
    App <-->|"F10: billing and captcha"| Providers
    App <-->|"F11: create, status, revoke share ciphertext"| Share
    Recipient <-->|"F12: /s/ page, peek and one-time reveal"| Share
    App <-->|"F13: SigV4 backup upload, list, prune, restore"| Bucket
```

The diagram shows logical flows. TURN may relay peer traffic. Signaling and relay services still observe connection metadata even when application payloads are encrypted.

## 5. Trust boundaries and attacker capabilities

| Boundary                                      | Flows       | Documented controls                                                                              | Residual risk                                                                                     |
| --------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| B1: Web runtime and persisted browser data    | F2, F3      | Encrypt vault before IndexedDB save; retain DEK in module memory only while unlocked             | Stolen ciphertext permits offline guessing; same-origin compromise while unlocked exposes secrets |
| B2: Web app and external services             | F5, F6, F10 | Optional cloud mode, device challenge signing, client-side backup encryption and transfer checks | Server enforcement is external; JWT theft permits API use; providers see metadata                 |
| B3: Web app and peer/transport infrastructure | F7, F8, F9  | Authenticated payload encryption, signed sync setup, encrypted mnemonic-protected link package   | Malformed authenticated peer data, leaked mnemonic, service disruption, and metadata disclosure   |
| B4: Vault and user/OS surfaces                | F1, F4      | Explicit/idle lock, encrypted persistence after import, controlled UI actions                    | Clipboard, screen capture, and exported files remain outside vault control                        |
| B5: Web app and share server                  | F11, F12    | Browser-side AES-256-GCM; key only in the link fragment; token hashes; ticket audience check     | Link interception opens the share; the recipient page is trusted code from the web origin         |
| B6: Web app and backup destination bucket     | F13         | Encrypted `.cryx` only; HTTPS endpoints; SigV4; pruning limited to this device's folder          | Provider sees metadata; synced keys let any linked device delete what the key allows              |

Relevant attackers include a thief with a copy of IndexedDB or a backup, a script executing in the unlocked app, a malicious browser extension, an observer or disruptor of signaling/relay traffic, an authenticated malicious peer, and an attacker holding a JWT, Recovery Kit, or linking phrase. Their capabilities differ: possession of ciphertext alone is not possession of a decryption key.

## 6. Controls by operation

### Create, unlock, save, and lock

- Envelope vaults use a random AES-GCM DEK for vault contents and AES-256-KW to wrap the DEK.
- The primary KEK derives from Argon2id over the master password, with optional second-factor material through HKDF-SHA-256. Argon2id defaults are 256 MiB and three operations, and legacy PBKDF2 support at 200,000 iterations.
- A separate recovery slot derives from a generated 256-bit BIP39 recovery code.
- Operation-scoped KEK references are disposed. Non-extractable Web Crypto keys have no explicit destruction API.
- Web unlock retains the DEK through `vault-session.ts`. The documented lock flow saves with that DEK, tears down sync, clears the DEK and Online Services state, and resets unlocked vault state.
- Inactivity auto-lock defaults to 15 minutes and uses user activity events.

Weak passwords still permit offline guessing. Browser storage integrity, cryptographic implementations, KDF settings, and runtime isolation remain assumptions.

### Sync and device linking

- Pusher presence channels provide signaling; WebRTC carries peer traffic. Sync channels use `presence-sync-{syncID}`. Connectivity uses configured STUN/TURN servers or Cloud-provided TURN credentials. The server editor's Test connection can run before a server is saved. It sends the typed TURN username and password, or a presence signature made with the typed signaling secret, to the host in the form.
- Sync keys reside in vault `LinkedDevices` data. Sync uses ML-KEM-768 and ML-DSA-65, with HKDF-derived AES-GCM keys and transcript-bound additional authenticated data.
- Linking encrypts the package using a 12-word BIP39 mnemonic, Argon2id, and XChaCha20-Poly1305. Its HMAC-SHA-256 uses mnemonic bytes as the MAC key.
- The linking copy removes current Online Services data, resets linked-device state, and installs sender root-device metadata for the receiver.

Signaling and TURN can observe metadata and disrupt availability. Users must protect the linking mnemonic. Authentication of a peer does not establish that its credential data is semantically valid; peer-data validation requires further review.

### Online Services authentication

- The client generates an ECDSA P-256 device-signing JWK pair and an ML-DSA-65 seed, and stores the private key and seed inside the encrypted vault. This is separate from browser WebAuthn.
- Authentication obtains a challenge, signs it locally with both keys, submits the signatures, and receives a JWT. It does not send the master password or private keys.
- Session refresh begins within 60 seconds of token expiry. Forced reauthentication has a 30-second cooldown.
- Web session state resides in memory/Jotai state.

JWT theft grants API access until expiry or revocation. Device-key theft permits impersonation. Backend challenge validation, session storage, and revocation are outside this assessment.

### Managed backups and recovery

- Upload/download checks ciphertext length and SHA-256 around signed object-store URLs.
- Fresh-device recovery sends User ID, Recovery Kit, captcha, and a browser-generated random session token to `backup.createRecoverySession`. Subsequent list/download requests use that token.
- The recovery contract exposes server-filtered current-root snapshots. The UI recommends the newest returned snapshot and does not determine eligibility itself. Authenticated backup UI provides access to other eligible history after reconnection.
- Verified ciphertext is stored as a new local vault. Normal vault unlock still requires the vault secret and reuses the backed-up root credentials for Online Services authentication.
- Kit consumption leaves no current Kit. Root configuration reports `recoveryGenerationNeeded`; the client requests a replacement and presents a non-dismissible save-and-acknowledge dialog. Account security supports rotation, without a clear-only action.
- Snapshot labels use `Root device`, `Linked device`, or `Removed device`. Backup status exposes `none`, `pending`, `protected`, or `degraded` account recovery protection.

The recovery design requires atomic Recovery Kit consumption and recovery-session creation on the same PostgreSQL user row. This is an external backend design dependency, not a control verified by this client repository. Root eligibility, single-use enforcement, five-minute session binding, retention pinning, and signed-URL lifetime also require server-side evidence.

A stolen Kit and User ID authorize eligible ciphertext retrieval. An attacker who also has the vault password or vault recovery code can decrypt the restored vault and reclaim root control. Backup storage sees ciphertext size and timing.

### One-time share links

- The share dialog builds the payload from the chosen fields (passkeys are never included), encrypts it with a fresh 32-byte link secret, and uploads only ciphertext and SHA-256 token hashes. An optional passphrase adds Argon2id (64 MiB, 3 passes) to the key derivation.
- The web app always uses the share server on its own origin. Online Services tickets go only to a server whose origin matches the ticket's `aud`.
- The link carries the key in its fragment, which the browser never sends. The recipient page asks for a click before revealing, removes the fragment from the address bar after reveal, sends no referrer, and runs under a strict CSP.
- Share records (ID, server, manage token, label, status) live in the encrypted vault and sync between the sender's devices. A removed record stays removed, its server and manage token can't change, and records with a non-HTTPS server (other than localhost) are rejected.
- Linking a new device doesn't copy the share settings, so a self-hosted creation token stays on the devices where it was entered.

The server side is covered by the [share server threat model](../services/cmd/share-server/threat-model.md).

### Backup destinations

- After a vault change, the web app uploads the same encrypted `.cryx` a manual backup produces straight to each S3-compatible bucket the user added. Requests are SigV4-signed, use `credentials: "omit"` and carry no Online Services JWT. The signed payload hash lets the provider reject a corrupted body.
- Endpoints must be `https://` origins with no path, user info, query or fragment. The validator also accepts plain `http://` for `localhost`, `127.0.0.1`, `[::1]` and `10.0.2.2`, but the production CSP limits `connect-src` to `https:`, so the web app can't reach them in production.
- Object keys are `<prefix><destination ID>/<device ID>/<timestamp>.cryx`. The prefix rejects `.` and `..` segments and control characters, the destination ID is a ULID and the device ID is `web-<ULID>`. Pruning lists only this device's folder and deletes only keys that parse as backups in it.
- Pruning keeps every backup from the last 24 hours, the newest per UTC day for 30 days and the newest per UTC month for a year, like managed backups, unless the destination keeps everything. A pruning run stops deleting once its scheduler session ends, which happens on lock or when another vault opens.
- After a security change, "Delete older destination backups" uploads the replacement first and deletes this device's other backups only after the upload succeeds.
- Destination records sync like share records: they merge by version, a removal is final and erases the record's keys, and records that fail validation are dropped.
- The device ID and marker key live in `LinkedDevices`, which never syncs and never goes into a backup. The per-destination state in localStorage holds an HMAC of the vault keyed with the marker key, so it says nothing about the contents without the vault.
- Restoring from a bucket lists its backups, downloads the chosen one and hands it to the same restore path as a file the user picks. The bucket needs a CORS rule for the web app's origin.

The bucket provider sees ciphertext size, upload times, device folder names and how many devices back up. Bucket keys sync to every linked device and are inside every backup, so a linked device, or anyone who opens a backup, can overwrite or delete what the key allows. A key without delete rights, used with "Keep every backup", limits that. Backups made under an old master password stay in other devices' folders, and in this device's folder unless the user turned on the deletion option. A bucket restore has no size limit beyond the browser's memory.

### Import, export, clipboard, and logging

- Imported vault data is encrypted when saved. Plaintext imports and downloaded exports remain user-managed files outside the vault boundary.
- Web clipboard writes use `navigator.clipboard.writeText`. Web secret-copy paths do not clear the clipboard on a timer.
- Account portal windows use `noopener,noreferrer`.
- Production web tRPC logging records failure metadata without procedure inputs or response bodies; successful requests are not logged by this path.
- Development tRPC logging includes complete procedure inputs and results. Real Recovery Kits, credentials, and vaults must not be used with that logging enabled.

## 7. Threat scenarios and existing risk register

STRIDE categories are spoofing, tampering, repudiation, information disclosure, denial of service, and elevation of privilege. The following scenarios identify affected assets, trust boundaries, controls, and residual risks.

| ID  | STRIDE                                         | Scenario and affected assets                                                                        | Boundary | Existing controls                                                                                 | Residual risk or review need                                                                                                  |
| --- | ---------------------------------------------- | --------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| T1  | Information disclosure                         | Attacker steals A2 and guesses the master password                                                  | B1       | Argon2id, encrypted vault, wrapped DEK                                                            | Weak passwords; captured recovery/unlock material                                                                             |
| T2  | Information disclosure, elevation of privilege | XSS, malicious extension, or local access reads A1/A4/A7/A8 while unlocked                          | B1, B4   | Runtime isolation, explicit lock, idle lock                                                       | Unlocked runtime compromise defeats vault confidentiality                                                                     |
| T3  | Spoofing, elevation of privilege               | Attacker steals A7 or A8 and authenticates as a device                                              | B2       | Encrypted device key at rest; challenge signing                                                   | Unlocked key exposure; backend expiry/revocation enforcement                                                                  |
| T4  | Spoofing, tampering                            | Attacker interferes with sync/link traffic or a trusted peer submits invalid data                   | B3       | Signed sync setup, AEAD with context binding, encrypted linking                                   | Peer semantic validation and mnemonic handling require review                                                                 |
| T5  | Information disclosure                         | Signaling, relay, cloud, or backup provider observes metadata                                       | B2, B3   | Payload encryption; optional cloud mode                                                           | Presence, IP addresses, identifiers, size, and timing remain visible                                                          |
| T6  | Denial of service                              | Signaling or relay service disrupts pairing or synchronization                                      | B3       | Payload crypto preserves confidentiality/integrity during transport                               | External connectivity remains an availability dependency                                                                      |
| T7  | Information disclosure, elevation of privilege | Kit/session theft permits backup retrieval; vault-secret theft permits decryption and root takeover | B2, B4   | Separate recovery authorization and vault secrets; limited recovery session; Kit replacement flow | Server enforcement is external; combined secret compromise                                                                    |
| T8  | Information disclosure                         | Clipboard, exports, or development logs expose A1/A5/A10/A11                                        | B4       | Encrypted persistence; limited production tRPC logging                                            | User files and clipboard are outside vault control; verbose development logs                                                  |
| T9  | Information disclosure                         | Someone intercepts a share link (A15) and opens it before the recipient                             | B5       | One view; optional passphrase; the sender's list shows "Opened"                                   | Detection only; the delivery channel is outside this model                                                                    |
| T10 | Tampering                                      | A malicious device or replayed sync data alters share records (A16)                                 | B3       | Sticky removal; immutable server and manage token; origin validation                              | A compromised sender device can revoke the sender's shares, or sync records that make other devices contact a server it picks |
| T11 | Tampering, denial of service                   | A linked device, or someone who opens a backup, uses A17 to delete or overwrite bucket backups      | B3, B6   | Each device prunes only its own folder; HTTPS-only endpoints; sticky removal                      | Limited by the key's rights; no delete rights plus "Keep every backup" stops deletion, not overwrites                         |
| T12 | Information disclosure                         | An attacker who learns an old master password opens an older backup left in a bucket (A2)           | B6       | Optional deletion of this device's older backups after a security change                          | Other devices' folders and copies outside the bucket keep the old password                                                    |

Repudiation remains unassessed. This review does not establish an audit-evidence control.

### Open risks

Priorities are qualitative engineering judgments, not CVSS scores. Per-risk likelihood and impact scores, review dates, and acceptance authorities have not been assigned. Extension-only and mobile-only risks are outside this document's scope.

| ID  | Priority | Risk                                                                                     | Status                       | Owner                        | Next action                                                                                            |
| --- | -------- | ---------------------------------------------------------------------------------------- | ---------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------ |
| R5  | Medium   | Web secret copies are not automatically cleared from the clipboard                       | Open                         | Milivoj Bošnjak (8l4cksmith) | Add optional timed clearing where browser support and UX allow                                         |
| R6  | Medium   | Link security depends on a 12-word mnemonic; MAC uses mnemonic bytes directly            | Needs review                 | Milivoj Bošnjak (8l4cksmith) | Review mnemonic entropy and MAC key derivation; determine whether a separate derived MAC key is needed |
| R8  | Medium   | Client UX can imply backend guarantees that this repository cannot establish             | Needs decision               | Milivoj Bošnjak (8l4cksmith) | Keep claims conditional and link separate backend assurance when available                             |
| R9  | Low      | Development tRPC logs include full inputs/results when real accounts or secrets are used | Documented; enforcement open | Milivoj Bošnjak (8l4cksmith) | Keep real secrets out of development builds; consider automated redaction                              |
| R10 | Low      | Backup destination keys sync to every linked device and travel inside every backup       | Accepted                     | Milivoj Bošnjak (8l4cksmith) | The guide recommends a key limited to one bucket; consider per-device keys if users ask                |
| R11 | Low      | Backups under an old master password remain in other devices' destination folders        | Accepted                     | Milivoj Bošnjak (8l4cksmith) | The guide explains it; showing other devices' folders in the app is planned                            |

## 8. External services and privacy

| Service              | Purpose                                                                                                                        | Visible data or metadata                                                                                                                                                        |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cryptex Cloud API    | Authentication, devices, configuration, billing, feedback, feature voting, signaling auth, TURN credentials, backups, recovery | Account/device IDs, JWTs, signed challenges, procedure names, timing, device relationships, backup sizes/checksums/source labels, recovery requests, and non-vault product data |
| Object storage       | Signed-URL encrypted backup transfers                                                                                          | Ciphertext, size, and transfer timing                                                                                                                                           |
| Pusher/signaling     | Sync/link negotiation                                                                                                          | Channel names, presence, timing, and connection metadata                                                                                                                        |
| STUN/TURN            | Peer connectivity and relay                                                                                                    | IP/network metadata and relay usage                                                                                                                                             |
| Stripe               | Checkout and customer portal                                                                                                   | Billing session, customer, and payment metadata                                                                                                                                 |
| Cloudflare Turnstile | Signup, recovery, and feedback bot protection                                                                                  | Captcha token and browser interaction metadata                                                                                                                                  |
| Share server         | One-time share links                                                                                                           | Share ciphertext, token hashes, sizes, timing, and an account pseudonym for subscriber tickets                                                                                  |
| Backup destinations  | The user's own S3-compatible buckets                                                                                           | Ciphertext, sizes, upload times, device folder names, access key ID, and IP address                                                                                             |

The client design does not require sending vault plaintext or the master password to these services. Sync/link payload encryption is separate from signaling and relay transport. This repository does not verify provider logs, retention, access controls, or private backend code.

## 9. Review and validation

Review this model when encryption, KDFs, key slots, recovery, second factors, browser storage, session lifetime, sync/link protocols, API authentication, or external-service configuration changes. Clipboard, import/export, logging, backup behavior, and local-only/cloud deployment defaults also require review.

For each change, record whether it exposes plaintext while locked, extends unlocked-secret lifetime, crosses a trust boundary, adds provider-visible metadata, or changes an existing risk. Assign an owner before treating an unresolved risk as accepted.

Validation should reference evidence for the relevant flow: code review, negative-path tests, deployment checks, or a separate backend assessment. The review includes static code inspection. Runtime tests could not run because dependencies were not installed in the review worktree. Deployed-service behavior has not been tested.

## 10. References

All paths below are relative to this document.

- [Repository overview](../README.md), [production deployment](../compose.prod.yaml), and [development deployment](../compose.dev.yaml).
- [Client environment configuration](src/env/public.ts).
- [Shared vault implementation](../packages/vault-core/src/vault-utils/vault.ts), [envelope encryption](../packages/vault-core/src/vault-utils/envelope-encryption.ts), and [key protection](../packages/vault-core/src/vault-utils/additional-key-protection.ts).
- [Vault persistence](docs/vault-persistence.md), [storage adapter](src/app_lib/vault-utils/storage.ts), [session DEK](src/utils/vault-session.ts), [lock](src/utils/vault-lock.ts), and [auto-lock](src/utils/vault-auto-lock.ts).
- [Synchronization](../packages/vault-core/src/synchronization.ts), [sync crypto](../packages/vault-core/src/vault-utils/sync-crypto.ts), and [linking](../packages/vault-core/src/vault-utils/linking.ts).
- [Authentication](docs/authentication.md), [authentication API](docs/authentication-api.md), [web auth session](src/app_lib/auth-session.ts), and [API contract](../packages/api-contract/src/router.ts).
- [Managed backups](docs/managed-backups.md), [transfer implementation](src/app_lib/managed-backups.ts), and [restore UI](src/components/vault-manager/restore.tsx).
- [Backup destination records](../packages/vault-core/src/vault-utils/backup-destinations.ts), [transfers](../packages/vault-core/src/vault-utils/backup-destination-transfers.ts), [scheduler](../packages/vault-core/src/vault-utils/backup-destination-scheduler.ts), [S3 client](../packages/vault-core/src/vault-utils/s3-client.ts), and [bucket restore](src/components/vault-manager/restore-bucket-panel.tsx).
- [Clipboard helper](src/utils/clipboard.ts) and [tRPC logging](src/utils/trpc.ts).
- [Share dialog](src/components/share/share-dialog.tsx), [recipient page](src/components/share/share-reveal.tsx), [share links](../packages/vault-core/src/vault-utils/share-link.ts), [share service](../packages/vault-core/src/vault-utils/share-service.ts), and [share records](../packages/vault-core/src/vault-utils/share-records.ts).
