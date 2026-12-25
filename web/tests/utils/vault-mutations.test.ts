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

import type { VaultMetadata } from "../../src/app_lib/vault-utils/storage";
import {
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
    persistVaultMutation,
} from "../../src/utils/vault-mutations";
import {
    clearVaultDEKFromSession,
    setVaultDEKInSession,
} from "../../src/utils/vault-session";

const credential = (id: string, fields: Partial<VaultCredential> = {}) =>
    Object.assign(new VaultCredential(), { ID: id, Name: id }, fields);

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
            change: { Hash: "new", Password: "new" },
            error: "CREDENTIAL_CHANGED",
        },
        { change: { Deleted: true }, error: "CREDENTIAL_DELETED" },
    ])(
        "blocks a pending edit when sync applies $change first",
        async ({ change, error }) => {
            const save = jest.fn(async () => undefined);
            vaultStore.set(unlockedVaultMetadataAtom, {
                save,
            } as unknown as VaultMetadata);
            const opened = credential("login", { Password: "old" });
            const original = new Vault();
            original.Credentials = [opened];
            vaultStore.set(unlockedVaultAtom, original);

            const synced = new Vault();
            synced.Credentials = [credential("login", change)];
            const sync = persistVaultMutation("synchronization.apply", () => ({
                vault: synced,
                result: undefined,
            }));
            const edit = persistCredential(
                credential("login", { Password: "old", Notes: "my draft" }),
                opened,
            );

            expect((await sync).isOk()).toBe(true);
            const result = await edit;
            expect(result.isErr() && result.error).toBe(error);
            expect(save).toHaveBeenCalledTimes(1);
            expect(vaultStore.get(unlockedVaultAtom)).toBe(synced);
            expect(synced.Credentials[0]).toMatchObject({
                Notes: "",
                ...change,
            });
        },
    );

    it("saves the notes after a queued password change to another login", async () => {
        vaultStore.set(unlockedVaultMetadataAtom, {
            save: async () => undefined,
        } as unknown as VaultMetadata);
        const opened = credential("login", { Password: "unchanged" });
        const vault = new Vault();
        vault.Credentials = [opened, credential("other", { Password: "old" })];
        vaultStore.set(unlockedVaultAtom, vault);

        const synced = new Vault();
        synced.Credentials = [
            opened,
            credential("other", { Version: 1, Password: "new" }),
        ];
        const sync = persistVaultMutation("synchronization.apply", () => ({
            vault: synced,
            result: undefined,
        }));
        const edit = persistCredential(
            credential("login", { Password: "unchanged", Notes: "my draft" }),
            opened,
        );

        expect((await sync).isOk()).toBe(true);
        expect((await edit).isOk()).toBe(true);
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
