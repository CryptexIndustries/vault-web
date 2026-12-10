/**
 * @jest-environment node
 */
import { describe, it, expect, beforeAll, jest } from "@jest/globals";
import { webcrypto } from "crypto";

import { base64UrlToUint8 } from "@cryptex-industries/vault-core/encoding";
import {
    generateKeyPair,
    parseJwkFromString,
    privateKeyJwkToString,
    publicKeyJwkToString,
    saveMlDsaSeed,
    signChallenge,
    signDeviceChallenge,
    withMlDsaSeed,
} from "@cryptex-industries/vault-core/vault-utils/device-signing-key";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { err, ok } from "neverthrow";
import {
    OnlineServices,
    Vault,
} from "@cryptex-industries/vault-core/vault-utils/vault";
import { verifyDeviceSigningKeySignature } from "../../utils/verify-device-signing-key";

beforeAll(() => {
    if (!globalThis.crypto?.subtle) {
        Object.defineProperty(globalThis, "crypto", {
            value: webcrypto,
            configurable: true,
        });
    }
});

describe("device-signing-key.ts", () => {
    it("generateKeyPair produces P-256 ECDSA JWKs with sign/verify material", async () => {
        const { publicKey, privateKey } = await generateKeyPair();
        expect(publicKey.kty).toBe("EC");
        expect(publicKey.crv).toBe("P-256");
        expect(publicKey.x).toBeTruthy();
        expect(publicKey.y).toBeTruthy();
        expect(privateKey.d).toBeTruthy();
    });

    it("publicKeyJwkToString / parseJwkFromString round-trips", async () => {
        const { publicKey } = await generateKeyPair();
        const s = publicKeyJwkToString(publicKey);
        const parsed = parseJwkFromString(s);
        expect(parsed.x).toBe(publicKey.x);
        expect(parsed.y).toBe(publicKey.y);
    });

    it("privateKeyJwkToString imports for signing; ECDSA signatures are non-deterministic between calls", async () => {
        const { publicKey, privateKey } = await generateKeyPair();
        const s = privateKeyJwkToString(privateKey);
        const challenge = crypto.getRandomValues(new Uint8Array(32));
        const sig1 = await signChallenge(privateKey, challenge);
        const sig2 = await signChallenge(s, challenge);
        expect(sig1).not.toBe(sig2);
        const buf = Buffer.from(challenge);
        expect(
            verifyDeviceSigningKeySignature(
                publicKeyJwkToString(publicKey),
                buf,
                sig1,
            ),
        ).toBe(true);
        expect(
            verifyDeviceSigningKeySignature(
                publicKeyJwkToString(publicKey),
                buf,
                sig2,
            ),
        ).toBe(true);
    });

    it("signChallenge returns a raw 64-byte signature as base64url", async () => {
        const { privateKey } = await generateKeyPair();
        const challenge = new Uint8Array([1, 2, 3, 4, 5]);
        const b64url = await signChallenge(privateKey, challenge);
        const decoded = base64UrlToUint8(b64url);
        expect(decoded).toBeInstanceOf(Uint8Array);
        expect(decoded.length).toBe(64);
    });

    it("parseJwkFromString throws SyntaxError on invalid JSON", () => {
        // Source: `return JSON.parse(s) as JsonWebKey;` — no try/catch.
        expect(() => parseJwkFromString("not-json")).toThrow(SyntaxError);
        expect(() => parseJwkFromString("{ key: 'no quotes' }")).toThrow(/./);
    });

    it("signChallenge propagates errors from crypto.subtle.importKey", async () => {
        const importKeySpy = jest
            .spyOn(crypto.subtle, "importKey")
            .mockRejectedValueOnce(new Error("importKey boom"));
        try {
            const fakeJwk = {
                kty: "EC",
                crv: "P-256",
                d: "AA",
                x: "BB",
                y: "CC",
            };
            await expect(
                signChallenge(fakeJwk as never, new Uint8Array([1, 2, 3])),
            ).rejects.toThrow("importKey boom");
        } finally {
            importKeySpy.mockRestore();
        }
    });

    it("signChallenge propagates errors from crypto.subtle.sign", async () => {
        const { privateKey } = await generateKeyPair();
        const signSpy = jest
            .spyOn(crypto.subtle, "sign")
            .mockRejectedValueOnce(new Error("sign boom"));
        try {
            await expect(
                signChallenge(privateKey, new Uint8Array([1, 2, 3])),
            ).rejects.toThrow("sign boom");
        } finally {
            signSpy.mockRestore();
        }
    });

    describe("verifyDeviceSigningKeySignature", () => {
        it("signChallenge output verifies with verifyDeviceSigningKeySignature on same challenge bytes", async () => {
            const { publicKey, privateKey } = await generateKeyPair();
            const challengeBytes = Buffer.from(
                crypto.getRandomValues(new Uint8Array(32)),
            );
            const challengeUint = new Uint8Array(challengeBytes);

            const signatureB64Url = await signChallenge(
                privateKey,
                challengeUint,
            );

            const ok = verifyDeviceSigningKeySignature(
                publicKeyJwkToString(publicKey),
                challengeBytes,
                signatureB64Url,
            );
            expect(ok).toBe(true);
        });

        it("fails when challenge bytes differ", async () => {
            const { publicKey, privateKey } = await generateKeyPair();
            const a = Buffer.from(crypto.getRandomValues(new Uint8Array(32)));
            const b = Buffer.from(crypto.getRandomValues(new Uint8Array(32)));

            const signatureB64Url = await signChallenge(
                privateKey,
                new Uint8Array(a),
            );

            expect(
                verifyDeviceSigningKeySignature(
                    publicKeyJwkToString(publicKey),
                    b,
                    signatureB64Url,
                ),
            ).toBe(false);
        });

        it("fails with wrong public key", async () => {
            const { publicKey: pk1, privateKey } = await generateKeyPair();
            const { publicKey: pk2 } = await generateKeyPair();
            const challengeBytes = Buffer.from(
                crypto.getRandomValues(new Uint8Array(32)),
            );

            const signatureB64Url = await signChallenge(
                privateKey,
                new Uint8Array(challengeBytes),
            );

            expect(
                verifyDeviceSigningKeySignature(
                    publicKeyJwkToString(pk2),
                    challengeBytes,
                    signatureB64Url,
                ),
            ).toBe(false);
            expect(
                verifyDeviceSigningKeySignature(
                    publicKeyJwkToString(pk1),
                    challengeBytes,
                    signatureB64Url,
                ),
            ).toBe(true);
        });
    });
});

