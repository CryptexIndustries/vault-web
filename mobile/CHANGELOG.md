# Mobile changelog

Release notes for the Android and iOS apps. Each `mobile-vX.Y.Z` release and the Android & iOS tab of the changelog page show that version's section.

## 0.11.0 - 2026-12-31

### Changed

- The app and SSH agents sign their messages with post-quantum ML-DSA-65 alongside Ed25519. Agents paired before this version stop working until they are updated and paired again.

### Fixed

- SSH agent requests no longer start a sync. The next sync includes the request history.
- Recording or syncing SSH agent history no longer triggers or delays backups to your own S3-compatible bucket. Your next backup still includes that history.

## 0.10.1 - 2026-12-28

### Fixed

- Fixed the build failure that blocked the F-Droid release of 0.10.0.

## 0.10.0 - 2026-12-27

### Added

- If an item changes elsewhere, you can review the changed fields, keep both versions or confirm an overwrite. If the item was deleted, you can save your draft as a new item.

### Changed

- When you delete a directory, its credentials appear under "No directory". Offline edits still sync.
- Connected devices can now sync changes automatically through your phone, even if they aren't linked directly to each other.
- Vault filters, sorting and selection controls share the bottom toolbar.
- Tap + on the Devices tab and choose Online Services or your own servers. The app creates the invitation right away. Name the other device after it receives your vault.
- The gear next to + opens Connection settings so you can add your servers before linking.
- When you link a device, the app suggests verification words as you type and flags words it doesn't recognize.
- If linking fails, the app explains why and tells you whether to retry, change the connection or create a new invitation.
- The Android app starts faster and uses less memory.
- If a managed backup fails to download or subscription prices don't load, the retry button appears below the error message.
- Vault export errors appear above the export button.

### Fixed

- Plaintext JSON exports now exclude deleted credentials.
- "Sync all" now brings connected devices up to date in one tap. Devices that synced first used to miss changes from the others.
- The app no longer shows "Synced" before the other device saves your changes.
- The app stays responsive while it prepares an invitation, checks the 12 words, unlocks a vault or creates a password-protected share link.
- You can retry a managed backup restore or switch backup sources without starting recovery over.
- Leaving the unlock screen cancels a pending unlock. If the app can't save a vault upgrade, it reloads the last saved copy so you can try again.
- Linking and syncing work with your own signaling and STUN servers when you have no TURN server.
- Unlinking devices no longer requires Online Services when you use your own signaling and TURN servers and leave STUN empty.
- After a link through Online Services fails, the receiving phone asks for a new invitation instead of retrying the cancelled one.
- If you refuse camera access and later allow it in Android settings, you can scan invitations and agent pairing codes without reopening the screen.
- Auto-lock pauses while an invitation waits for another device, up to 15 minutes. It used to interrupt linking and leave an unused device on your account.
- On Android with animations off, buttons stay on screen when a sheet grows.
- Messages no longer cover buttons in confirmation dialogs. After deleting one backup, you can tap Delete all right away.

## 0.9.0 - 2026-12-10

### Changed

- Signing in to Online Services also uses a post-quantum key (ML-DSA-65). Your devices switch over on their own.
- The keyboard stays open while you scroll. Tap an empty area to close it.
- Confirmations and errors appear in the app's own sheets and messages instead of system dialogs.
- The password generator for logins remembers your settings on each device.
- When biometric unlock is on, the app asks for your fingerprint or face on launch, after the vault locks and when you pick another vault. Otherwise the master password field is ready to type in.
- Unlock screen errors, other than a wrong password or recovery code, appear as a message at the bottom of the screen instead of a box in the form.

### Fixed

- Additional website addresses on a login have their own open button, like the primary one.
- You can select and copy text in an item's notes.
- Messages no longer appear behind an open sheet or the keyboard.
- The loading spinner in a sheet hides the form behind it completely. Before, the form's text showed through faintly.
- Screen readers can close a dialog from the area around it.
- On Android phones with navigation buttons, the buttons no longer cover the unlock screen's tabs, and the bar behind them no longer turns white.
- Changing the length of a long generated password no longer freezes the app.
- The password generator in iOS AutoFill no longer shows a hyphen that isn't in the password when a long one wraps.
- Switching tabs on the unlock screen is faster, most noticeably with a large vault.
- After you restore a backup, the unlock screen opens with that vault selected.
- A damaged vault no longer hides your other vaults on the unlock screen, which marks it as damaged and explains how to get it back.
- Passkey requests no longer run out of time while you unlock your vault. The request screen shows how long is left, and an expired request tells you to try again.
- Leaving Cryptex Vault during a passkey or password request, with Back, Recents or the app icon, no longer leaves the browser or app unresponsive. Reopening Cryptex Vault from its icon keeps the request open.

## 0.8.0 - 2026-12-04

### Added

- Search also looks at a login's website addresses, so `github` finds a login for github.com under any name. The new `url:` filter searches website addresses only.
- Import from Bitdefender SecurePass, including password-protected exports.

### Changed

- Importing passwords starts with the app you're moving from. Tap it to choose its export file, check what will be added, then see what was imported. Creating a vault has its own Import step.

### Fixed

- While the app creates a vault, you can't remove or change the file chosen for import, so the new vault gets the logins shown on screen.

