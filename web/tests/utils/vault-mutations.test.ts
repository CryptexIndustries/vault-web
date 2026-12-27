/**
 * @jest-environment jsdom
 */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { webcrypto } from "crypto";
import { TextEncoder } from "node:util";

Object.defineProperty(globalThis, "TextEncoder", { value: TextEncoder });

Object.defineProperty(globalThis, "crypto", {
    value: webcrypto,
    writable: true,
});

jest.mock("@/app_lib/vault-core-runtime", () => ({}));

import { createVaultOperations } from "../../src/components/vault-dashboard/sync-controller";
import type { VaultMetadata } from "../../src/app_lib/vault-utils/storage";
import {
    Directory,
    Vault,
    VaultCredential,
} from "@cryptex-industries/vault-core/vault-utils/vault";
import {
    unlockedVaultAtom,
    unlockedVaultMetadataAtom,
    vaultStore,
} from "../../src/utils/atoms";
import {
    persistCredential,
    persistDirectoryDeletion,
    persistVaultMutation,
} from "../../src/utils/vault-mutations";
import {
    clearVaultDEKFromSession,
    setVaultDEKInSession,
} from "../../src/utils/vault-session";

const credential = (id: string, fields: Partial<VaultCredential> = {}) =>
    Object.assign(new VaultCredential(), { ID: id, Name: id }, fields);

function queueSync(
    original: Vault,
    { Directories = [], Credentials = [] }: Partial<Vault>,
) {
    const save: VaultMetadata["save"] = jest.fn(async () => undefined);
    vaultStore.set(unlockedVaultMetadataAtom, { save } as VaultMetadata);
    vaultStore.set(unlockedVaultAtom, original);
    const sync = createVaultOperations().updateItems(
        Directories,
        Credentials,
        [],
        [],
        [],
    );
    return { save, sync };
}

