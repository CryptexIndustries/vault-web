/**
 * @jest-environment node
 */
import {
    afterEach,
    beforeEach,
    describe,
    expect,
    it,
    jest,
} from "@jest/globals";
import {
    CredentialURLMatchMode,
    ItemType,
} from "@cryptex-industries/vault-core/proto";

import {
    handleConsumePendingSavePrompt,
    handleGenerateTOTP,
    handleGetCredentialSecret,
    handleGetPendingSavePrompt,
    handleSaveCredentialPrompt,
    matchCredentialsForOrigin,
    PENDING_SAVE_KEY,
    toLiteCredential,
    toSearchableLiteCredential,
    type AutofillRequestOrigin,
} from "../src/background/autofill-router";

const credential = (overrides: Record<string, unknown> = {}) =>
    ({
        ID: "cred_1",
        Name: "Example",
        Username: "user@example.com",
        Password: "secret",
        URL: "https://login.example.com",
        Deleted: false,
        ...overrides,
    }) as never;

const requestOrigin = (url: string): AutofillRequestOrigin => {
    const parsed = new URL(url);
    return {
        url: parsed.href,
        host: parsed.hostname,
    };
};

describe("autofill origin matching", () => {
    it("includes TOTP availability independently of the password", () => {
        const lite = toLiteCredential(
            credential({
                Password: "also-has-a-password",
                TOTP: {
                    Secret: "JBSWY3DPEHPK3PXP",
                    Algorithm: 1,
                    Digits: 6,
                    Period: 30,
                },
            }),
        );

        expect(lite.hasTOTP).toBe(true);
    });

    it("projects passkey labels without exposing key material", () => {
        const lite = toLiteCredential(
            credential({
                Type: ItemType.Passkey,
                Passkey: {
                    RPID: "example.com",
                    UserName: "person@example.com",
                    UserDisplayName: "Person",
                    CredentialID: "credential-id",
                    PrivateKey: "private-jwk",
                },
            }),
        );

        expect(lite).toMatchObject({
            type: ItemType.Passkey,
            passkey: {
                RPID: "example.com",
                UserName: "person@example.com",
                UserDisplayName: "Person",
            },
        });
        expect(JSON.stringify(lite)).not.toContain("private-jwk");
        expect(JSON.stringify(lite)).not.toContain("credential-id");
    });

    it("only includes tags and notes in the privileged searchable projection", () => {
        const source = credential({
            Tags: "work,|.|,admin",
            Notes: "Recovery contact is Alice",
        });

        expect(toLiteCredential(source)).not.toMatchObject({
            tags: expect.anything(),
            notes: expect.anything(),
        });
        expect(toSearchableLiteCredential(source)).toMatchObject({
            tags: "work,|.|,admin",
            notes: "Recovery contact is Alice",
        });
    });

    it("returns only credentials authorized for the page URL", () => {
        const result = matchCredentialsForOrigin(
            [
                credential(),
                credential({
                    ID: "cred_2",
                    URL: "https://evil.example.com",
                }),
                credential({
                    ID: "cred_3",
                    URL: "https://example.co.uk",
                }),
            ],
            { url: "https://login.example.com" },
        );

        expect(result.map((item) => item.id)).toEqual(["cred_1"]);
    });

    it("normalizes case and trailing dots for exact host matches", () => {
        const result = matchCredentialsForOrigin(
            [
                credential({
                    URL: "https://Login.Example.Com.",
                }),
            ],
            { url: "https://login.example.com." },
        );

        expect(result.map((item) => item.id)).toEqual(["cred_1"]);
    });

    it("does not release password material to sibling subdomains", async () => {
        const result = await handleGetCredentialSecret(
            { id: "cred_1" },
            { Credentials: [credential()] } as never,
            requestOrigin("https://evil.example.com"),
        );

        expect(result).toEqual({ ok: false, error: "ORIGIN_MISMATCH" });
    });

    it("does not generate TOTP for sibling subdomains", async () => {
        const result = await handleGenerateTOTP(
            { id: "cred_1" },
            {
                Credentials: [
                    credential({
                        TOTP: {
                            Secret: "JBSWY3DPEHPK3PXP",
                            Algorithm: 1,
                            Digits: 6,
                            Period: 30,
                        },
                    }),
                ],
            } as never,
            requestOrigin("https://evil.example.com"),
        );

        expect(result).toEqual({ ok: false, error: "ORIGIN_MISMATCH" });
    });

    it("matches an additional credential URL", () => {
        const result = matchCredentialsForOrigin(
            [
                credential({
                    AdditionalURLs: [
                        {
                            URL: "https://accounts.example.net",
                            MatchMode: CredentialURLMatchMode.ExactHost,
                        },
                    ],
                }),
            ],
            { url: "https://accounts.example.net/login" },
        );

        expect(result.map((item) => item.id)).toEqual(["cred_1"]);
        expect(result[0]?.url).toBe("https://accounts.example.net");
    });

    it("releases a credential authorized by domain mode", async () => {
        const result = await handleGetCredentialSecret(
            { id: "cred_1" },
            {
                Credentials: [
                    credential({
                        URL: "https://www.example.com/en",
                        URLMatchMode: CredentialURLMatchMode.Domain,
                    }),
                ],
            } as never,
            requestOrigin("https://app.example.com/"),
        );

        expect(result).toMatchObject({
            ok: true,
            username: "user@example.com",
            password: "secret",
        });
    });
});

