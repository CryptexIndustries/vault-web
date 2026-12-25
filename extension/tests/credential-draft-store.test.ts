/**
 * @jest-environment node
 */
import { beforeEach, describe, expect, it } from "@jest/globals";
import {
    CredentialURLMatchMode,
    CustomFieldType,
    ItemType,
} from "@cryptex-industries/vault-core/proto";
import * as VaultUtilTypes from "@cryptex-industries/vault-core/proto";
import type { CredentialFormSchemaType } from "@cryptex-industries/vault-core/vault-utils/vault";
import type { CredentialDraft } from "../src/types/sw-messaging";
import {
    clearCredentialDraft,
    getCredentialDraft,
    isCredentialDraft,
    setCredentialDraft,
    validateSaveCredentialDraftRequest,
} from "../src/background/credential-draft-store";

let sessionStore: Record<string, unknown>;

beforeEach(() => {
    sessionStore = {};
    globalThis.chrome = {
        storage: {
            session: {
                get: async (key: string) => ({ [key]: sessionStore[key] }),
                set: async (items: Record<string, unknown>) => {
                    Object.assign(sessionStore, items);
                },
                remove: async (key: string) => {
                    delete sessionStore[key];
                },
            },
        },
    } as unknown as typeof chrome;
});

const validForm = (): CredentialFormSchemaType => ({
    ID: null,
    Type: ItemType.Credentials,
    DirectoryID: "",
    Name: "Example",
    Username: "user",
    Password: "secret",
    TOTP: null,
    Tags: "",
    URL: "",
    URLMatchMode: CredentialURLMatchMode.ExactHost,
    AdditionalURLs: [],
    Notes: "",
    CustomFields: [],
});

const openedRevision = { ID: "cred_1", Version: 1, Hash: "original" };
const vault = VaultUtilTypes.Vault.create({ Credentials: [openedRevision] });

const validDraft = (
    overrides: Partial<CredentialDraft> = {},
): CredentialDraft => ({
    vaultDbIndex: 1,
    mode: "create",
    openedRevision: null,
    form: validForm(),
    draftId: "draft-1",
    ...overrides,
});

const editDraft = validDraft({
    mode: "edit",
    openedRevision,
    form: { ...validForm(), ID: openedRevision.ID },
});

describe("isCredentialDraft", () => {
    it("rejects null and undefined", () => {
        expect(isCredentialDraft(null)).toBe(false);
        expect(isCredentialDraft(undefined)).toBe(false);
    });

    it("rejects a wrong mode", () => {
        expect(isCredentialDraft({ ...validDraft(), mode: "hacked" })).toBe(
            false,
        );
    });

    it("rejects a malformed vault index or draft ID", () => {
        expect(isCredentialDraft({ ...validDraft(), vaultDbIndex: "1" })).toBe(
            false,
        );
        expect(isCredentialDraft({ ...validDraft(), draftId: null })).toBe(
            false,
        );
    });

    it("rejects an edit draft without an opening revision", () => {
        expect(isCredentialDraft({ ...editDraft, openedRevision: null })).toBe(
            false,
        );
    });

    it("rejects a non-object form and forms missing the spot-checked fields", () => {
        expect(isCredentialDraft({ ...validDraft(), form: "nope" })).toBe(
            false,
        );
        expect(
            isCredentialDraft({
                ...validDraft(),
                form: { ...validForm(), Name: 3 },
            }),
        ).toBe(false);
    });
});

describe("isCredentialDraft sshKeySource", () => {
    it.each([
        [undefined, true],
        ["import", true],
        ["generate", false],
        [1, false],
    ])("sshKeySource %p is accepted: %p", (sshKeySource, accepted) => {
        expect(isCredentialDraft({ ...validDraft(), sshKeySource })).toBe(
            accepted,
        );
    });
});

