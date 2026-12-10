import { base64UrlToUint8 } from "@cryptex-industries/vault-core/encoding";
import type { MlDsaSigner } from "@cryptex-industries/vault-core/vault-utils/device-signing-key";

/** Signs natively. The JavaScript implementation blocks the screen while it runs. */
export const signMlDsaNatively: MlDsaSigner = async (seed, message) => {
    const key = await crypto.subtle.importKey(
        "raw-seed" as "raw",
        new Uint8Array(seed),
        { name: "ML-DSA-65" },
        true,
        ["sign"],
    );
    const signature = await crypto.subtle.sign(
        { name: "ML-DSA-65" },
        key,
        new Uint8Array(message),
    );
    const jwk = (await crypto.subtle.exportKey("jwk", key)) as { pub: string };
    return {
        publicKey: base64UrlToUint8(jwk.pub),
        signature: new Uint8Array(signature),
    };
};