describe("persistVaultMutation", () => {
    beforeEach(async () => {
        clearVaultDEKFromSession();
        setVaultDEKInSession(
            await crypto.subtle.generateKey(
                { name: "AES-GCM", length: 256 },
                false,
                ["encrypt", "decrypt"],
            ),
        );
        vaultStore.set(unlockedVaultAtom, new Vault());
        vaultStore.set(unlockedVaultMetadataAtom, null);
    });

    it("publishes the mutation only after persistence succeeds", async () => {
        let releaseSave!: () => void;
        const saveGate = new Promise<void>((resolve) => {
            releaseSave = resolve;
        });
        const save = jest.fn(async () => saveGate);
        vaultStore.set(unlockedVaultMetadataAtom, {
            save,
        } as unknown as VaultMetadata);

        const pending = persistVaultMutation(
            "credential.upsert",
            (currentVault) => {
                const next = Object.assign(new Vault(), currentVault, {
                    Credentials: [...currentVault.Credentials, credential("a")],
                });
                return { vault: next, result: undefined };
            },
        );

        await Promise.resolve();
        expect(vaultStore.get(unlockedVaultAtom).Credentials).toHaveLength(0);

        releaseSave();
        await pending;
        expect(vaultStore.get(unlockedVaultAtom).Credentials).toEqual([
            expect.objectContaining({ ID: "a" }),
        ]);
    });

    it("serializes mutations and gives each one the latest committed vault", async () => {
        let releaseFirstSave!: () => void;
        const firstSaveGate = new Promise<void>((resolve) => {
            releaseFirstSave = resolve;
        });
        let markFirstSaveStarted!: () => void;
        const firstSaveStarted = new Promise<void>((resolve) => {
            markFirstSaveStarted = resolve;
        });
        let saveCount = 0;
        const save = jest.fn(async () => {
            saveCount += 1;
            if (saveCount === 1) {
                markFirstSaveStarted();
                await firstSaveGate;
            }
        });
        vaultStore.set(unlockedVaultMetadataAtom, {
            save,
        } as unknown as VaultMetadata);

        const add = (id: string) =>
            persistVaultMutation("credential.upsert", (currentVault) => {
                const next = Object.assign(new Vault(), currentVault, {
                    Credentials: [...currentVault.Credentials, credential(id)],
                });
                return { vault: next, result: undefined };
            });

        const first = add("a");
        const second = add("b");
        await firstSaveStarted;
        expect(save).toHaveBeenCalledTimes(1);

        releaseFirstSave();
        await Promise.all([first, second]);

        expect(save).toHaveBeenCalledTimes(2);
        expect(
            vaultStore
                .get(unlockedVaultAtom)
                .Credentials.map((entry) => entry.ID),
        ).toEqual(["a", "b"]);
    });

    it.each([
        {
            change: { Version: 1, Password: "new" },
            error: "CREDENTIAL_CHANGED",
        },
        {
            change: { Hash: "new", Password: "new", DateModifiedTimestamp: 2 },
            error: "CREDENTIAL_CHANGED",
        },
        {
            change: { Version: 1, Deleted: true, Password: "" },
            error: "CREDENTIAL_DELETED",
        },
    ])(
        "blocks a pending edit when sync applies $change first",
        async ({ change, error }) => {
            const opened = credential("login", {
                Password: "old",
                Hash: "original",
                DateModifiedTimestamp: 1,
            });
            const original = new Vault();
            original.Credentials = [opened];
            const { save, sync } = queueSync(original, {
                Credentials: [Object.assign({}, opened, change)],
            });
            const draft = Object.assign({}, opened, { Notes: "my draft" });
            const [, result] = await Promise.all([
                sync,
                persistCredential(draft, opened),
            ]);
            expect(result.isErr() && result.error).toBe(error);
            expect(save).toHaveBeenCalledTimes(1);
            expect(
                vaultStore.get(unlockedVaultAtom).Credentials[0],
            ).toMatchObject({
                Notes: "",
                ...change,
            });
        },
    );

    it("saves the notes after a queued password change to another login", async () => {
        const opened = credential("login", { Password: "unchanged" });
        const vault = new Vault();
        vault.Credentials = [opened, credential("other", { Password: "old" })];
        const { sync } = queueSync(vault, {
            Credentials: [credential("other", { Version: 1, Password: "new" })],
        });
        const draft = Object.assign({}, opened, { Notes: "my draft" });
        await Promise.all([sync, persistCredential(draft, opened)]);
        expect(vaultStore.get(unlockedVaultAtom).Credentials).toMatchObject([
            {
                ID: "login",
                Password: "unchanged",
                Version: 1,
                Notes: "my draft",
            },
            { ID: "other", Password: "new", Version: 1 },
        ]);
    });

    it.each(["creating", "editing"])(
        "blocks %s a login when sync removes its directory",
        async (action) => {
            const directory = new Directory("Work");
            const login = credential("login", { DirectoryID: directory.ID });
            const opened = action === "editing" ? login : null;
            const original = new Vault();
            original.Directories = [directory];
            original.Credentials = opened ? [opened] : [];
            const draft = Object.assign({}, login, {
                ID: opened?.ID ?? null,
                Password: "unsaved password",
            });

            const { save, sync } = queueSync(original, {
                Directories: [
                    Object.assign({}, directory, { Deleted: true, Version: 1 }),
                ],
            });
            const [, result] = await Promise.all([
                sync,
                persistCredential(draft, opened),
            ]);
            expect(result.isErr() && result.error).toBe("DIRECTORY_NOT_FOUND");
            expect(save).toHaveBeenCalledTimes(1);

            draft.DirectoryID = "";
            const retry = await persistCredential(draft, opened);
            expect(retry.isOk() && retry.value).toMatchObject({
                DirectoryID: "",
                Password: draft.Password,
            });
        },
    );

    it("preserves a password synced while the directory confirmation is open", async () => {
        const directory = new Directory("Work");
        const original = new Vault();
        original.Directories = [directory];
        const login = credential("login", { DirectoryID: directory.ID });
        original.Credentials = [login];
        const incoming = Object.assign({}, login, {
            Version: 1,
            Password: "new password",
        });
        const { sync } = queueSync(original, { Credentials: [incoming] });

        await Promise.all([sync, persistDirectoryDeletion(directory)]);
        const updated = vaultStore.get(unlockedVaultAtom);
        expect(updated.Directories[0]?.Deleted).toBe(true);
        expect(updated.Credentials).toEqual([incoming]);
    });

    it("keeps the current state when persistence fails", async () => {
        const original = new Vault();
        original.Credentials = [credential("original")];
        vaultStore.set(unlockedVaultAtom, original);
        vaultStore.set(unlockedVaultMetadataAtom, {
            save: jest.fn(async () => {
                throw new Error("disk full");
            }),
        } as unknown as VaultMetadata);

        const result = await persistVaultMutation(
            "credential.delete",
            (currentVault) => ({
                vault: Object.assign(new Vault(), currentVault, {
                    Credentials: [],
                }),
                result: undefined,
            }),
        );

        expect(result.isErr()).toBe(true);
        expect(vaultStore.get(unlockedVaultAtom)).toBe(original);
    });

    it("persists a mutation that returns the current vault", async () => {
        const original = new Vault();
        const save = jest.fn(async () => undefined);
        vaultStore.set(unlockedVaultAtom, original);
        vaultStore.set(unlockedVaultMetadataAtom, {
            save,
        } as unknown as VaultMetadata);

        const result = await persistVaultMutation(
            "vault.configuration",
            (currentVault) => ({ vault: currentVault, result: "unchanged" }),
        );

        expect(result.isOk() && result.value).toBe("unchanged");
        expect(save).toHaveBeenCalledTimes(1);
        expect(vaultStore.get(unlockedVaultAtom)).toBe(original);
    });
});
