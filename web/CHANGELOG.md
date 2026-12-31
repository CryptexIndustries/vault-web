# Web app changelog

Each `web-vX.Y.Z` release and the Web app tab of the changelog page show that version's section.

## 1.17.0 - 2026-12-31

### Changed

- The app and SSH agents sign their messages with post-quantum ML-DSA-65 alongside Ed25519. Agents paired before this version stop working until they are updated and paired again.

### Fixed

- SSH agent requests no longer start a sync. The next sync includes the request history.
- Recording or syncing SSH agent history no longer triggers or delays backups to your own S3-compatible bucket. Your next backup still includes that history.
- You can type your vault password as soon as you switch back to Unlock.
- If Vivaldi or another browser keeps focus in the address bar when Unlock loads, the vault password field is now the first tab stop on the page.

## 1.16.0 - 2026-12-27

### Added

- If an item changes elsewhere, you can review the changed fields, keep both versions or confirm an overwrite. If the item was deleted, you can save your draft as a new item.
- "Sync all" updates connected devices in one click and lists any that couldn't confirm the sync.
- Right-click a credential or a shared link to open its actions, or press and hold on a touchscreen. The "..." button opens the same menu.
- Press "l" to open the selected credential's menu and Escape to unselect the credential. In a menu, "j" and "k" move down and up, "h" closes it, and each item shows its own shortcut letter.
- Search directories by name and pin up to two per vault in this browser.
- "Deselect All" clears the entire selection, including entries hidden by search.

### Changed

- When you delete a directory, its credentials appear in Root. Offline edits still sync.
- Saved changes now sync automatically across connected devices.
- "Move to directory" opens a dialog with a search field instead of a dropdown.

### Fixed

- Plaintext JSON exports now exclude deleted credentials.
- You can type your vault password as soon as the Unlock tab opens.
- The login form now highlights each invalid website address with a red border.
- If your selected directory disappears, you can choose another directory or Root without losing your edits.
- Linking a new device no longer disconnects the others.
- A newly linked browser no longer gets stuck on "Connecting" when automatic backups are enabled.
- Linking and syncing work with your own signaling and STUN servers when you have no TURN server.
- Unlinking devices no longer requires Online Services when you use your own signaling and TURN servers and leave STUN empty.

## 1.15.0 - 2026-12-10

### Changed

- The Online Services prompt in the sidebar has a new look and lists share links and the SSH agent relay alongside sync and backups.
- The password generator has a simpler layout that shows every option and the password's strength.
- The password generator for logins remembers your settings on each device.
- Signing in to Online Services also uses a post-quantum key (ML-DSA-65). Your devices switch over on their own.

### Fixed

- Additional website addresses on a login have their own open button, like the primary one.
- Self-hosting: the Caddy, coturn and web images include current security fixes. Copy the new `caddy` and `coturn` image lines from `compose.yaml`, then pull and recreate those containers.

## 1.14.0 - 2026-12-04

### Added

- Search also looks at a login's website addresses, so `github` finds a login for github.com under any name. The new `url:` filter searches website addresses only.
- Import from Bitdefender SecurePass, including password-protected exports.

### Fixed

- Vaults take less browser storage. The app no longer keeps a second copy of each encrypted vault.
- Short pages, such as Download, no longer leave a white strip at the bottom on large screens.

## 1.13.0 - 2026-11-26

### Added

- The iOS app is on the App Store. Find it on the download page.
- The terms and privacy policy cover subscriptions bought through the App Store.

### Changed

- Marketing pages no longer load the vault's code, so they open faster.

### Fixed

- Creating or opening a share link that takes more than 10 seconds shows a warning to keep the page open. Other share requests give up after 30 seconds instead of waiting.
- Leaving the page while a shared secret is opening asks first. A reply that arrives after you leave no longer appears on another page.
- Authenticator codes with a period that doesn't divide a minute, such as 45 or 90 seconds, count down correctly. Copying a code copies a freshly generated one, and the period must be a whole number of seconds.
- Screen readers name the icon-only buttons in the credential view, the edit drawer, the password generator and the log inspector.

## 1.12.0 - 2026-11-15

### Added

- The Backup Center and the backup entry in the sidebar say when managed backups fail, and why. The warning stays until a backup succeeds.

### Changed

- Backup Center and Vault Settings open as full screens instead of dialogs. They share one layout with Security Report, Shared Links and the agent page: a back button, the title and the screen's actions in a fixed header.
- Vault Settings lists each setting as a row, with its value or button on the right.

### Fixed

- Managed backups no longer upload the same vault twice when the session renews during an upload.
- Using the SSH agent no longer uploads a managed backup for each request. The request history goes into the next backup.
- Locking an unchanged vault no longer uploads a managed backup.

## 1.11.0 - 2026-11-08

### Changed

- The password strength meter loads its scoring library the first time it appears, so pages without a meter load less code.

### Fixed

- Sync accepts STUN and TURN server URLs with an IP address, such as `turn:192.0.2.1:3478`.

## 1.10.0 - 2026-11-02

### Added