describe("credential drafts in session storage", () => {
    it("removes corrupt records", async () => {
        sessionStore.DRAFT_SAVE = [{ ...editDraft, mode: "hacked" }];
        await expect(getCredentialDraft(vault, 1)).resolves.toBeNull();
        expect(sessionStore.DRAFT_SAVE).toBeUndefined();
    });

    it("keeps the popup edits when a tab saves from the same draft", async () => {
        const popup = {
            ...editDraft,
            draftId: "popup",
            form: { ...editDraft.form, Notes: "keep me" },
        };
        const tab = { ...editDraft, draftId: "tab" };
        await setCredentialDraft(editDraft, null);
        await setCredentialDraft(popup, editDraft.draftId);
        await setCredentialDraft(tab, editDraft.draftId);
        await clearCredentialDraft(tab.draftId);
        const synced = VaultUtilTypes.Vault.create({
            Credentials: [{ ...openedRevision, Version: 2 }],
        });
        expect(await getCredentialDraft(synced, 1)).toEqual({
            ...popup,
            conflict: true,
        });
        await clearCredentialDraft(popup.draftId);
        await expect(getCredentialDraft(synced, 1)).resolves.toBeNull();
    });

    it("restores drafts in their original vault and drops them on a vault switch", async () => {
        for (const draft of [validDraft(), editDraft]) {
            await setCredentialDraft(draft, null);
            expect(await getCredentialDraft(vault, 1)).toEqual({
                ...draft,
                conflict: false,
            });
            await expect(getCredentialDraft(vault, 2)).resolves.toBeNull();
            await expect(getCredentialDraft(vault, 1)).resolves.toBeNull();
        }
    });

    it("restores a draft with a warning when only the hash changed", async () => {
        await setCredentialDraft(editDraft, null);
        const synced = VaultUtilTypes.Vault.create({
            Credentials: [{ ...openedRevision, Hash: "other" }],
        });
        expect(await getCredentialDraft(synced, 1)).toEqual({
            ...editDraft,
            conflict: true,
        });
    });

    it("discards drafts for deleted and missing items", async () => {
        const deleted = VaultUtilTypes.Vault.create({
            Credentials: [{ ...openedRevision, Deleted: true }],
        });
        for (const current of [deleted, VaultUtilTypes.Vault.create()]) {
            await setCredentialDraft(editDraft, null);
            await expect(getCredentialDraft(current, 1)).resolves.toBeNull();
            await expect(getCredentialDraft(vault, 1)).resolves.toBeNull();
        }
    });
});

