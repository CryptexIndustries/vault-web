import { describe, expect, it, jest } from "@jest/globals";
import * as VaultUtilTypes from "@cryptex-industries/vault-core/proto";
import { EncryptedBlob } from "@cryptex-industries/vault-core/vault-utils/encryption";
import { decryptWithDEK } from "@cryptex-industries/vault-core/vault-utils/envelope-encryption";
import {
    decodeReceivedVault,
    Vault,
} from "@cryptex-industries/vault-core/vault-utils/vault";

jest.mock("react-native-mmkv", () => ({ MMKV: class {} }));
jest.mock("react-native-quick-base64", () => ({}));
jest.mock("expo-secure-store", () => ({}));

const { serializeVault } =
    require("@/app_lib/vault-utils/storage") as typeof import("@/app_lib/vault-utils/storage");
const { unknownRelayMessage } =
    require("@/agent/relay-wording") as typeof import("@/agent/relay-wording");

function vaultWithDeviceLocalFields() {
    const vault = new Vault();
    vault.AgentApprover = {
        ...VaultUtilTypes.AgentApproverSettings.decode(new Uint8Array()),
        SignSeed: new Uint8Array(32).fill(1),
        KEMSeed: new Uint8Array(32).fill(2),
    };
    vault.ShareSettings = VaultUtilTypes.ShareSettings.decode(new Uint8Array());
    expect(
        VaultUtilTypes.Vault.decode(VaultUtilTypes.Vault.encode(vault).finish())
            .AgentApprover,
    ).toBeDefined();
    return vault;
}

describe("device-local vault fields", () => {
    it("backups and exports keep SSH activity and leave out the approver identity", async () => {
        const vault = vaultWithDeviceLocalFields();
        const agent = {
            ID: "agent-a",
            History: [{ Timestamp: 123, Host: "example.com" }],
            LastUsedTimestamp: 123,
            KnownHosts: [{ Name: "example.com", Fingerprint: "host-key" }],
        };
        vault.ConnectedAgents = [
            VaultUtilTypes.ConnectedAgent.fromPartial(agent),
        ];
        const blob = EncryptedBlob.CreateDefault();
        blob.Envelope = VaultUtilTypes.KeyEnvelope.fromPartial({ Version: 3 });
        const dek = await crypto.subtle.generateKey(
            { name: "AES-GCM", length: 256 },
            false,
            ["encrypt", "decrypt"],
        );
        const encrypted = VaultUtilTypes.EncryptedBlob.decode(
            await serializeVault(vault, blob, dek),
        );
        const plain = await decryptWithDEK(
            dek,
            encrypted.Blob,
            encrypted.HeaderIV,
        );
        if (plain.isErr()) throw new Error(plain.error);
        const backup = VaultUtilTypes.Vault.decode(plain.value);
        expect(backup.AgentApprover).toBeUndefined();
        expect(backup.ConnectedAgents).toMatchObject([agent]);
    });

    it("a received vault never keeps the sender's fields 12 and 14", () => {
        const bytes = VaultUtilTypes.Vault.encode(
            vaultWithDeviceLocalFields(),
        ).finish();
        const received = decodeReceivedVault(bytes, null);
        expect(received.AgentApprover).toBeUndefined();
        expect(received.ShareSettings).toBeUndefined();
    });
});

describe("pairing codes for an unknown relay", () => {
    it("don't call the relay the user's own", () => {
        const message = unknownRelayMessage("https://relay-example.evil/x", []);
        expect(message).toContain(
            "relay-example.evil that this phone doesn't know",
        );
        expect(message).not.toMatch(/your own relay at relay-example/);
        expect(message).not.toMatch(/its access token/i);
    });

    it("warn when the user already has a relay", () => {
        expect(
            unknownRelayMessage("https://relay-example.evil", [
                "https://relay.example.com",
            ]),
        ).toContain(
            "You already use your own relay at https://relay.example.com.",
        );
    });
});
