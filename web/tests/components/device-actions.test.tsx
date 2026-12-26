import { err, ok } from "neverthrow";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
    beforeEach,
    afterEach,
    describe,
    it,
    expect,
    jest,
} from "@jest/globals";
import { persistVaultMutation } from "@/utils/vault-mutations";
import { useDeviceActions } from "@/components/vault-dashboard/use-device-actions";
import {
    LinkedDevice,
    OnlineServices,
    Vault,
} from "@cryptex-industries/vault-core/vault-utils/vault";

const mockBreak = jest.fn<(input: unknown) => Promise<void>>();
const mockSave = jest.mocked(persistVaultMutation);
const mockInvalidate = jest.fn<() => Promise<void>>();
let mockVault: Vault;
let mockCloudEnabled: boolean;
jest.mock("@/utils/trpc", () => ({
    trpcReact: {
        useUtils: () => ({
            v1: {
                device: { invalidate: mockInvalidate },
                payment: { subscription: { invalidate: mockInvalidate } },
            },
        }),
        v1: {
            device: {
                breakLink: { useMutation: () => ({ mutateAsync: mockBreak }) },
            },
        },
    },
}));
jest.mock("@/utils/vault-mutations", () => ({
    persistVaultMutation: jest.fn(),
}));
jest.mock("@/utils/atoms", () => ({ vaultGet: () => mockVault }));
jest.mock("@/utils/online-services-api-url", () => ({
    isCloudServicesEnabled: () => mockCloudEnabled,
}));
jest.mock("sonner", () => ({
    toast: { success: jest.fn(), error: jest.fn() },
}));
(
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
let actions: ReturnType<typeof useDeviceActions>;
function Harness() {
    actions = useDeviceActions();
    return null;
}
describe("device unlink persistence", () => {
    let container: HTMLDivElement, root: Root;
    let device: LinkedDevice;
    beforeEach(() => {
        jest.clearAllMocks();
        mockBreak.mockResolvedValue();
        mockInvalidate.mockResolvedValue();
        mockSave.mockImplementation(async (_, mutate) => {
            const update = await mutate(mockVault);
            if ("error" in update) return err(update.error);
            mockVault = update.vault;
            return ok(update.result);
        });
        mockCloudEnabled = true;
        mockVault = new Vault();
        mockVault.OnlineServices = new OnlineServices(
            "sender",
            "user",
            "public",
            "private",
        );
        device = new LinkedDevice("Peer", "sync", "key", "kem");
        mockVault.LinkedDevices.Devices.push(device);
        container = document.createElement("div");
        document.body.append(container);
        root = createRoot(container);
        act(() => root.render(<Harness />));
    });
    afterEach(() => {
        act(() => root.unmount());
        container.remove();
    });
    it("keeps a mixed link after server failure until explicit local cleanup", async () => {
        device.SignalingServerID = "custom";
        device.TURNServerIDs = ["turn"];
        await mockVault.upgrade();
        Vault.unbindOnlineServices(mockVault);
        mockBreak.mockRejectedValueOnce(new Error("Offline"));
        await act(async () => {
            await expect(actions.unlink(device)).rejects.toThrow("Offline");
        });
        expect(mockBreak).toHaveBeenCalledWith({ syncId: device.SyncID });
        expect(mockVault.LinkedDevices.Devices).toEqual([device]);
        expect(actions.pendingId).toBeNull();

        await act(async () => actions.unlink(device, true));
        expect(mockBreak).toHaveBeenCalledTimes(1);
        expect(mockVault.LinkedDevices.Devices).toHaveLength(0);
    });
    it("persists after server success and reports a recoverable local save failure", async () => {
        mockSave.mockResolvedValueOnce(err("VAULT_SAVE_FAILED"));
        await act(async () => {
            await expect(actions.unlink(device)).rejects.toThrow(
                "Linked Devices list was kept",
            );
        });
        expect(mockBreak).toHaveBeenCalledWith({ syncId: "sync" });
        expect(mockVault.LinkedDevices.Devices).toEqual([device]);
        expect(mockInvalidate).toHaveBeenCalled();
    });
    it("removes against the latest vault and preserves unrelated links", async () => {
        const other = new LinkedDevice("Other", "sync-2", "key", "kem");
        mockBreak.mockImplementationOnce(async () => {
            mockVault = new Vault();
            mockVault.LinkedDevices.Devices = [device, other];
        });
        await act(async () => actions.unlink(device));
        expect(mockVault.LinkedDevices.Devices).toEqual([other]);
    });
    it("unlinks an older custom TURN link without STUN or Online Services", async () => {
        mockCloudEnabled = false;
        Vault.unbindOnlineServices(mockVault);
        device.SignalingServerID = "custom";
        device.TURNServerIDs = ["turn"];
        await mockVault.upgrade();
        await act(async () => actions.unlink(device));
        expect(mockBreak).not.toHaveBeenCalled();
        expect(mockVault.LinkedDevices.Devices).toHaveLength(0);
    });
    it("keeps an older link using Online Services TURN when the account is gone", async () => {
        mockCloudEnabled = false;
        Vault.unbindOnlineServices(mockVault);
        device.SignalingServerID = "custom";
        device.STUNServerIDs = ["stun"];
        await mockVault.upgrade();
        await act(async () => {
            await expect(actions.unlink(device)).rejects.toThrow(
                "Online Services is unavailable",
            );
        });
        expect(mockVault.LinkedDevices.Devices).toEqual([device]);
    });
});
