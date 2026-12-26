import {
    afterEach,
    beforeEach,
    describe,
    expect,
    it,
    jest,
} from "@jest/globals";
import { getVaultCoreRuntime } from "@cryptex-industries/vault-core/runtime";
import { initWebRTC } from "@cryptex-industries/vault-core/synchronization";
import { configureTestVaultCoreRuntime } from "./helpers/vault-core-runtime";

const stun = {
    ID: "stun",
    Name: "STUN",
    Host: "stun.example:3478",
    Version: 1,
};
const turn = {
    ID: "turn",
    Name: "TURN",
    Host: "turn.example:5349",
    Username: "custom-user",
    Password: "custom-pass",
    Version: 1,
};
const issuedTurn = {
    urls: "turn:issued.example:5349",
    username: "issued-user",
    credential: "issued-cred",
};
const unauthorized = Object.assign(new Error("UNAUTHORIZED"), {
    data: { code: "UNAUTHORIZED" },
});

describe("initWebRTC", () => {
    configureTestVaultCoreRuntime();
    const { onlineServicesApi, onlineServicesSessionPort } =
        getVaultCoreRuntime();
    const getTurnCredentials = jest
        .spyOn(onlineServicesApi, "getTurnCredentials")
        .mockResolvedValue({
            iceServers: [issuedTurn],
            expiresAt: Date.now() + 300_000,
        });
    const ensureFresh = jest.spyOn(onlineServicesSessionPort, "ensureFresh");
    const forceReauthenticate = jest.spyOn(
        onlineServicesSessionPort,
        "forceReauthenticate",
    );
    const rtc = jest.fn();
    const original = globalThis.RTCPeerConnection;

    beforeEach(() => {
        jest.clearAllMocks();
        globalThis.RTCPeerConnection =
            rtc as unknown as typeof RTCPeerConnection;
    });

    afterEach(() => {
        globalThis.RTCPeerConnection = original;
    });

    it("uses custom STUN without contacting Online Services", async () => {
        await initWebRTC([stun], []);

        expect(ensureFresh).not.toHaveBeenCalled();
        expect(getTurnCredentials).not.toHaveBeenCalled();
        expect(rtc).toHaveBeenCalledWith({
            iceServers: [{ urls: "stun:stun.example:3478" }],
        });
    });

    it("combines custom STUN with Online Services TURN for a registered link", async () => {
        await initWebRTC([stun], [], { syncId: "sync" });

        expect(ensureFresh).toHaveBeenCalled();
        expect(getTurnCredentials).toHaveBeenCalledWith("sync");
        expect(rtc).toHaveBeenCalledWith({
            iceServers: [{ urls: "stun:stun.example:3478" }, issuedTurn],
        });
    });

    it("keeps custom TURN credentials on a registered link", async () => {
        await initWebRTC([], [turn], { syncId: "sync" });

        expect(ensureFresh).not.toHaveBeenCalled();
        expect(getTurnCredentials).not.toHaveBeenCalled();
        expect(rtc).toHaveBeenCalledWith({
            iceServers: [
                {
                    urls: "turn:turn.example:5349",
                    username: "custom-user",
                    credential: "custom-pass",
                },
            ],
        });
    });

    it("does not reauthenticate for an unrelated error", async () => {
        const badRequest = Object.assign(new Error("BAD_REQUEST"), {
            data: { code: "BAD_REQUEST" },
        });
        getTurnCredentials.mockRejectedValueOnce(badRequest);

        await expect(initWebRTC([], [], { syncId: "sync" })).rejects.toBe(
            badRequest,
        );
        expect(forceReauthenticate).not.toHaveBeenCalled();
    });

    it("propagates the error if reauthentication fails", async () => {
        getTurnCredentials.mockRejectedValueOnce(unauthorized);

        await expect(initWebRTC([], [], { syncId: "sync" })).rejects.toBe(
            unauthorized,
        );
        expect(forceReauthenticate).toHaveBeenCalledTimes(1);
        expect(getTurnCredentials).toHaveBeenCalledTimes(1);
    });

    it("requests TURN credentials again after reauthentication", async () => {
        getTurnCredentials.mockRejectedValueOnce(unauthorized);
        forceReauthenticate.mockResolvedValueOnce(true);

        await initWebRTC([], [], { syncId: "sync" });

        expect(forceReauthenticate).toHaveBeenCalledTimes(1);
        expect(getTurnCredentials).toHaveBeenCalledTimes(2);
        expect(rtc).toHaveBeenCalledWith({ iceServers: [issuedTurn] });
    });
});
