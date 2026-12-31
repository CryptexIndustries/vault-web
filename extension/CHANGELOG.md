# Browser extension changelog

Each `extension-vX.Y.Z` release and the Extension tab of the changelog page show that version's section. The extension's version follows the web app's, so a version can have no extension changes.

## 1.17.0 - 2026-12-31

### Fixed

- Receiving SSH agent request history from a linked device no longer starts another sync.
- Syncing SSH agent history no longer triggers or delays backups to your own S3-compatible bucket. Your next backup still includes that history.

## 1.16.0 - 2026-12-27

### Added

- If an item changes elsewhere, you can review the changed fields, keep both versions or confirm an overwrite. If the item was deleted, you can save your draft as a new item.
- The extension now syncs saved changes automatically while the popup or vault tab is open. Select the connection status to turn "Sync automatically" on or off.
- Search directories by name and pin up to two per vault in this browser.
- Sort credentials by name in either direction.
- The browser's right-click menu on website text fields opens the password generator. Where it can't open beside the field, the extension's popup opens instead.
- Right-click a credential or a shared link to open its actions. The "..." button opens the same menu. "j" and "k" move down and up, "h" closes it, and each item shows its own shortcut letter.
- Move a credential to another directory from its menu, in a dialog with a search field.

### Changed

- When you delete a directory, its credentials appear in Root. Offline edits still sync.
- "Sync all" updates every connected device. The old "Sync now" button only updated the first device in the list.

### Fixed

- If your selected directory disappears, you can choose another directory or Root without losing your edits.
- The login form now highlights each invalid website address with a red border.
- If you undo all your edits, reopening the popup no longer brings them back.
- The extension no longer reports a successful sync if the other device fails to save your changes.
- Linking and syncing work with your own signaling and STUN servers when you have no TURN server.
- A new passkey sign-in no longer disappears from the popup when an earlier one finishes at the same moment. This was rare.

## 1.15.0 - 2026-12-10

### Changed

- The password generator has a simpler layout that shows every option and the password's strength.
- The password generator for logins remembers your settings on each device.
- Signing in to Online Services also uses a post-quantum key (ML-DSA-65). Your devices switch over on their own.

### Fixed

- Additional website addresses on a login have their own open button, like the primary one.
- The prompt to save a login appears after signing in on a site that doesn't load a new page, even when the extension is slow to respond.
- The prompt to save a login no longer appears in other tabs, and signing in on a second tab no longer replaces the first tab's prompt.
- The vault stays locked when a sync finishes as it locks.
- Autofill, the password generator and the save prompt work on plain `http://` sites, such as tools on a local network.
- Scrolling a long list of logins is smooth in Chrome, Brave and Edge, even when the computer is busy.

## 1.14.0 - 2026-12-04

### Added

- Search also looks at a login's website addresses, so `github` finds a login for github.com under any name. The new `url:` filter searches website addresses only.

### Fixed

- Vaults take less browser storage. The extension no longer keeps a second copy of each encrypted vault.

## 1.13.0 - 2026-11-26

### Fixed

- Websites can no longer detect the extension by loading its files at the extension's fixed address. In Chromium, the autofill panels open from an address that changes every browser session.
- The extension keeps unsaved edits to a login as a draft while an authenticator field, such as the period, is empty.
- Screen readers name the icon-only buttons in the login form: copy, show or hide, generate password and remove field.

## 1.12.0 - 2026-11-15

### Changed

- Shared Links has the same header as the web app's screens: a back button, the title and the screen's actions in a fixed header.
- When a managed backup is too large, the message says storage may be full and suggests deleting older backups in the Backup Center.

### Fixed

- Autofill works on sign-in forms inside a frame from the same domain as the page. Choosing a login fills the username and password together, and signing in there offers to save the login.

## 1.11.0 - 2026-11-08

### Added

- Firefox support. The Firefox build (140 or later) has the same vault, autofill, passkeys, sync and backups as the Chromium extension. Firefox can't report a screen lock, so there the vault locks only after 30 minutes without activity.

### Changed

- The extension is faster in Chromium with a 1,000-item vault: the popup opens about 40% sooner, the lock screen appears about a third sooner, and the credential list loads about four times faster.
- The extension now needs Chrome 140 or later.

### Fixed

- Registering a passkey no longer hangs when a password save prompt is waiting on the same site.
- Renewing the extension's internal message key no longer leaves a moment when requests fail.
- Sync accepts STUN and TURN server URLs with an IP address, such as `turn:192.0.2.1:3478`.

## 1.10.0 - 2026-11-02

### Added

- Diagnostic logs in the vault actions menu show recent logs from the popup and the extension's background service, and can export them.

### Fixed

- Typing in the popup no longer stalls. The extension used to write every log line to browser storage, and now keeps logs in memory only. Updating deletes the logs that older versions stored.
- The copy button in the password generator on web pages now copies the password. After a copy, the button shows a check mark.
- Sync skips a device that was linked before devices had sync IDs instead of failing on it. That device syncs again once it is relinked.
- Sync signs in to Online Services again only when the session has expired, not after every failed request.

## 1.9.0 - 2026-10-31

### Added

- Backup destinations in the Backup Center. After each change, the extension uploads an encrypted backup straight to the user's own S3-compatible buckets. Destinations sync with the vault to other linked devices. Each device thins out older backups in its own folder the way managed backups do, or keeps them all.

### Fixed

- Sync now works with a STUN server entered as a `stun:` URL, and with a TURN server whose host is named `turn`, such as `turn:3478`. Sync used to build an invalid address for both.

## 1.8.1 - 2026-10-27

### Changed

- No changes to the extension. Released alongside web app 1.8.1.

## 1.8.0 - 2026-10-25

### Changed

- The popup stays responsive with large vaults. It draws only the credentials in view, so searching and editing no longer stall with hundreds of items, and it opens about twice as fast with 500 credentials.
- Unlocking derives the vault key once instead of twice, so it takes about half as long with the default security settings.

### Fixed

- The popup keeps working after the extension renews its internal message key, which happens every 30 days. Unlock, save and lock used to fail once after a renewal.
- If the popup can't reach the extension's background service, it says so and offers Try again instead of a loading spinner. A vault that locks while the popup opens now shows as locked.

## 1.7.0 - 2026-10-22

### Added

- SSH key items. Generate an Ed25519 key or import an existing one, copy or save the public key, save the private key as a file, and share a key through a one-time link.

### Changed

- Copying a username, website or public key shows a plain "Copied" message. Passwords, codes and private keys keep the reminder to clear the clipboard.
- Receiving a vault from another device shows a countdown and stops waiting when the other device goes away.
- Dialogs and menus use the dark theme, and highlighted menu items are readable in it.

## 1.5.0 - 2026-10-14

### Added

- One-time share links. Send a credential or any text through an encrypted link that opens once.
- A Shared links list shows which links were opened and revokes the rest.
- Credential rules accept Android app associations.

### Fixed

- The extension locks the vault when the computer's screen locks, not only after 30 minutes of inactivity.
- An open extension tab shows the unlock screen as soon as the vault locks somewhere else.

## 1.4.1 - 2026-10-06

### Added

- First release. The extension recognizes sign-in forms, fills, saves and manages credentials for the current site, generates passwords and linking passphrases, and locks when idle.
- Vault Security can change the master password and extra key protection, generate a new vault recovery code, or rotate this device's encryption key.
