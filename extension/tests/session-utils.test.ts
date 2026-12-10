/**
 * @jest-environment node
 */
import { beforeAll, describe, expect, it, jest } from "@jest/globals";
import { generateECDHKeyPair } from "../src/utils/crypto-utils";
import {
    createEncryptedResponseEnvelope,
    decryptEnvelope,
    decryptResponseEnvelope,
} from "../src/utils/session-utils";
import { sendEncryptedEnvelopeToSW } from "../src/utils/sw-envelope-client";
import { MessageType, type EncryptedEnvelope } from "../src/types/sw-messaging";
import { createVaultOperations } from "../src/vault-operations";

describe("decryptResponseEnvelope", () => {
    it("refuses a response that answers a different request", async () => {
        const result = await decryptResponseEnvelope(
            { requestId: "other-request" } as EncryptedEnvelope,
            "this-request",
        );

        expect(result.ok).toBe(false);
        expect(!result.ok && result.error.error).toBe(
            "RESPONSE_REQUEST_MISMATCH",
        );
    });
});

describe("session key", () => {
    let worker: Awaited<ReturnType<typeof generateECDHKeyPair>>;
    let key: { keyId: string; publicKeyJwk: JsonWebKey };
    const replies: EncryptedEnvelope[] = [];
    let answer: (reply: EncryptedEnvelope) => unknown;

    // The client caches the worker's public key, so all cases share one pair.
    beforeAll(async () => {
        worker = await generateECDHKeyPair();
        key = { keyId: "kid", publicKeyJwk: worker.publicKeyJwk };
        jest.spyOn(console, "error").mockImplementation(() => undefined);
        Object.defineProperty(globalThis, "chrome", {
            value: {
                runtime: {
                    sendMessage: async (request: EncryptedEnvelope) => {
                        if (request.type === MessageType.GetPublicKey) {
                            return { payload: { ok: true, ...key } };
                        }
                        const opened = await decryptEnvelope(
                            request,
                            worker.privateKey,
                        );
                        if (!opened.ok) throw new Error("Bad request");
                        const reply = await createEncryptedResponseEnvelope(
                            request,
                            { ok: true },
                            opened.sessionKey,
                        );
                        replies.push(reply);
                        return answer(reply);
                    },
                },
            },
        });
    });

    const failures: [string, (reply: EncryptedEnvelope) => unknown][] = [
        [
            "the worker is unreachable",
            () => {
                throw new Error("No receiver");
            },
        ],
        [
            "the worker's key is stale",
            () => ({ payload: { code: "STALE_KEY" } }),
        ],
        [
            "the request ID differs",
            (reply) => ({ ...reply, requestId: "other" }),
        ],
    ];

    it("decrypts the reply to a successful request", async () => {
        answer = (reply) => reply;

        expect(
            await sendEncryptedEnvelopeToSW(MessageType.GetCredentials, null),
        ).toEqual({ ok: true, payload: { ok: true } });
    });

    it.each(failures)("is removed when %s", async (_name, fail) => {
        replies.length = 0;
        answer = fail;

        await Promise.allSettled([
            sendEncryptedEnvelopeToSW(MessageType.GetCredentials, null),
            createVaultOperations(key).getItems([]),
        ]);

        expect(replies.length).toBeGreaterThanOrEqual(2);
        // A key still in memory would decrypt the valid reply.
        for (const reply of replies) {
            expect(
                await decryptResponseEnvelope(reply, reply.requestId),
            ).toMatchObject({
                ok: false,
                error: { error: "SESSION_KEY_NOT_FOUND" },
            });
        }
    });
});