describe("hybrid device signatures", () => {
    const challenge = crypto.getRandomValues(new Uint8Array(32));

    /** A device from before ML-DSA. */
    async function createDevice() {
        const { publicKey, privateKey } = await generateKeyPair();
        delete privateKey.mlDsa65Seed;
        const vault = new Vault();
        vault.OnlineServices = new OnlineServices(
            "device-1",
            "user-1",
            publicKeyJwkToString(publicKey),
            privateKeyJwkToString(privateKey),
        );
        const account = vault.OnlineServices;
        const device = {
            deviceId: account.DeviceId,
            privateKeyJWK: account.PrivateKeyJWK,
        };
        return { vault, account, device };
    }

    it("signs with both keys, and the ML-DSA signature fits one purpose", async () => {
        const { publicKey, pqPublicKey, privateKey } = await generateKeyPair();
        const signed = await signDeviceChallenge(
            privateKeyJwkToString(privateKey),
            challenge,
            "login",
        );

        expect(
            verifyDeviceSigningKeySignature(
                publicKeyJwkToString(publicKey),
                Buffer.from(challenge),
                signed.signature,
            ),
        ).toBe(true);
        expect(signed.pqPublicKey).toBe(pqPublicKey);
        expect(pqPublicKey).toHaveLength(2603);
        expect(signed.pqSignature).toHaveLength(4412);
        const verifies = (purpose: string) =>
            ml_dsa65.verify(
                base64UrlToUint8(signed.pqSignature!),
                Buffer.concat([
                    Buffer.from(`cryptex-vault/device-auth/v1/${purpose}\0`),
                    challenge,
                ]),
                base64UrlToUint8(signed.pqPublicKey!),
            );
        expect(verifies("login")).toBe(true);
        expect(verifies("delete")).toBe(false);
    });

    it("signs with P-256 alone without a seed", async () => {
        const { account } = await createDevice();
        expect(
            await signDeviceChallenge(
                account.PrivateKeyJWK,
                challenge,
                "login",
            ),
        ).toEqual({ signature: expect.any(String) });
    });

    it("saves a seed for an existing device", async () => {
        const { vault, device } = await createDevice();
        let savedVault = vault;
        const key = await saveMlDsaSeed(device, async (_kind, mutate) => {
            const mutation = mutate(vault);
            savedVault = mutation.vault;
            return ok(mutation.result);
        });

        expect(savedVault.OnlineServices?.PrivateKeyJWK).toBe(key);
        expect(JSON.parse(key)).toEqual({
            ...JSON.parse(device.privateKeyJWK),
            mlDsa65Seed: expect.any(String),
        });
    });

    it("uses the seed another sign-in saved first", async () => {
        const { vault, account, device } = await createDevice();
        account.PrivateKeyJWK = withMlDsaSeed(account.PrivateKeyJWK);
        expect(
            await saveMlDsaSeed(device, async (_kind, mutate) =>
                ok(mutate(vault).result),
            ),
        ).toBe(account.PrivateKeyJWK);
    });

    it("signs in without a seed that couldn't be saved", async () => {
        const { device } = await createDevice();
        expect(await saveMlDsaSeed(device, async () => err("FAILED"))).toBe(
            device.privateKeyJWK,
        );
    });

    it("doesn't save a seed for an account that isn't in the vault", async () => {
        const { vault, account, device } = await createDevice();
        account.DeviceId = "device-2";
        expect.assertions(1);
        await saveMlDsaSeed(device, async (_kind, mutate) => {
            expect(() => mutate(vault)).toThrow("isn't in the vault");
            return err("FAILED");
        });
    });
});
