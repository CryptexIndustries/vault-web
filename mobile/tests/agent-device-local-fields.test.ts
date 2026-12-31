import { describe, expect, it, jest } from "@jest/globals";
import { EncryptedBlob } from "@cryptex-industries/vault-core/vault-utils/encryption";
import {
    buildKeyEnvelope,
    decryptWithDEK,
    generateExtractableDEK,
} from "@cryptex-industries/vault-core/vault-utils/envelope-encryption";
import * as VaultUtilTypes from "@cryptex-industries/vault-core/proto";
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
    vault.AgentApprover = VaultUtilTypes.AgentApproverSettings.create({
        SignSeed: new Uint8Array(32).fill(1),
        KEMSeed: new Uint8Array(32).fill(2),
        MLDSASeed: new Uint8Array(32).fill(3),
    });
    vault.ShareSettings = VaultUtilTypes.ShareSettings.create();
    const bytes = VaultUtilTypes.Vault.encode(vault).finish();
    expect(VaultUtilTypes.Vault.decode(bytes).AgentApprover).toEqual(
        vault.AgentApprover,
    );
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
        blob.Envelope = buildKeyEnvelope(
            [],
            VaultUtilTypes.AdditionalKeyProtectionKind.NONE,
            "test-vault",
        );
        const dek = await generateExtractableDEK();
        const backup = EncryptedBlob.fromBinary(
            await serializeVault(vault, blob, dek),
        );
        const opened = await decryptWithDEK(dek, backup.Blob, backup.HeaderIV);
        if (opened.isErr()) throw new Error(opened.error);
        const restored = VaultUtilTypes.Vault.decode(opened.value);
        expect(restored.ConnectedAgents).toMatchObject([agent]);
        expect(restored.AgentApprover).toBeUndefined();
        expect(vault.AgentApprover).toBeDefined();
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
