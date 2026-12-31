import { ed25519 } from "@noble/curves/ed25519.js";
import { concatBytes } from "@noble/hashes/utils.js";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { SIGN_PUBLIC_KEY_SIZE } from "./identity";

/**
 * Both signatures must verify over the same input. The byte order matches
 * services/internal/agentproto/sign.go.
 */

const ED25519_PUBLIC_KEY_SIZE = ed25519.lengths.publicKey!;
const ED25519_SIGNATURE_SIZE = ed25519.lengths.signature!;
const ED25519_SEED_SIZE = ed25519.lengths.seed!;
const SIGNATURE_SIZE = ED25519_SIGNATURE_SIZE + ml_dsa65.lengths.signature!;
export const MLDSA_SEED_SIZE = ml_dsa65.lengths.seed!;

const HYBRID_CONTEXT = new TextEncoder().encode("cryptex-agent/v2 hybrid");

/** The 32-byte seeds of a hybrid signing key. */
export type SigningSeeds = {
    signSeed: Uint8Array;
    mldsaSeed: Uint8Array;
};

// Avoid repeating ML-DSA key generation on every request.
const mldsaKeys = new WeakMap<Uint8Array, ReturnType<typeof ml_dsa65.keygen>>();

function mldsaKeysOf(seed: Uint8Array) {
    let keys = mldsaKeys.get(seed);
    if (!keys) {
        keys = ml_dsa65.keygen(seed);
        mldsaKeys.set(seed, keys);
    }
    return keys;
}

export function signPublicKey(seeds: SigningSeeds): Uint8Array {
    return concatBytes(
        ed25519.getPublicKey(seeds.signSeed),
        mldsaKeysOf(seeds.mldsaSeed).publicKey,
    );
}

/** ML-DSA-65 uses randomized signing by default. */
export function hybridSign(
    seeds: SigningSeeds,
    message: Uint8Array,
): Uint8Array {
    return concatBytes(
        ed25519.sign(message, seeds.signSeed),
        ml_dsa65.sign(message, mldsaKeysOf(seeds.mldsaSeed).secretKey, {
            context: HYBRID_CONTEXT,
        }),
    );
}

export function hybridVerify(
    publicKey: Uint8Array,
    message: Uint8Array,
    signature: Uint8Array,
): boolean {
    if (
        publicKey.length !== SIGN_PUBLIC_KEY_SIZE ||
        signature.length !== SIGNATURE_SIZE
    )
        return false;
    return (
        ed25519.verify(
            signature.subarray(0, ED25519_SIGNATURE_SIZE),
            message,
            publicKey.subarray(0, ED25519_PUBLIC_KEY_SIZE),
            { zip215: false },
        ) &&
        ml_dsa65.verify(
            signature.subarray(ED25519_SIGNATURE_SIZE),
            message,
            publicKey.subarray(ED25519_PUBLIC_KEY_SIZE),
            { context: HYBRID_CONTEXT },
        )
    );
}

export function revocationSigningSeeds(
    revocationSeed: Uint8Array,
): SigningSeeds {
    return {
        signSeed: revocationSeed.subarray(0, ED25519_SEED_SIZE),
        mldsaSeed: revocationSeed.subarray(ED25519_SEED_SIZE),
    };
}
