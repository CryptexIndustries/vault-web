import { BinaryReader } from "@bufbuild/protobuf/wire";

/** Reads the name from VaultMetadata that is too damaged to decode, or throws. */
export function readDamagedVaultName(metadata: Uint8Array): string {
    const reader = new BinaryReader(metadata);
    for (;;) {
        const [field, wireType] = reader.tag();
        if (field === 3) return reader.string();
        reader.skip(wireType);
    }
}
