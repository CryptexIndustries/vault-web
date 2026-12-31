# cryptex-agent changelog

Each `cryptex-agent-vX.Y.Z` release and the SSH agent tab of the changelog page show that version's section.

## 0.3.0 - 2026-12-31

### Changed

- The agent signs its messages with post-quantum ML-DSA-65 alongside Ed25519. After updating it and the Cryptex Vault app, run `cryptex-agent pair` again.

## 0.2.1 - 2026-12-27

### Changed

- Updated the agent's cryptography and system libraries. The Linux packages now use Go 1.26.12.

## 0.2.0 - 2026-11-09

### Added

- macOS support. The agent runs as a background service, and the approval screen shows the requesting program as it does on Linux.
- A Homebrew formula for macOS: `brew install cryptexindustries/tap/cryptex-agent`.

## 0.1.2 - 2026-10-26

### Fixed

- Cancelling a pairing or running `cryptex-agent unpair` no longer sometimes warns that the agent couldn't be removed from the relay when it already was.

## 0.1.1 - 2026-10-22

### Added

- First release. The agent holds no private keys: it sends each signing request to the Cryptex Vault device it was paired with, and only the signature comes back.
- Pairs with a QR code in the terminal and runs as a systemd user service.
