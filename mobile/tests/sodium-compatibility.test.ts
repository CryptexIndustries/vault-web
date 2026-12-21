import { expect, it, jest } from "@jest/globals";
import { Buffer } from "@craftzdog/react-native-buffer";

// Node checks the adapter against independent libsodium fixtures; Android tests
// run the same assertions with the actual Quick Crypto native implementation.
jest.mock("react-native-quick-crypto", () => {
    const crypto = require("node:crypto");
    return { ...crypto, argon2: jest.fn(crypto.argon2) };
});

import { argon2 } from "react-native-quick-crypto";
import sodium from "../src/shims/libsodium-wrappers-sumo";
import { testSodiumCompatibility } from "./sodium-compatibility";

it("preserves Argon2id and secretstream compatibility", async () => {
    await expect(testSodiumCompatibility()).resolves.toBeUndefined();
});

it("queues derivations and keeps the next password intact if the first fails", async () => {
    const password = new Uint8Array([1, 2, 3]);
    const derive = () =>
        sodium.crypto_pwhash(16, password, new Uint8Array(16), 1, 8192, 2);
    const expected = await derive();
    let fail!: () => void;
    const nativeHash = jest.mocked(argon2).mockClear();
    nativeHash.mockImplementationOnce((_, _params, callback) => {
        fail = () => callback(new Error("failed"), Buffer.alloc(0));
    });
    const first = derive();
    const second = derive();
    password.fill(0);
    await Promise.resolve();
    expect(nativeHash).toHaveBeenCalledTimes(1);
    fail();
    await expect(first).rejects.toThrow("failed");
    await expect(second).resolves.toEqual(expected);
    for (const [, params] of nativeHash.mock.calls)
        expect(params.message).toEqual(new Uint8Array(3));
});