- The terms now cover what happens if Cryptex Industries closes.

### Fixed

- The password generator shows an error when copying fails, and a check mark on the copy button when it works.
- Sync skips a device that was linked before devices had sync IDs instead of failing on it. That device syncs again once it is relinked.
- Sync signs in to Online Services again only when the session has expired, not after every failed request.

## 1.9.0 - 2026-10-31

### Added

- Backup destinations in the Backup Center. After each change, the web app uploads an encrypted backup straight from the browser to the user's own S3-compatible buckets, such as AWS S3, Backblaze B2, Cloudflare R2, MinIO or Garage. The bucket keys sync with the vault to other linked devices, and the feature is free. Each device thins the backups in its own folder by age, like managed backups, or keeps them all.
- The Restore tab can list the backups in a bucket and restore one as a new vault.
- A new backup destinations guide covers bucket permissions, the CORS rule the web app needs, and restoring.
- Test connection checks a STUN, TURN or signaling server from the browser before it is saved.

### Changed

- Vault signaling lists the configured servers, and each one is saved on its own. It used to be one long form with a single Save button.
- Deleting a server that a linked device uses now shows a warning first.

### Fixed

- Sync now works with a STUN server entered as a `stun:` URL, and with a TURN server whose host is named `turn`, such as `turn:3478`. Sync used to build an invalid address for both.
- The captcha step no longer rejects managed-backup restores started in the Android app.
- A managed backup taken while the vault's security settings are changed or the Recovery Kit is rotated can now always be restored. Before, such a backup could pair the new settings with the old key and fail to restore.

## 1.8.1 - 2026-10-27

### Added

- The Android app is on Google Play. Find it on the Android download page.

## 1.8.0 - 2026-10-25

### Added

- A new browser can be set up by linking it to a device already in use. The Use invitation tab, offered instead of creating a vault, receives the vault, and the browser then gets its own master password.

### Changed

- If the receiving vault has its own Online Services account, linking now offers to keep or delete that account first. Linking into such a vault used to fail with "Unauthorized".

## 1.7.0 - 2026-10-21

### Added

- SSH key items. Generate or import Ed25519, ECDSA and RSA keys, copy or save the public key, and share a key through a one-time link.
- The web app approves SSH agent requests, and an agent can be paused or revoked from any linked device.
- A 14-day free trial of Online Services for new subscribers. Adding a card starts it. The card is charged when the trial ends unless the subscription is cancelled before then.

### Changed

- The vault can be open in only one browser tab at a time, and leaving it for another page of the site locks it after saving.

## 1.6.0 - 2026-10-15

### Added

- The account dialog shows what the plan includes. On the free plan it shows what Online Services adds and what it costs, instead of an empty billing card. Subscribers see each service with its allowance and how many linked devices they use.
- A new download page lists every way to get Cryptex Vault. The Android page explains how to install the app from our F-Droid repository.

### Changed

- Dialogs, menus and dropdowns in the web vault now use the dark theme, and Delete account and other destructive buttons are readable in it again.

## 1.5.0 - 2026-10-14

### Added

- Credential rules in the web app and extension now accept exact Android app associations such as androidapp://com.example.app. These associations stay separate from website matching.
- A new billing return page leads back to the web vault or Android app. A return button stays available if the browser blocks automatic navigation.
- A credential or any text can be shared through a link that opens once. The sender picks the fields, when the link expires and whether it needs a passphrase. The sending device encrypts it, and the key stays in the link, so the share server can't read the contents.
- Shared links shows every sent link and whether it was opened. It can be searched and filtered, and a link nobody has opened yet can be revoked. It syncs between linked devices.
- Self-hosters can run the open-source share server next to their web app and hand out creation tokens to the people who may send links.
- For subscriptions made through Google Play or the App Store, the account dialog says so and points to where the subscription is managed.

### Changed

- The device linking dialog now says "Verification words" instead of "Mnemonic", the same term the extension, Android app and documentation use.

### Fixed

- Device linking and synchronization now wait for delayed connection candidates instead of failing immediately. Pending failure timers are cleared when connections end or are replaced.
- Failures while deriving the password key now return a handled vault unlock error.

## 1.4.1 - 2026-09-25

### Added

- Vault credentials can be sorted by name in either direction, recently updated, or newest created. The web app remembers the choice in this browser.
- Linked devices can be managed from Account or the vault sidebar. A connection map and searchable list show each device and its links, including direct links that do not use Online Services.
- Vault Security can change the master password and extra key protection, generate a new vault recovery code, or rotate this device's encryption key. Key rotation issues a new recovery code. In the web app, the recovery code can also be used to set a new password.
- Self-hosting templates are available for the web app and its device-linking services, including secure TURN setup.

### Changed

- Device actions now make it clearer when a device is connecting, syncing, unlinking, or being removed. Sidebar quick actions also work with a long press on touch screens.
- When managed backups are enabled, security changes start a fresh backup. Older account restore points, including linked-device copies, can optionally be deleted after the upload succeeds. Downloaded backups are never deleted automatically and still use the password and recovery information they had when downloaded.
- Imports now show what will be added, skipped, or saved differently before the import is confirmed. More details from Bitwarden, 1Password, KeePass, LastPass, Chrome, and Firefox exports are carried over, and invalid files show clearer errors.
- Boolean custom fields now have an on/off switch in the web credential editor.