## 0.7.0 - 2026-11-26

### Added

- iOS support.

### Changed

- The password generator matches the one in iOS AutoFill.
- Subscribing has its own payment step. It shows whether Google Play or Stripe is waiting for you, checking the payment or confirming the membership.
- Account recovery says how many attempts it allows before you start, and explains in plain words why an attempt failed.
- Biometric unlock says "biometrics" instead of "fingerprint".

### Fixed

- If your Google account already has the subscription, the app says so and points you to Restore Google Play purchases.
- Account recovery no longer hangs after you confirm it.
- The accessibility fallback saves a field labelled as a username even when it uses the email keyboard, keeps a fill request while Android restarts the service, and reads web field labels in Chrome 155.
- Bottom sheets no longer stick at the screen edge when reduced motion is on.
- A failed snapshot download in the Backup Center shows its error inside the sheet.
- On tablets, forms, lists and the device panel no longer stretch across the whole screen, the list highlights the item open in the detail pane, and the unlinked-devices title fits in the device map.
- The Directories screen has a back button.
- A tab opened again while the previous tab switch was still animating no longer goes blank.
- Authenticator codes with a period that doesn't divide a minute, such as 45 or 90 seconds, count down correctly, and copying a code copies a freshly generated one.
- Creating a share link that takes more than 10 seconds shows a warning to keep the screen open. Other share requests give up after 30 seconds instead of waiting.

## 0.6.0 - 2026-11-15

### Added

- The Backup Center says when a managed backup or a backup destination fails, and why. A dot on the More tab and on the Backup Center row stays until backups work again.

### Changed

- The Backup Center opens on the vault's backup status and how much managed storage is used. Managed backups and backup destinations each have their own screen, and the backup history is on the managed backups screen.
- When managed backup storage is full, the app no longer retries every minute. It tries again after the next change to the vault or a tap on Back up now.
- SSH agents on a Mac show as macOS, and the pairing steps no longer assume the agent runs on Linux.

### Fixed

- Sync accepts STUN and TURN server URLs with an IP address, such as `turn:192.0.2.1:3478`.
- Saving a STUN or TURN server whose host is named `stun` or `turn`, such as `turn:3478`, keeps the host name.
- Using the SSH agent no longer uploads a managed backup for each request. The request history goes into the next backup.

## 0.5.1 - 2026-11-02

### Fixed

- Sync skips a device that was linked before devices had sync IDs instead of failing on it. That device syncs again once it is relinked.
- Sync signs in to Online Services again only when the session has expired, not after every failed request.

## 0.5.0 - 2026-10-31

### Added

- Backup destinations in the Backup Center. After each change, the app uploads an encrypted backup to the user's own S3-compatible buckets, such as AWS S3, Backblaze B2, Cloudflare R2, MinIO or Garage. Uploads go straight from the phone to the bucket, and the bucket keys sync with the vault. Each device thins the backups in its own folder by age, like managed backups do, or keeps them all.
- The restore screen can list the backups in a bucket and restore one as a new vault.
- The app is available in Croatian. It follows the phone's language by default and can be changed in the Settings, or with the EN/HR switch at the top of the first screen before a vault is created.

### Fixed

- Sync now works with a STUN server entered as a `stun:` URL in the web app, and with a TURN server whose host is named `turn`, such as `turn:3478`. Sync used to build an invalid address for both.
- Restoring a managed backup no longer fails at the captcha step, and each backup in the list shows its date and source device instead of a blank button.
- A managed backup taken while the vault's security settings are changed or the Recovery Kit is rotated can now always be restored. Before, such a backup could pair the new settings with the old key and fail to restore.
- On a new install, slow phones no longer show a blank screen after a vault is created, restored or unlocked.
- Pulling down at the top of a bottom sheet no longer swallows the next tap.

## 0.4.0 - 2026-10-25

### Changed

- The first screen's Link Vault tab is called Use invitation, the same name as in the web app and the Devices tab.
- Before signing up, the Account tab points to Use invitation, so a second device joins the existing account instead of creating a new one.
- When the receiving vault has its own Online Services account, the app explains that linking moves the vault to the sending device's account. The old account can be kept or deleted before linking. A Google Play subscription has to be cancelled in the Play Store.

## 0.3.0 - 2026-10-23

### Added

- SSH logins and git signing can be approved from the phone with `cryptex-agent`, the new keyless SSH agent for Linux. The agent pairs with a QR code and uses only the keys picked for it, and each of its requests can be approved, denied or paused.
- SSH keys are vault items, generated or imported, and can be shared through a one-time link.
- New subscribers get a 14-day free trial of Online Services.

### Fixed

- Exports, Recovery Kit sharing and autofill stop if the vault locks partway through. Account recovery warns first and offers a new Recovery Kit.
- Device linking shows a countdown and no longer hangs.

## 0.2.0 - 2026-10-14

### Added

- One-time share links for logins and text, with a list to track and revoke them.

### Changed

- Device linking shows each step as it happens.
- Clearer messages while a payment is confirmed.

## 0.1.0 - 2026-10-08

### Added

- First release. Passwords, passkeys and verification codes are stored in an encrypted vault on the device. It works locally without an account, or linked devices sync with the web app and browser extensions. Online Services are optional.
