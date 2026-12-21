# Mobile E2E

The flows use Maestro against a dedicated debug-signed E2E APK. Native projects are
derived from `app.json` and local Expo modules; `mobile/android` is generated
and ignored. Check vendor-specific system screens on physical devices before release.

## iOS Simulator

`smoke`, `credentials`, `security`, `cloud`, `devices`, `account-recovery`,
`ssh-keys`, `backup-destinations`, `import-export`, `sync` and `ios-autofill`
run on an iOS Simulator. The other suites cover Android-only features. Maestro
needs Java and version 2.9.0, the release CI pins. `backup-destinations` and
`sync` also need Docker Compose. `cloud`, `devices` and `account-recovery` need
a build against the [cloud fixture](#cloud-fixture).

```sh
brew install openjdk
export MAESTRO_DEVICE=<Simulator UDID>
pnpm mobile:build -- --e2e --platform ios --device "$MAESTRO_DEVICE"
pnpm mobile:e2e -- smoke
pnpm mobile:e2e -- credentials
pnpm mobile:e2e -- security
pnpm mobile:e2e -- ssh-keys
pnpm mobile:e2e -- backup-destinations
pnpm mobile:e2e -- import-export
pnpm mobile:e2e -- sync
pnpm mobile:e2e -- ios-autofill
```

The iOS E2E build never shows the software keyboard, which would cover the
controls under test. `security` enrolls Face ID on the Simulator.

`import-export`, `ssh-keys` and the Files steps of `sync` are native XCUITests in
`e2e/fixtures/ios-transfer`. The share sheet's Save dialog and the file picker
are separate system apps that Maestro can't read. Maestro prepares each vault
and the script checks the saved files. Starting the native test backgrounds and
locks the vault, so the two can't take turns inside one screen. The test
relaunches the app with a keyboard, which is the only way XCUITest can type.
Each run leaves its uniquely named test files under On My iPhone, because
deleting them behind the Files service stalls its screens. The names count down,
so the newest run's files sort first and the picker never has to scroll.

`ios-autofill` tests the AutoFill extension. It has its own name because
Android's `autofill` suite runs the Android flows. Maestro creates a vault with
a login and a verification code, then turns on biometric unlock and copying
codes after a fill. The `AutofillTests` XCUITest then:

- turns Cryptex Vault on in Settings and waits for its setup screen to end,
- cancels the fill sheet and checks the page stayed empty,
- checks the fill sheet lists nothing before Face ID, then fills a login from
  the Passwords key after the destination review an HTTP page gets, and the
  script reads the copied code with `simctl pbpaste` as soon as the test
  reports the fill,
- on Android's passkey page over HTTPS, which verifies each registration and
  signature, creates two passkeys and checks that a duplicate is refused,
- signs in with the one passkey the page allows, from a list that also offers
  the website's login, and picks one of two passkeys when the page allows any,
- on the HTTPS copy of the login page, fills the login after adding the
  website to it, then adds a login with a generated password from the fill
  sheet,
- saves a new login and an update to an existing one from the save prompt,
- unlocks the app and checks the notice, the new logins and passkeys, and the
  updated password.

The script enrolls Face ID and serves the login pages on port 43120
(`CRYPTEX_E2E_IOS_AUTOFILL_PORT`). It serves them over HTTPS on the next port,
with a certificate it makes for each run and adds to the Simulator's trusted
roots. The test asks it to match Face ID or read the clipboard by creating
files in a temporary folder. Face ID matches only while the test asks for it,
so the test can check what shows before the match. After the Maestro setup the
script turns the Simulator's software keyboard back on, since only the full
keyboard has the Passwords key.

The suite doesn't check suggestions above the keyboard or filling a
verification code. Both need the system's AutoFill identity store, which
never starts on the Simulator. iOS's sign-in sheet can't list the passkeys
for the same reason, so the test picks "More from Cryptex Vault" there. A code
field's number pad has no Passwords key, and its AutoFill menu opens only
Apple's Passwords. Check those on a device. The save steps need a Simulator on
iOS 26.2 or later.

It also doesn't check AutoFill from a text field's menu (iOS 18 and later) or
the passwords the extension suggests for a new account (iOS 26.2 and later).
Both work on the Simulator, so check them there by hand. For the menu,
long-press a text field and choose AutoFill, then Passwords, then Cryptex
Vault. For suggested passwords, focus a field with
`autocomplete="new-password"` to get iOS's strong password sheet.

`backup-destinations` uses Garage's plain loopback http port on a Simulator,
because iOS rejects the 100-year validity of the test certificate.

Use `--profile preprod` consistently for preproduction builds and E2E commands.
If the existing native project belongs to another profile, back it up with
`--regenerate-native`; see [the mobile README](../README.md).

Only the E2E build disables screenshot blocking in the main activity so Maestro
can inspect the vault window. Regular development and production builds keep
Android secure-window protection enabled from activity creation. The credential
request relay remains protected in every build.

```sh
export MAESTRO_DEVICE=emulator-5554
pnpm mobile:build -- --e2e
adb -s "$MAESTRO_DEVICE" install -r -t mobile/android/app/build/outputs/apk/e2e/app-e2e.apk
pnpm mobile:e2e -- smoke --device emulator-5554
```

The E2E build passes `--no-clean` when updating the existing Android project.
Expo still rewrites plugin-managed files and can recreate a malformed native tree;
back up manual native edits and keep durable changes in plugins/modules.

Use Android 11 or newer for the conventional autofill suite. The deterministic
flows run on a dedicated emulator; also check inline and popup suggestions on a
physical device before release. Start
`pnpm mobile:e2e -- fixture` and run
`adb -s "$MAESTRO_DEVICE" reverse tcp:43110 tcp:43110` for the deterministic login pages.
Unlock the Android device before starting Maestro; a first-boot lock screen
prevents its instrumentation from starting.
On an emulator with a physical keyboard configured, enable its software keyboard
before testing so Maestro's keyboard dismissal does not navigate Back:

```sh
adb -s "$MAESTRO_DEVICE" shell settings put secure show_ime_with_hard_keyboard 1
```

Set the intended device once, then choose a suite. Every device suite requires
`--device`, `MAESTRO_DEVICE`, or `ANDROID_SERIAL`; none silently selects a device.
Set `CRYPTEX_E2E_PROTECTED_DEVICE` to a serial that must remain untouched; device
commands reject that serial before invoking ADB. This guard has no implicit
protected serial: export it explicitly for each session.
`pnpm mobile:e2e -- --help` lists every suite.
CI pins Maestro 2.9.0 and verifies the upstream archive checksum before extraction.

```sh
export CRYPTEX_E2E_PROTECTED_DEVICE=protected-device-serial
export MAESTRO_DEVICE=emulator-5554
pnpm mobile:e2e -- smoke
pnpm mobile:e2e -- credentials
pnpm mobile:e2e -- autofill
pnpm mobile:e2e -- autofill-app-association
pnpm mobile:e2e -- autofill-coverage
pnpm mobile:e2e -- autofill-provider-password
pnpm mobile:e2e -- autofill-accessibility
pnpm mobile:e2e -- provider-auto-lock
pnpm mobile:e2e -- passkeys
pnpm mobile:e2e -- security
pnpm mobile:e2e -- cloud
pnpm mobile:e2e -- devices
pnpm mobile:e2e -- account-recovery
pnpm mobile:e2e -- import-export
pnpm mobile:e2e -- ssh-keys
pnpm mobile:e2e -- ssh-agent
pnpm mobile:e2e -- backup-destinations
```

Maestro options can follow the suite, for example
`pnpm mobile:e2e -- smoke --include-tags quick`. Results stay under
`mobile/e2e/results`. The fixture and target helpers do not need a device.

The same runner exposes native checks:

```sh
pnpm mobile:e2e -- qr
pnpm mobile:e2e -- native --device emulator-5554
pnpm mobile:e2e -- crypto --device emulator-5554
pnpm mobile:e2e -- crypto-audit --apk mobile/dist/cryptex-vault-unsigned.apk
```

Build a development or E2E APK first to generate the Android project. The crypto
journey builds a separate test-only `com.cryptex.vault.cryptotest` APK, not a
publication release. It rebuilds `mobile/android/app/build/outputs/apk/e2e/app-e2e.apk`
and leaves production APKs under `mobile/dist` untouched. The artifact audit checks
a production APK built separately with `pnpm mobile:build`, or
`pnpm mobile:build -- --unsigned` for reproduction.

## Backup destinations suite

`pnpm mobile:e2e -- backup-destinations` starts a throwaway Garage in Docker,
makes a bucket with a read-write and a read-only key, and forwards Garage's
https proxy to the device with `adb reverse`. The app reaches it at
`https://127.0.0.1`; only E2E builds trust the proxy's test CA
(`e2e/garage/tls/ca.pem`), so install a fresh E2E APK after it changes.
Between the Maestro phases, the runner lists the bucket to check what the app
uploaded or deleted.

The phases add a destination (an http endpoint that isn't loopback and the
read-only key both fail first) and upload after a vault change. Then a change
waits to upload while the app is stopped, sent to the background or locked:
the stopped one goes up after the next unlock, the other two at once. The
suite then backs up on demand, pauses and resumes, changes the master
password with key rotation and deletion of older backups, and removes the
destination. A backup planted in another device's folder must survive the
deletion. The restore phase opens this device's remaining backup in a clean
installation with the read-only key; the old password fails and the new one
opens it. The last phase plants the web and extension backups from
`e2e/fixtures/backups/` in other devices' folders and restores each one.

Uploads wait 30 seconds after a change, so the suite takes about 20 minutes. Set
`E2E_GARAGE_PORT`, `E2E_GARAGE_ADMIN_PORT` and `E2E_GARAGE_TLS_PORT` if the
default ports 3910, 3913 and 3943 are taken.

## Conventional autofill suite

Build and install the small native target app before running the suite:

```sh
pnpm mobile:e2e -- target
adb -s "$MAESTRO_DEVICE" install -r -t mobile/e2e/fixtures/autofill-target/app/build/outputs/apk/debug/app-debug.apk
pnpm mobile:e2e -- autofill --device emulator-5554
```

The suite covers browser login, locked-vault return, TOTP clipboard handoff,
browser registration saving, cross-origin frame isolation, native-app
association warnings and cancellation, search across the vault, native
registration saving, password updates, inline suggestions, and the standard
Android fallback presentation. The target app is test-only and is not linked
into the Cryptex Vault APK.

Use a dedicated test device and Chrome profile because Playwright can access
other tabs while connected. Chrome can hide page content from Maestro, so the
five browser suites use Playwright for web pages and Maestro for Android
prompts and Cryptex Vault. Run them with `pnpm mobile:e2e`. The test runner
connects Playwright to Chrome for each web step and removes the port forward
afterward.

Chrome may require `enable-autofill-virtual-view-structure` for third-party
autofill. The browser setup flow enables it when needed, then selects
**Autofill using another service** in Chrome settings.

The application-association journey separately verifies one-time filling,
explicitly remembering an unmatched app, exact matching on the next request,
the retained safety confirmation, persisted credential targets, and isolation
between native package associations and website-origin matching.

The coverage suite separately captures both Android suggestion
presentations and exercises exact-host, parent-domain, and safe-wildcard rules
against offline test-app forms that publish synthetic HTTPS origins. Run the
opt-in live registration regression with
`pnpm mobile:e2e -- autofill-live-registration`; it uses sample data on the public
test form and verifies that the separate email survives the save review.

The separate Credential Manager password suite exercises password creation,
retrieval, and cancellation through the native test target. Select Cryptex Vault
as the device's credential provider before running it. The command requires
`MAESTRO_DEVICE` so it cannot silently select another connected device.

The accessibility suite requires an explicit `MAESTRO_DEVICE` and fails closed
when it is absent. It enables the optional service through Android settings,
then uses fixture forms that opt out of Autofill Framework participation. It
covers the disclosure and system opt-in, one-time fill and remembered package
association, OTP-only filling from an already-unlocked vault, explicit
save/update review with separate email and username fields, locked-vault
return, cancellation without fill, and cross-origin frame review. System
wording differs between vendors. The setup handles API 35 and API 36
service-selection labels. Other devices may use different wording.

Android hides each accessibility service's overlay from other services.
Maestro can also prevent Cryptex Vault from receiving focus events, so the
suite runs in 15 phases. Between phases, the runner uses `curl` to ask Playwright
to focus the browser field by label. For native fields and prompts, it scales
coordinates from the 1080×2400 emulator profile. It checks for the overlay
before tapping the Cryptex Vault button at the bounds Android reports. In
the picker, it finds controls by their labels and bounds.

Cancelling a cross-site fill must leave every field empty. After approval,
the page and visible frame must contain the selected username and password.
Each off-screen field must either match the selected value or stay empty.

## Biometrics and auto-lock

Use a disposable emulator with a genuine enrolled fingerprint. If its system
fingerprint enrollment screen crashes, choose another image.

A secure Android screen lock is required for authentication-bound Keystore and
SecureStore keys and genuine fingerprint enrollment. The scripted security and
passkey journeys also require an enrolled fingerprint; a PIN alone is insufficient.
See Android's [authentication-required key documentation](<https://developer.android.com/reference/android/security/keystore/KeyGenParameterSpec.Builder#setUserAuthenticationRequired(boolean)>)
and [emulator fingerprint commands](https://developer.android.com/studio/run/emulator-console#fingerprint).

The Android screen-lock PIN is separate from the Cryptex vault master password.
Android uses its PIN for the lock screen, fingerprint enrollment confirmation,
and device-credential authentication. Passkey user verification permits Android's
device-credential fallback. Vault creation, password unlock and enabling biometric
unlock still use the vault's own master password; a device PIN does not replace it.

```sh
export CRYPTEX_E2E_PROTECTED_DEVICE=protected-device-serial
export MAESTRO_DEVICE=emulator-5554
export ANDROID_SERIAL="$MAESTRO_DEVICE"
export CRYPTEX_E2E_DEVICE_PIN=123456
export CRYPTEX_E2E_FINGER_ID=1
bash mobile/e2e/enroll-emulator-fingerprint.sh
pnpm mobile:e2e -- security
pnpm mobile:e2e -- passkeys
```

The enrollment helper defaults `CRYPTEX_E2E_DEVICE_PIN` to `123456` and requires
at least six digits when enrollment is needed. It verifies that PIN against an
existing screen lock or sets it on a device without a credential. It cannot
replace an unknown existing PIN. An already-enrolled fingerprint makes the helper
return immediately, so that shortcut does not verify the PIN. Record the actual
PIN when preparing a new reusable test AVD rather than assuming the default.

The security and passkey commands supply genuine `emu finger touch 1` events
while Maestro runs and require an enrolled fingerprint. `CRYPTEX_E2E_FINGER_ID`
defaults to `1` and selects another already-enrolled ID when overridden. The
biometric runner does not enter a PIN or enroll a fingerprint. Unlock the Android
screen before starting the suite, and use the recorded PIN if Android requests it.
Android BiometricPrompt, Keystore and SecureStore behavior remain unchanged.

The standard E2E vault master password is `CorrectHorseBatteryStaple42`.
The sync receiver uses `ReceiverHorseBatteryStaple42`; web-transfer checks
use `WebHorseBatteryStaple42`. These fixture passwords belong to their respective
vaults and are never Android screen-lock PINs.

The separate `provider-auto-lock` command creates its own password credential,
sets one-minute auto-lock, waits for expiry, verifies the vault is locked, and
unlocks the original pending Credential Manager request. It checks refreshed
entries and the exact returned username and password, then verifies a second
fresh request returns the same password.

## Import, export and restore

Install the native target fixture before `import-export`. Its Android share
receiver saves the actual exported bytes into Downloads; the journey uses
DocumentsUI to restore the encrypted `.cryx` file and import readable JSON into
a separate empty vault. It rejects an incorrect restore password, checks
credential fields including the password, and checks restored data after an app
restart. The share receiver belongs only to the separate test APK.

## SSH keys

`ssh-keys` also needs the native target fixture, for its share receiver, and
`ssh-keygen` on the host. The runner pushes the encrypted fixture key
`ed25519-aes256-ctr.key` into Downloads. The journey generates a key, imports
the fixture through DocumentsUI with a wrong and then the right passphrase,
copies the public key, saves the private key with a passphrase, and checks the
SSH keys filter and search. It then pastes the copied public key into the import
field to confirm the clipboard holds the fixture's `.pub` line. Afterwards the
runner pulls the captured file and checks that it is encrypted and that
`ssh-keygen -y` with the export passphrase gives the fixture's public key.

## SSH agent

`ssh-agent` needs Go, `ssh-keygen`, `ssh-add` and `script` (util-linux) on the
host. `e2e/run-ssh-agent.mjs` builds `relay-server` and `cryptex-agent` from
`services/`, starts the relay in token mode on `127.0.0.1:43112` (set
`CRYPTEX_E2E_RELAY_PORT` to change it) and forwards that port to the device
with `adb reverse`, so the phone and the agent reach the relay at the same
origin. The agent gets its own temporary `HOME` and XDG directories.

The runner first runs `flows/ssh-agent-setup.yaml`, which creates a vault with
one SSH key. Only then does it start `cryptex-agent pair`, because a pairing
code lasts three minutes and the setup can take most of that on a freshly
booted emulator. It passes the pairing code and relay token to
`flows/ssh-agent.yaml`. The flow pastes the code, enters the token for the
self-hosted relay and connects; the
runner presses Enter on the agent once it shows the confirmation code. It then
runs `cryptex-agent run` and two `ssh-keygen -Y sign -n file` requests: the
flow approves the first, which the runner checks with `ssh-keygen -Y verify`,
and denies the second, which must fail. The flow revokes the agent and the
runner checks that `cryptex-agent status` reports it. Everything it started is
stopped and its temporary files are removed when it ends.

```sh
pnpm mobile:e2e -- ssh-agent --device emulator-5556
```

## Sync

`sync` links the phone with the web app in both directions. First the browser
invites and the phone joins, then the phone invites and the browser joins.
After each link, an edit syncs each way, including a password change.
`e2e/web-sync.spec.mts` drives the browser with Playwright and runs the Maestro
flows for the phone. The runner starts the production web app and the
signaling and TURN servers from `compose.e2e.yaml` on loopback. The command
needs Docker Compose and one device:

```sh
pnpm mobile:e2e -- sync --device emulator-5554
```

On Android, the runner reverses the signaling and TURN ports onto the device,
and the test pushes the web app's invitation to Downloads with `adb`. The phone
shares its own invitation to the native target fixture, which saves it in
Downloads. Install the fixture as for the
[conventional autofill suite](#conventional-autofill-suite). On iOS, the native
tests handle the Files steps. Both sides relay through TURN over TCP, because
Docker Desktop drops UDP replies on loopback and a firewall can refuse direct
connections.

The test adds the servers in **Connection settings** on the Devices tab.
It then taps **Link a device** and **With your own servers** to create the
invitation.

After each edit, the test uses the linked device's **Sync now**. Sync runs on
its own when the connection opens, but later edits don't push by themselves.
The setup turns **Auto-lock** to **Off** in the Security screen so waits and
restarts don't interrupt linking. The security and auto-lock suites keep their
own settings. Before it syncs, the inviting phone also opens its saved
connection and checks the separate signaling, STUN and TURN roles. It edits the
display name, discards the edit, and checks that reopening the settings still
shows the original name.

## Cloud fixture

Build the E2E APK against the included loopback fixture:

```sh
EXPO_PUBLIC_CLOUD_ENABLED=true \
  EXPO_PUBLIC_ONLINE_SERVICES_API_URL=http://localhost:43111 \
  EXPO_PUBLIC_PUSHER_APP_KEY=e2e \
  EXPO_PUBLIC_PUSHER_APP_HOST=localhost \
  EXPO_PUBLIC_PUSHER_APP_PORT=43111 \
  EXPO_PUBLIC_PUSHER_APP_TLS=false \
  EXPO_PUBLIC_TURNSTILE_SITE_KEY='' pnpm mobile:build -- --e2e
pnpm mobile:e2e -- cloud --device emulator-5554
```

The cloud command starts the disposable fixture when its port is free, or reuses
an existing instance after checking its identity. It refuses another service on
that port. It reverses the selected device's port and stops only a fixture it
started. `CRYPTEX_E2E_CLOUD_PORT` changes the port; the APK must use the matching
URL. `pnpm mobile:e2e -- cloud-fixture` runs the fixture manually.

The fixture verifies real signed authentication challenges and upload checksums,
rotates refresh tokens and stores actual encrypted backup bytes in memory.
Disposable accounts receive backup entitlement. The cloud journey creates an
account, saves its Recovery Kit, enables backups, uploads an encrypted vault,
inspects backup history and deletes its snapshots. Through the fixture's
`/fail-next`, it also refuses one upload as a full account would and fails one
download. It checks that the Backup Center reports full storage until a deleted
backup makes room, and that the download error shows inside the snapshot sheet.
The fixture accepts the signaling connection but never answers an invitation.
The tests use local accounts and storage. Host contract tests live in
`fixtures/online-services.test.mjs`.

Sign-up ends on the payment step. On Android, requesting the fixture's
synthetic Stripe Checkout marks the account paid. The flow returns from the
browser without a return link, and the app finds the payment and welcomes the
new member. iOS sells through the App Store, which can't take a payment against
the fixture, so the payment step shows Payment not completed and the flow taps
Not now. The account stays on the free plan, which the fixture still entitles to
backups and devices.

`pnpm mobile:e2e -- account-recovery` registers an account, notes its User ID,
disconnects the vault and recovers the account with the fixture's Recovery Kit
phrase. A Kit with an unknown User ID is refused first.

To cover the human check, serve its page from the production web app with
Cloudflare's always-pass test key, and build against both:

```sh
E2E_TURNSTILE_SITE_KEY=1x00000000000000000000AA docker compose \
  --file compose.e2e.yaml --file web/e2e/compose.host-servers.yaml \
  up --detach --wait web
EXPO_PUBLIC_CLOUD_ENABLED=true \
  EXPO_PUBLIC_ONLINE_SERVICES_API_URL=http://localhost:43111 \
  EXPO_PUBLIC_APP_URL=http://localhost:4174 \
  EXPO_PUBLIC_TURNSTILE_SITE_KEY=1x00000000000000000000AA \
  pnpm mobile:build -- --e2e
pnpm mobile:e2e -- cloud --device emulator-5554
```

On Android, also run `adb reverse tcp:4174 tcp:4174`. The check loads from
Cloudflare, so the run needs internet access. Sign-up continues only with the
check's token, so a passing run shows the check opened over the sign-up sheet.
With the web key `3x00000000000000000000FF`, the check stays on screen until
you tap it.

## Account devices fixture

Use the same loopback APK configuration as the cloud suite, then run
`pnpm mobile:e2e -- devices --device emulator-5554` on a disposable phone-sized
emulator. The runner starts a separate fixture scenario that seeds two account
peers and a recorded relationship after real registration and signed login.
Stop an existing cloud fixture before switching scenarios; the runner checks
its health response and rejects a scenario mismatch.

The flow opens both device and connection sheets, checks the map legend and its
animation toggle, switches between Connections and List, checks Cancel and the
sheet's Back button return to the originating view, and dismisses device details
with Android Back. It verifies that account-only
relationships have no invented local sync controls and that exactly one unlink
scope is selected. It also creates and cancels a root invitation, checks temporary
registration cleanup, searches by device ID, promotes and demotes a peer, unlinks
a relationship while preserving its account device, removes that device, checks
the last-root guard, and demotes the current device. The sync suite
separately covers live transport and local link controls. Both suites dismiss the
phone's details sheet explicitly.

## Hosted billing against Stripe TEST mode

This is a separate live test using the real Online Services API and Stripe TEST
mode, not the entitled cloud fixture above. Use a disposable vault/account and a
dedicated emulator. Confirm the backend uses TEST keys and TEST prices, and that
Stripe CLI forwards TEST webhooks to its `/api/payments` route. Do not copy keys,
tokens, recovery phrases or provider session URLs into committed test files.

Run the web app on port 3000 and the backend on 3001. The backend's
`NEXT_PUBLIC_APP_URL` must point to the web app (`http://localhost:3000` here),
which serves both the mobile Turnstile bridge and `/billing/return`. Register through the normal mobile UI;
local captcha testing requires Cloudflare's official test keys in both apps.

```sh
export MAESTRO_DEVICE=emulator-5554
export CRYPTEX_E2E_PROTECTED_DEVICE=protected-device-serial
EXPO_PUBLIC_APP_URL=http://localhost:3000 \
  EXPO_PUBLIC_ONLINE_SERVICES_API_URL=http://localhost:3001 \
  EXPO_PUBLIC_CLOUD_ENABLED=true \
  pnpm mobile:build -- --e2e --profile production
adb -s "$MAESTRO_DEVICE" install -t mobile/android/app/build/outputs/apk/e2e/app-e2e.apk
adb -s "$MAESTRO_DEVICE" reverse tcp:3000 tcp:3000
adb -s "$MAESTRO_DEVICE" reverse tcp:3001 tcp:3001
```

Use `--regenerate-native` when the existing native project belongs to a different
profile, following the mobile README's backup instructions. For preproduction,
use `--profile preprod` for the build and its matching package. The fixed return
targets are `mobile-production` (`cryptex`) and `mobile-preprod`
(`cryptex-preprod`); never configure an arbitrary return URL.

Verify these steps through the app and the actual system browser:

1. Create a fresh vault, register Online Services, acknowledge the Recovery Kit,
   and record the initial **Standard** membership.
2. Choose **Monthly**, tap **Upgrade membership**, and confirm hosted Stripe
   **Sandbox** checkout at the configured monthly price. Use Stripe's merchant
   Back control; it must return to the app with membership still Standard.
3. Set vault auto-lock to **1 minute**, choose **Yearly**, open checkout, and leave
   the browser active for more than 65 seconds. Cancel through Stripe, unlock
   with the vault's actual master password, and confirm return to Account.
4. Submit a monthly TEST payment using Stripe's public test card
   `4242 4242 4242 4242`, a valid future expiry, synthetic name/email and test CVC.
   Confirm browser return (unlock if needed), then **Premium**, renewal details,
   **Manage membership**, and **Your membership is active.** Verify the matching
   paid TEST webhook and subscription in the backend; a return query alone is
   never payment evidence.
5. Open **Manage membership**, confirm Stripe Customer Portal **Test mode** and
   the paid subscription, then use its merchant Return control. The app must
   return to Account and refresh membership.

Store generated APKs, XML/screenshots and private backend evidence outside Git.
Remove the owned device's reverses and stop it after testing, preserving AVD
data; restore any temporary backend URL configuration.

## Passkey suite

Use an Android 14/API 34 or newer physical device with a current browser. From
Cryptex Vault's More → Autofill screen, select **Passkey provider** and enable
Cryptex Vault once before running the suite. Start the local fixture
server and expose port 43110 to the device using the same setup as the
conventional browser tests.

Older emulator Chrome builds may use a legacy Google Play Services passkey
path that does not offer third-party credential providers. When upgrading
Chrome, install its matching Trichrome library first to avoid a missing
shared-library error. Install both only on the selected disposable device:

```sh
adb -s "$MAESTRO_DEVICE" install -r /path/to/TrichromeLibrary.apk
adb -s "$MAESTRO_DEVICE" install -r /path/to/Chrome.apk
```

Set `MAESTRO_DEVICE` to the intended device ID before running
`pnpm mobile:e2e -- passkeys`. The command fails closed when no device is specified
so a second connected device cannot be selected accidentally. The suite runs
one ordered Credential Manager journey so each step uses credentials created by
the previous step. It covers:

- two ES256 discoverable passkey registrations and encrypted-vault persistence;
- `allowCredentials` filtering and selection between multiple discoverable
  accounts;
- direct assertion after Android has already selected an exact passkey;
- `excludeCredentials` returning `InvalidStateError` for a duplicate;
- user cancellation returning control to the requesting browser;
- a locked-vault authentication action followed by assertion;
- passkey account metadata in vault search and the RP ID in item details;
- browser verification of ES256 signatures, challenges, exact origin, RP hashes,
  user verification, credential identity and counters.

System credential-provider screens vary by device vendor, so the one-time
provider enablement remains an explicit physical-device prerequisite rather
than a non-idempotent Maestro tap. The emulator runner supplies the enrolled
fingerprint for each ceremony. On a physical device, set `MAESTRO_DEVICE`, run
the flow through the Chrome helper from the repository root, and approve each
prompt manually.

```sh
source mobile/e2e/profile-env.sh
node mobile/e2e/run-chrome.mjs maestro --device "$MAESTRO_DEVICE" test \
    "${maestro_profile_args[@]}" mobile/e2e/flows/passkeys.yaml
```

`tests/android-passkeys.test.ts` checks WebAuthn encoding, signatures, malformed
input, RP and credential filtering, duplicate exclusion and caller-client-data
hashes.

## Manual acceptance

Run these checks on disposable vaults before release, including a physical
device. Use [the autofill acceptance matrix](AUTOFILL_PHYSICAL_DEVICE.md) for
provider and browser checks.

- Exercise first-time Create, Restore and Link on small screens, with larger
  text and TalkBack. Keep each focused field above the keyboard; check Next/Done,
  reveal/hide, cursor position and remasking on blur or background.
- Stage an initial import, inspect its preview, remove or replace it, then create
  the vault and check the imported items. Try malformed files and cancellation.
- Restore local and managed backups, then unlock with password and recovery code.
  Check wrong credentials, unsupported protection factors, recovery reset and
  interruption without replacing an existing local vault.
- Receive a link by QR, file and paste. Scan with a physical camera, deny camera
  permission, cancel the file picker, and try malformed invitations and wrong
  phrases. Check sender-not-started guidance and transfer interruption.
- Complete a two-device transfer, acknowledge linked recovery details, save,
  relaunch and unlock with the receiver's password and recovery code. Cancel or
  terminate the process after transfer and during recovery acknowledgement;
  check that the saved state and recovery choices remain understandable.

## Results

Maestro JUnit reports are written to `mobile/e2e/results`. Native JVM and
instrumentation reports are under the credentials module's generated
`android/build` directory. Record the source revision, APK identity, device and
suite with each run; rerun affected journeys after profile or native changes.
