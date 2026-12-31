# Relay server changelog

Each `relay-server-vX.Y.Z` release and the Relay tab of the changelog page show that version's section.

## 0.2.0 - 2026-12-31

### Changed

- The relay requires post-quantum ML-DSA-65 signatures alongside Ed25519. Older agents and apps can't connect until they are updated, and agents have to be paired again.

## 0.1.1 - 2026-12-27

### Changed

- Rebuilt the relay with Go 1.26.12 and updated cryptography and system libraries.

## 0.1.0 - 2026-10-22

### Added

- First release of the relay behind the SSH agent. It carries end-to-end encrypted requests between agents and the devices that approve them, and can't read them.