### Fixed

- Text in password and secret fields now stops before the show, copy, and generate icons instead of running underneath them.
- Synchronization handles simultaneous connections and disconnects more reliably. A failed vault save no longer appears as a successful sync, and secure custom relay server addresses now work.
- Backup Center now shows current coverage only after a backup has finished uploading.
- Vault transfers now verify the sending device before accepting the encrypted vault. Update the sending device if a new link reports that its transfer could not be authenticated.

## 1.4.0 - 2026-07-06

### Added

- Credentials can store multiple website rules with exact-host, parent/sibling domain, or safe wildcard matching.
- A new Backup Center provides encrypted downloads and optional Online Services managed restore points with backup status, history, and management controls. Local files can be restored, or a vault recovered on a fresh device, without replacing an existing vault, and the Recovery Kit can be rotated or replaced for future recovery.
- Choose how long the web vault waits before automatically locking after inactivity.
- Organize credentials into directories across the web app and extension, move multiple credentials at once, and preserve directories through imports, exports, and linked-device synchronization.
- Payments now stay inside Cryptex Vault with embedded monthly and yearly checkout, billing management, and clearer account and recovery flows.
- Vault protection now includes password-strength guidance, optional recovery phrases and additional protection keys, safer secret handling, and clearer setup and recovery controls.
- Import passwords from Cryptex Vault, Bitwarden, 1Password, KeePass, LastPass, Chrome, and Firefox using a guided preview, including during new vault setup.
- Linking and synchronization are now encrypted end-to-end with more reliable QR exchange, improved connectivity, and post-quantum message signing.

### Changed

- Online Services sessions now refresh and sign out more reliably, including when locking a vault or removing an account connection.
- Vault, account, recovery, and connected-device screens have been refined for clearer feedback.

### Fixed

- Older v2 vault backups can be restored and unlocked again without an invalid-version error.
- Production Online Services error logs no longer include request inputs or response details that may contain sensitive information.

### Removed

- Removed the unused Online Services feature-voting integration and outdated subscription perk listing.

## 1.3.0 - 2026-01-06

### Added

- Introduced a Log Inspector dialog for enhanced debugging and log management.
- Added an auto-confirm countdown to the Vault Lock dialog.
- Added a `showPasswordGenerator` prop to `FormInput` for optional password generator buttons, and removed the default generator from the vault unlock secret input.

### Changed

- Started unifying vault UI components for a more consistent experience.
- Added autofocus to the secret key input in the Unlock tab for faster entry.
- The `web` package version has been bumped to `v1.3.0`.
- Updated `.gitignore` to exclude extension build artifacts.

### Fixed

- Correctly reference the credentials list in `applyDiffs` so vault synchronization works properly.
- Added a short UI delay in the Unlock Vault dialog to improve responsiveness during unlock.
- Unified HTML5 quote escape sequences in `unlock.tsx` to avoid parsing inconsistencies.

## 1.2.0 - 2025-12-06

### Added

- QR code data can be copied in the in-vault linking dialog.
- Changelog dialog now highlights unseen releases.
- Implemented a new vault metadata editor in the Vault Manager.
- Implemented a credential generator dialog on every password input field.

### Changed

- Strip the linking configuration and devices from the generated backup.
- The `web` package version has been bumped to `v1.2.0`.

### Fixed

- Removed reliance on the nodejs Buffer class.

## 1.1.0 - 2025-08-03

### Added

- Added the `CHANGELOG.md` file (#5)
- Changelog dialog inside the application

### Changed

- Replaced `npm` with `pnpm` (#5)
- Changed the project structure to allow for browser extension collocation
- Bumped the dependency versions
- Stripe API integration now targets the latest version used by the account - not pinned to a specific version
- The `web` package version has been bumped to `v1.1.0`

## 1.0.2 - 2025-07-12

### Added

- Show a notification when the TURN server configuration is saved (#4)

### Changed

- Remove `console.error` calls when the credential list is rendering (#4)
- In-vault credential list item favicons now load lazily

### Fixed

- Make sure that the Vault Manager UI is refreshed when the last vault is removed (#4)
- In-vault dialog header title color has appropriate contrast
- In-vault number input control text color has appropriate contrast
- Signaling server configuration is now properly saved
- In-vault STUN/TURN/Signaling server configuration dialog UI elements now use appropriate colors

## 1.0.1 - 2025-07-11

### Added

- Show all tier perks in the account dialog, along with an icon indicating whether or not it is available in the current tier (#3)

## 1.0.0 - 2025-07-01

### Changed

- Redesigned the index page
- Redesigned the Vault Manager page
- Rewrote the synchronization logic
- Project made public

### Fixed

- Fix Stripe configuration so that it accepts promotional codes (#1)
- Fix QR decoding when linking outside vault (#2)