describe("validateSaveCredentialDraftRequest", () => {
    it("clears the item ID and defaults missing tags for a new draft", () => {
        const res = validateSaveCredentialDraftRequest({
            mode: "create",
            form: { ...validForm(), ID: "stale", Tags: undefined },
        });
        expect(res).toMatchObject({
            ok: true,
            request: { openedRevision: null, form: { ID: null, Tags: "" } },
        });
    });

    it("keeps the original revision even if the form names a different item", () => {
        const res = validateSaveCredentialDraftRequest({
            mode: "edit",
            openedRevision,
            form: { ...validForm(), ID: "different" },
        });
        expect(res).toMatchObject({
            ok: true,
            request: { openedRevision, form: { ID: openedRevision.ID } },
        });
    });

    it.each([
        undefined,
        { ID: "cred_1", Version: 1 },
        { ...openedRevision, ID: "" },
    ])("rejects an incomplete edit revision %o", (revision) => {
        expect(
            validateSaveCredentialDraftRequest({
                mode: "edit",
                openedRevision: revision,
                form: validForm(),
            }),
        ).toEqual({ ok: false, error: "DRAFT_REVISION_REQUIRED" });
    });

    it("accepts a password-only form with an empty Name", () => {
        const form = { ...validForm(), Name: "" };
        const res = validateSaveCredentialDraftRequest({
            mode: "create",
            form,
        });
        expect(res.ok).toBe(true);
        if (res.ok) {
            expect(res.request.form).toEqual(form);
        }
    });

    it("accepts an overlong Name (drafts have no max length)", () => {
        const name = "a".repeat(256);
        const res = validateSaveCredentialDraftRequest({
            mode: "create",
            form: { ...validForm(), Name: name },
        });
        expect(res.ok).toBe(true);
        if (res.ok) {
            expect(res.request.form.Name).toBe(name);
        }
    });

    it("accepts a URL that would fail the full schema's URL rule", () => {
        const res = validateSaveCredentialDraftRequest({
            mode: "create",
            form: { ...validForm(), URL: "mailto:foo@bar.com" },
        });
        expect(res.ok).toBe(true);
        if (res.ok) {
            expect(res.request.form.URL).toBe("mailto:foo@bar.com");
        }
    });

    it("accepts values that break the full schema's value rules", () => {
        const form = {
            ...validForm(),
            TOTP: {
                Label: "a".repeat(256),
                Secret: "",
                Period: null,
                Digits: 0,
                Algorithm: VaultUtilTypes.TOTPAlgorithm.SHA1,
            },
            Passkey: {
                CredentialID: "id",
                RPID: "example.com",
                RPName: "",
                UserHandle: "",
                UserName: "",
                UserDisplayName: "",
                PublicKey: "",
                PrivateKey: "key",
                Algorithm: 1.5,
                SignCount: -1,
                Discoverable: false,
            },
        };
        const res = validateSaveCredentialDraftRequest({
            mode: "create",
            form,
        });
        expect(res.ok && res.request.form).toEqual(form);

        // Drafts keep a fractional Period even if the full schema rejects it.
        const fractional = { ...form, TOTP: { ...form.TOTP, Period: 1.5 } };
        expect(
            validateSaveCredentialDraftRequest({
                mode: "create",
                form: fractional,
            }),
        ).toMatchObject({ ok: true });
    });

    it("still rejects shape violations with INVALID_DRAFT_FORM", () => {
        const shapeViolations: Record<string, unknown> = {
            "non-string Name": { ...validForm(), Name: 42 },
            "non-number TOTP Period": {
                ...validForm(),
                TOTP: {
                    Label: "",
                    Secret: "",
                    Period: "30",
                    Digits: 6,
                    Algorithm: VaultUtilTypes.TOTPAlgorithm.SHA1,
                },
            },
            "non-array AdditionalURLs": { ...validForm(), AdditionalURLs: "x" },
            "CustomFields row missing Name/Type/Value": {
                ...validForm(),
                CustomFields: [{ ID: "1" }],
            },
            "invalid Type enum": { ...validForm(), Type: 999 },
            "invalid URLMatchMode enum": {
                ...validForm(),
                URLMatchMode: "bogus",
            },
        };
        for (const [_what, form] of Object.entries(shapeViolations)) {
            expect(
                validateSaveCredentialDraftRequest({
                    mode: "create",
                    form,
                }),
            ).toEqual({ ok: false, error: "INVALID_DRAFT_FORM" });
        }
    });

    it("keeps the SSH key import source and leaves it out otherwise", () => {
        const form = {
            ...validForm(),
            Type: ItemType.SSHKey,
            Username: "",
            Password: "",
            SSHKey: null,
        };
        const res = validateSaveCredentialDraftRequest({
            mode: "create",
            form,
            sshKeySource: "import",
        });
        expect(res.ok && res.request.sshKeySource).toBe("import");

        const plain = validateSaveCredentialDraftRequest({
            mode: "create",
            form,
        });
        expect(plain.ok).toBe(true);
        expect(plain.ok && "sshKeySource" in plain.request).toBe(false);
    });

    it("rejects an unknown SSH key source", () => {
        for (const sshKeySource of ["generate", "", 1, null]) {
            expect(
                validateSaveCredentialDraftRequest({
                    mode: "create",
                    form: validForm(),
                    sshKeySource,
                }),
            ).toEqual({ ok: false, error: "INVALID_DRAFT_SSH_KEY_SOURCE" });
        }
    });

    it("rejects a garbage mode and a non-object payload", () => {
        expect(
            validateSaveCredentialDraftRequest({
                mode: "overwrite",
                form: validForm(),
            }),
        ).toEqual({ ok: false, error: "INVALID_DRAFT_MODE" });

        expect(validateSaveCredentialDraftRequest(null)).toEqual({
            ok: false,
            error: "INVALID_DRAFT_PAYLOAD",
        });
    });

    it("keeps partially filled custom fields and drops blank rows", () => {
        const form: CredentialFormSchemaType = {
            ...validForm(),
            CustomFields: [
                {
                    ID: "cf-1",
                    Name: "SS",
                    Type: CustomFieldType.Text,
                    Value: "",
                },
                {
                    ID: "cf-2",
                    Name: "",
                    Type: CustomFieldType.Text,
                    Value: "v",
                },
                {
                    ID: "cf-3",
                    Name: "",
                    Type: CustomFieldType.Text,
                    Value: "",
                },
                {
                    ID: "cf-4",
                    Name: "kept",
                    Type: CustomFieldType.Text,
                    Value: "value",
                },
            ],
        };
        const res = validateSaveCredentialDraftRequest({
            mode: "create",
            form,
        });
        expect(res.ok && res.request.form.CustomFields).toEqual([
            form.CustomFields[0],
            form.CustomFields[1],
            form.CustomFields[3],
        ]);
    });
});
