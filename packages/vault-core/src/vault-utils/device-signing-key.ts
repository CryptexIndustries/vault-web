import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import type { Result } from "neverthrow";
import { base64UrlToUint8, uint8ToBase64Url } from "../encoding";
import { Vault } from "./vault";

/**
 * ECDSA P-256 device signing key pair (software JWK in vault; not browser WebAuthn).
 * Private key is stored as JWK inside the encrypted vault.
 *
 * The JWK also holds the device's ML-DSA-65 seed. Older app versions keep the
 * JWK string as it is but would drop a new protobuf field, and losing the seed
 * locks the device out of its account.
 */
type PrivateDeviceKey = JsonWebKey & { mlDsa65Seed?: string };

const ALGORITHM = "ECDSA" as const;
const NAMED_CURVE = "P-256" as const;

/** Random, because anyone who breaks P-256 could compute a seed derived from it. */
function newMlDsaSeed(): string {
    return uint8ToBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

export async function generateKeyPair(): Promise<{
    publicKey: JsonWebKey;
    pqPublicKey: string;
    privateKey: PrivateDeviceKey;
}> {
    const keyPair = await crypto.subtle.generateKey(
        {
            name: "ECDSA",
            namedCurve: NAMED_CURVE,
        },
        true,
        ["sign", "verify"],
    );

    const publicKey = await crypto.subtle.exportKey("jwk", keyPair.publicKey);
    const privateKey = await crypto.subtle.exportKey("jwk", keyPair.privateKey);

    const mlDsa65Seed = newMlDsaSeed();
    const pq = ml_dsa65.keygen(base64UrlToUint8(mlDsa65Seed));

    return {
        publicKey,
        pqPublicKey: uint8ToBase64Url(pq.publicKey),
        privateKey: { ...privateKey, mlDsa65Seed },
    };
}

export function publicKeyJwkToString(jwk: JsonWebKey): string {
    return JSON.stringify(jwk);
}

export function privateKeyJwkToString(jwk: JsonWebKey): string {
    return JSON.stringify(jwk);
}

export function parseJwkFromString(s: string): JsonWebKey {
    return JSON.parse(s) as JsonWebKey;
}

/**
 * Sign challenge bytes with ECDSA (SHA-256). Returns base64url-encoded signature.
 * Web Crypto uses IEEE P1363 fixed-length encoding (not DER); server-side
 * verification uses the same encoding (see cloud `auth/challenge.ts`).
 */
export async function signChallenge(
    privateKeyJwk: JsonWebKey | string,
    challenge: Uint8Array,
): Promise<string> {
    const jwk =
        typeof privateKeyJwk === "string"
            ? parseJwkFromString(privateKeyJwk)
            : privateKeyJwk;

    const privateKey = await crypto.subtle.importKey(
        "jwk",
        jwk,
        { name: ALGORITHM, namedCurve: NAMED_CURVE },
        false,
        ["sign"],
    );

    const signature = await crypto.subtle.sign(
        { name: ALGORITHM, hash: "SHA-256" },
        privateKey,
        new Uint8Array(challenge),
    );

    return uint8ToBase64Url(new Uint8Array(signature));
}

export function hasMlDsaSeed(privateKeyJWK: string): boolean {
    return !!(JSON.parse(privateKeyJWK) as PrivateDeviceKey).mlDsa65Seed;
}

/** Adds a seed to a key without one. Save the vault before signing with it. */
export function withMlDsaSeed(privateKeyJWK: string): string {
    const key: PrivateDeviceKey = JSON.parse(privateKeyJWK);
    key.mlDsa65Seed ??= newMlDsaSeed();
    return JSON.stringify(key);
}

/**
 * Gives the unlocked vault's device key its ML-DSA seed and returns the key to
 * sign in with. Once the server has seen the seed's public key, it refuses
 * sign-ins without it, so a seed that couldn't be saved is never used.
 */
export async function saveMlDsaSeed(
    device: { deviceId: string; privateKeyJWK: string },
    persistVaultMutation: (
        kind: "vault.account",
        mutate: (current: Vault) => { vault: Vault; result: string },
    ) => Promise<Result<string, unknown>>,
): Promise<string> {
    if (hasMlDsaSeed(device.privateKeyJWK)) return device.privateKeyJWK;
    const saved = await persistVaultMutation("vault.account", (current) => {
        // An older app's link has no seed, and its account isn't in the vault
        // yet. Throwing cancels the save, so this sign-in uses P-256 alone.
        if (current.OnlineServices?.DeviceId !== device.deviceId) {
            throw new Error(
                "This sign-in is for an account that isn't in the vault.",
            );
        }
        const privateKeyJWK = withMlDsaSeed(
            current.OnlineServices.PrivateKeyJWK,
        );
        const vault = Object.assign(new Vault(), current);
        vault.OnlineServices = {
            ...current.OnlineServices,
            PrivateKeyJWK: privateKeyJWK,
        };
        return { vault, result: privateKeyJWK };
    });
    return saved.unwrapOr(device.privateKeyJWK);
}

/** Signs with the ML-DSA-65 key pair of a 32-byte seed and an empty context. */
export type MlDsaSigner = (
    seed: Uint8Array,
    message: Uint8Array,
) => Promise<{ publicKey: Uint8Array; signature: Uint8Array }>;

const signMlDsa: MlDsaSigner = async (seed, message) => {
    const { publicKey, secretKey } = ml_dsa65.keygen(seed);
    return { publicKey, signature: ml_dsa65.sign(message, secretKey) };
};

/**
 * Signs a server challenge with every key the device has. The ML-DSA message
 * names the purpose, so a signature for one can't be used for another.
 */
export async function signDeviceChallenge(
    privateKeyJWK: string,
    challenge: Uint8Array,
    purpose: "login" | "delete",
    mlDsaSigner = signMlDsa,
): Promise<{ signature: string; pqPublicKey?: string; pqSignature?: string }> {
    const { mlDsa65Seed, ...jwk }: PrivateDeviceKey = JSON.parse(privateKeyJWK);
    const signature = await signChallenge(jwk, challenge);
    if (!mlDsa65Seed) return { signature };

    const prefix = new TextEncoder().encode(
        `cryptex-vault/device-auth/v1/${purpose}\0`,
    );
    const pq = await mlDsaSigner(
        base64UrlToUint8(mlDsa65Seed),
        new Uint8Array([...prefix, ...challenge]),
    );
    return {
        signature,
        pqPublicKey: uint8ToBase64Url(pq.publicKey),
        pqSignature: uint8ToBase64Url(pq.signature),
    };
}
