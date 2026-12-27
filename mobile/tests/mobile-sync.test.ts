import { beforeEach, expect, it, jest } from "@jest/globals";
import type { VaultMetadata } from "@/app_lib/vault-utils/storage";
import { createVaultOperations } from "@/components/sync-controller";
import {
    Vault,
    VaultCredential,
    Directory,
    LinkedDevice,
} from "@cryptex-industries/vault-core/vault-utils/vault";
import {
    displayCredentialsAtom,
    vaultStore,
    unlockedVaultAtom,
    unlockedVaultMetadataAtom,
} from "@/utils/atoms";
import { setVaultDEKInSession } from "@/utils/vault-session";
import {
    noteVaultBackgrounded,
    setVaultTimeoutMinutes,
    stopVaultTimeoutSession,
} from "@/utils/session-timeout";

jest.mock("@/vault-core-runtime", () => ({}));
jest.mock("react-native", () => ({ Platform: { OS: "android" } }));
jest.mock("@react-native-async-storage/async-storage", () => ({}));
jest.mock("@/utils/logging", () => ({ vaultLog: { error: jest.fn() } }));

const save: VaultMetadata["save"] = jest.fn(async () => {});

beforeEach(() => {
    setVaultDEKInSession({ type: "secret" } as CryptoKey);
    vaultStore.set(unlockedVaultAtom, new Vault());
    vaultStore.set(unlockedVaultMetadataAtom, { save } as VaultMetadata);
});

it("rejects peer secret reads after the background deadline", async () => {
    jest.useFakeTimers();
    try {
        jest.setSystemTime(1_000_000);
        setVaultTimeoutMinutes(1);
        const operations = createVaultOperations();
        noteVaultBackgrounded();
        jest.setSystemTime(1_060_000);
        await expect(operations.getSyncSigningPrivateKey()).rejects.toThrow(
            "no longer unlocked",
        );
        await expect(operations.getItems([])).rejects.toThrow(
            "no longer unlocked",
        );
    } finally {
        stopVaultTimeoutSession();
        jest.useRealTimers();
    }
});

it("persists sync time without a mounted Devices screen or mutating its snapshot", async () => {
    const vault = vaultStore.get(unlockedVaultAtom);
    const device = Object.assign(
        new LinkedDevice("Peer", "sync", "signing", "kem"),
        {
            ID: "peer",
            LastSync: "",
        },
    );
    vault.LinkedDevices.Devices = [device];
    await createVaultOperations().recordSynchronization!("peer");
    expect(save).toHaveBeenCalledTimes(1);
    expect(
        vaultStore.get(unlockedVaultAtom).LinkedDevices.Devices[0]!.LastSync,
    ).not.toBe("");
    expect(device.LastSync).toBe("");
});

it("refuses to read keys or apply remote records to a different unlock session", async () => {
    const operations = createVaultOperations();
    setVaultDEKInSession({ type: "secret" } as CryptoKey);
    await expect(operations.getSyncSigningPrivateKey()).rejects.toThrow(
        "no longer unlocked",
    );
    await expect(
        operations.updateItems([], [new VaultCredential()], [], [], []),
    ).rejects.toThrow("Failed to apply sync items");
    expect(save).not.toHaveBeenCalled();
});

it("awaits directory normalization and does not mutate the previous snapshot", async () => {
    const vault = vaultStore.get(unlockedVaultAtom);
    const original = Object.assign(new Directory(), {
        ID: "b",
        Name: "Work",
        Version: 1,
    });
    vault.Directories = [original];
    const incoming = Object.assign(new Directory(), {
        ID: "a",
        Name: "Work",
        Version: 1,
    });
    await createVaultOperations().updateItems([incoming], [], [], [], []);
    const updated = vaultStore.get(unlockedVaultAtom);
    expect(updated.Directories.find((d) => d.ID === "b")?.Name).toBe(
        "Work (2)",
    );
    expect(original.Name).toBe("Work");
    expect(updated.Directories.find((d) => d.ID === "b")?.Hash).not.toBe("");
});

it("shows a late password edit under No directory without changing its sync record", async () => {
    const vault = vaultStore.get(unlockedVaultAtom);
    const directory = new Directory("Work");
    const saved = Object.assign(new VaultCredential(), {
        DirectoryID: directory.ID,
        Password: "old",
    });
    vault.Directories = [directory];
    vault.Credentials = [saved];
    const sync = createVaultOperations();
    await sync.updateItems(
        [{ ...directory, Deleted: true, Version: directory.Version + 1 }],
        [],
        [],
        [],
        [],
    );
    const incoming = { ...saved, Password: "new", Version: saved.Version + 1 };
    await sync.updateItems([], [incoming], [], [], []);

    expect(vaultStore.get(displayCredentialsAtom)[0]).toMatchObject({
        DirectoryID: "",
        Password: "new",
        Deleted: false,
    });
    expect(vaultStore.get(unlockedVaultAtom).Credentials[0]).toMatchObject({
        DirectoryID: directory.ID,
        Version: incoming.Version,
        Password: "new",
    });
});

it("retains unchanged credentials and applies newer tombstones", async () => {
    const vault = vaultStore.get(unlockedVaultAtom);
    const unchanged = Object.assign(new VaultCredential(), {
        ID: "keep",
        Version: 5,
    });
    const deleted = Object.assign(new VaultCredential(), {
        ID: "delete",
        Version: 1,
    });
    vault.Credentials = [unchanged, deleted];
    await createVaultOperations().updateItems(
        [],
        [
            Object.assign(new VaultCredential(), { ID: "keep", Version: 1 }),
            Object.assign(new VaultCredential(), {
                ID: "delete",
                Version: 2,
                Deleted: true,
            }),
        ],
        [],
        [],
        [],
    );
    const result = vaultStore.get(unlockedVaultAtom).Credentials;
    expect(result.find((c) => c.ID === "keep")).toBe(unchanged);
    expect(result.find((c) => c.ID === "delete")?.Deleted).toBe(true);
    expect(deleted.Deleted).toBe(false);
});
