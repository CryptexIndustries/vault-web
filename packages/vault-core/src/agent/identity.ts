import { sha256 } from "@noble/hashes/sha2.js";
import { concatBytes, utf8ToBytes } from "@noble/hashes/utils.js";

// Vault sync checks the Ed25519 and ML-DSA-65 fields without loading the signers.
export const SIGN_PUBLIC_KEY_SIZE = 32 + 1952;
export const REVOCATION_SEED_SIZE = 32 + 32;
export const RELAY_ID_SIZE = sha256.outputLen;

export function relayId(signPublicKey: Uint8Array): Uint8Array {
    const context = utf8ToBytes("cryptex-agent/v2 relay id\x00");
    return sha256(concatBytes(context, signPublicKey));
}
