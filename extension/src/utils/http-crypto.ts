/**
 * Browsers leave crypto.subtle undefined on plain http pages, even for content
 * scripts. This adds the calls that service worker messages need. It's a
 * separate script so https pages don't load the crypto libraries.
 */

import { gcm } from "@noble/ciphers/aes.js";
import { p256 } from "@noble/curves/nist.js";
import {
    base64UrlToUint8,
    uint8ToBase64Url,
} from "@cryptex-industries/vault-core/encoding";
import { deriveHkdfSha256 } from "@cryptex-industries/vault-core/vault-utils/hkdf";

const httpSubtle = {
    async generateKey({ name }: EcKeyGenParams) {
        // Passkey code asks for ECDSA keys, and passkeys need a secure page.
        if (name !== "ECDH") throw new Error(`${name} is unavailable on http`);
        const privateKey = p256.utils.randomSecretKey();
        return { privateKey, publicKey: p256.getPublicKey(privateKey, false) };
    },

    async exportKey(format: "jwk" | "raw", publicKey: Uint8Array) {
        if (format === "raw") return publicKey;
        return {
            kty: "EC",
            crv: "P-256",
            x: uint8ToBase64Url(publicKey.slice(1, 33)),
            y: uint8ToBase64Url(publicKey.slice(33)),
        };
    },

    async importKey(format: "jwk" | "raw", key: JsonWebKey | Uint8Array) {
        if (format === "raw") return key;
        const { x, y } = key as JsonWebKey;
        // 4 marks an uncompressed point.
        return new Uint8Array([
            4,
            ...base64UrlToUint8(x!),
            ...base64UrlToUint8(y!),
        ]);
    },

    async deriveBits(
        { public: publicKey }: { public: Uint8Array },
        privateKey: Uint8Array,
    ) {
        // ECDH's output is the x coordinate, without the point's prefix byte.
        return p256.getSharedSecret(privateKey, publicKey).slice(1);
    },

    async deriveKey(
        { salt, info }: { salt: Uint8Array; info: Uint8Array },
        keyMaterial: Uint8Array,
    ) {
        return deriveHkdfSha256(keyMaterial, salt, info);
    },

    async encrypt(
        { iv }: { iv: Uint8Array },
        key: Uint8Array,
        data: Uint8Array,
    ) {
        return gcm(key, iv).encrypt(data);
    },

    async decrypt(
        { iv }: { iv: Uint8Array },
        key: Uint8Array,
        data: Uint8Array,
    ) {
        return gcm(key, iv).decrypt(data);
    },
};

if (!crypto.subtle) {
    Object.defineProperty(crypto, "subtle", { value: httpSubtle });
}