describe("SSH key items", () => {
    const PUBLIC_KEY =
        "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIEF2g5/uOj8+HSmJi9PIGXGL6oJ/RfOJ/IgWTSo8nLp6";
    // Even with a URL and password on the item, autofill must skip it.
    const sshCredential = credential({
        ID: "ssh_1",
        Type: ItemType.SSHKey,
        SSHKey: {
            PrivateKey: "-----BEGIN OPENSSH PRIVATE KEY-----\nsecret-material",
            PublicKey: PUBLIC_KEY,
            Comment: "alice@laptop",
        },
    });

    it("projects the key label, fingerprint and comment without the private key", () => {
        const lite = toLiteCredential(sshCredential);

        expect(lite.sshKey).toEqual({
            label: "Ed25519",
            fingerprint: expect.stringMatching(/^SHA256:/),
            comment: "alice@laptop",
        });
        expect(JSON.stringify(lite)).not.toContain("secret-material");
    });

    it("is never offered for a page", () => {
        const result = matchCredentialsForOrigin(
            [sshCredential, credential()],
            { url: "https://login.example.com" },
        );

        expect(result.map((item) => item.id)).toEqual(["cred_1"]);
    });

    it("never releases fill material", async () => {
        const vault = { Credentials: [sshCredential] } as never;
        const origin = requestOrigin("https://login.example.com");

        await expect(
            handleGetCredentialSecret({ id: "ssh_1" }, vault, origin),
        ).resolves.toEqual({ ok: false, error: "NOT_FOUND" });
        await expect(
            handleGenerateTOTP({ id: "ssh_1" }, vault, origin),
        ).resolves.toEqual({ ok: false, error: "NOT_FOUND" });
    });
});

describe("pending save prompts", () => {
    let session: Record<string, unknown>;
    let badge: string;

    const page = (tabId: number) =>
        ({
            url: "https://example.com/",
            tab: { id: tabId },
        }) as chrome.runtime.MessageSender;
    const stash = (tabId: number, username: string) =>
        handleSaveCredentialPrompt(
            {
                host: "example.com",
                url: "https://example.com/",
                username,
                password: "secret",
            },
            page(tabId),
        );
    const pendingFor = async (sender: chrome.runtime.MessageSender) =>
        (await handleGetPendingSavePrompt(sender)).prompt?.username;

    beforeEach(() => {
        session = {};
        badge = "";
        globalThis.chrome = {
            runtime: {
                getURL: (path: string) => `chrome-extension://id${path}`,
            },
            storage: {
                session: {
                    get: async () => ({ ...session }),
                    set: async (values: object) => {
                        Object.assign(session, values);
                    },
                },
            },
            action: {
                setBadgeText: async ({ text }: { text: string }) => {
                    badge = text;
                },
                setBadgeBackgroundColor: async () => {},
            },
        } as unknown as typeof chrome;
    });

    afterEach(() => {
        jest.restoreAllMocks();
        delete (globalThis as { chrome?: typeof chrome }).chrome;
    });

    it("gives each tab only its own prompt", async () => {
        await Promise.all([stash(1, "first"), stash(2, "second")]);

        expect(await pendingFor(page(1))).toBe("first");
        expect(await pendingFor(page(2))).toBe("second");
        expect(await pendingFor(page(3))).toBeUndefined();
    });

    it("gives the popup the newest prompt", async () => {
        const popup = {
            ...page(9),
            url: "chrome-extension://id/popup.html?view=tab",
        };
        await stash(1, "first");
        await stash(2, "second");
        expect(await pendingFor(popup)).toBe("second");

        await handleConsumePendingSavePrompt({ tabId: 2 }, popup);
        expect(await pendingFor(popup)).toBe("first");
    });

    it("clears only the sender's prompt, and the badge after the last one", async () => {
        await stash(1, "first");
        await stash(2, "second");

        await handleConsumePendingSavePrompt({}, page(1));
        expect(await pendingFor(page(2))).toBe("second");
        expect(badge).toBe("+");

        await handleConsumePendingSavePrompt({}, page(2));
        expect(await pendingFor(page(2))).toBeUndefined();
        expect(badge).toBe("");
    });

    it("doesn't restore a prompt when the vault locks during an update", async () => {
        await stash(1, "first");
        await stash(2, "second");

        await Promise.all([
            handleConsumePendingSavePrompt({}, page(1)),
            navigator.locks.request(PENDING_SAVE_KEY, () => {
                session = {};
            }),
        ]);
        expect(session).toEqual({});
    });

    it("clears the badge when a panel is dismissed after the vault locks", async () => {
        await stash(1, "first");
        session = {};

        await handleConsumePendingSavePrompt({}, page(1));
        expect(badge).toBe("");
    });

    it("drops a prompt after five minutes", async () => {
        await stash(1, "first");
        jest.spyOn(Date, "now").mockReturnValue(Date.now() + 5 * 60_000 + 1);

        expect(await pendingFor(page(1))).toBeUndefined();
        expect(session.PENDING_SAVE).toEqual([]);
        expect(badge).toBe("");
    });
});
