/**
 * @jest-environment jsdom
 */
import { beforeAll, beforeEach, expect, it, jest } from "@jest/globals";

import { MessageType } from "../src/types/sw-messaging";

const WORKER_DELAY_MS = 5_000;
let stored = false;

jest.mock("../src/utils/sw-envelope-client", () => ({
    sendEncryptedEnvelopeToSW: async (type: MessageType) => {
        if (type === MessageType.SaveCredentialPrompt) {
            await new Promise((resolve) =>
                setTimeout(resolve, WORKER_DELAY_MS),
            );
            stored = true;
        }
        const prompt = stored ? {} : null;
        return { ok: true, payload: { unlocked: true, prompt } };
    },
    setEnvelopeOriginOverride: () => undefined,
}));
jest.mock("../src/utils/autofill-frame-bootstrap", () => ({
    createAutofillFrameBootstrap: async () => ({}),
    withAutofillFrameMount: () => "about:blank",
}));

const savePrompt = () =>
    document.querySelector('iframe[data-cryptex-autofill="save"]');

beforeAll(async () => {
    jest.useFakeTimers();
    Object.assign(globalThis, {
        chrome: {
            runtime: {
                getURL: (path: string) => `chrome-extension://id${path}`,
                onMessage: { addListener: () => undefined },
            },
        },
    });
    document.body.innerHTML = `
        <form>
            <input name="username" value="me" />
            <input type="password" value="secret" />
        </form>`;
    // jsdom has no layout, and the field detector skips invisible fields.
    for (const input of document.querySelectorAll("input")) {
        Object.defineProperty(input, "offsetParent", { value: document.body });
        input.getBoundingClientRect = () =>
            ({ width: 200, height: 24 }) as DOMRect;
    }
    await import("../src/content/autofill-cs");
    // Let the checks made on page load finish.
    await jest.advanceTimersByTimeAsync(1_000);
});

beforeEach(() => {
    stored = false;
    document.querySelector("form")!.dispatchEvent(new Event("submit"));
});

it("shows no save prompt when the page goes away before a slow worker answers", async () => {
    await jest.advanceTimersByTimeAsync(1_000);
    window.dispatchEvent(new Event("pagehide"));
    await jest.advanceTimersByTimeAsync(WORKER_DELAY_MS);
    expect(savePrompt()).toBeNull();
});

it("shows the save prompt on the same page once a slow worker answers", async () => {
    await jest.advanceTimersByTimeAsync(WORKER_DELAY_MS - 1);
    expect(savePrompt()).toBeNull();
    await jest.advanceTimersByTimeAsync(1);
    expect(savePrompt()).not.toBeNull();
});
