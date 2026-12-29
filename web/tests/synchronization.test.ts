import {
    afterEach,
    beforeAll,
    describe,
    expect,
    it,
    jest,
} from "@jest/globals";
import { webcrypto } from "node:crypto";
import { TextDecoder, TextEncoder } from "util";

import * as VaultUtilTypes from "@cryptex-industries/vault-core/proto";
import { SyncConnectionController } from "@cryptex-industries/vault-core/synchronization";
import type { VaultOperations } from "@cryptex-industries/vault-core/synchronization";
import { SynchronizationEnvelope } from "@cryptex-industries/vault-core/synchronization-utils";
import { ensureSyncKemKeypair } from "@cryptex-industries/vault-core/vault-utils/post-quantum-kem";
import { ensureSyncSigningKeypair } from "@cryptex-industries/vault-core/vault-utils/sync-signing";
import { LinkedDevices } from "@cryptex-industries/vault-core/vault-utils/vault";
import * as syncCrypto from "@cryptex-industries/vault-core/vault-utils/sync-crypto";
import { createBackupDestinationRecord } from "@cryptex-industries/vault-core/vault-utils/backup-destinations";
import {
    appendConnectedAgentHistory,
    createConnectedAgentRecord,
    mergeReceivedConnectedAgents,
    updateConnectedAgentRecord,
} from "@cryptex-industries/vault-core/vault-utils/connected-agents";
import {
    getSyncVersionVectors,
    selectSyncItems,
} from "@cryptex-industries/vault-core/sync-operations";

if (!globalThis.crypto?.subtle) {
    Object.defineProperty(globalThis, "crypto", {
        value: webcrypto,
        writable: true,
    });
}
Object.defineProperty(globalThis, "TextEncoder", {
    value: TextEncoder,
    writable: true,
});
Object.defineProperty(globalThis, "TextDecoder", {
    value: TextDecoder,
    writable: true,
});

jest.mock("../src/env/public", () => ({
    env: {
        NEXT_PUBLIC_PUSHER_APP_KEY: "test-key",
        NEXT_PUBLIC_PUSHER_APP_HOST: "localhost",
        NEXT_PUBLIC_PUSHER_APP_PORT: "6001",
        NEXT_PUBLIC_PUSHER_APP_TLS: false,
    },
}));

jest.mock("../src/utils/trpc", () => ({
    trpc: {
        v1: {
            device: {
                signalingAuthChannel: {
                    mutate: jest.fn(async () => ({ auth: "stub-auth" })),
                },
                turnCredentials: {
                    mutate: jest.fn(async () => ({ iceServers: [] })),
                },
            },
        },
    },
}));

import { configureTestVaultCoreRuntime } from "./helpers/vault-core-runtime";
import { trpc } from "../src/utils/trpc";

configureTestVaultCoreRuntime({ trpc });

type SyncHandle = {
    resetPeer(deviceID: string): void;
    ensureOutboundSession(
        deviceID: string,
        channel: RTCDataChannel,
    ): Promise<unknown>;
    transmitSyncHello(
        deviceID: string,
        dataChannel: RTCDataChannel,
    ): Promise<void>;
    onDataChannelMessage(
        remoteDeviceID: string,
        dataChannel: RTCDataChannel,
        event: MessageEvent,
    ): Promise<void>;
};

function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

type KeySet = {
    local: LinkedDevices;
    remote: LinkedDevices;
};

let keys: KeySet;

beforeAll(async () => {
    keys = {
        local: new LinkedDevices(),
        remote: new LinkedDevices(),
    };
    await ensureSyncSigningKeypair(keys.local);
    await ensureSyncKemKeypair(keys.local);
    await ensureSyncSigningKeypair(keys.remote);
    await ensureSyncKemKeypair(keys.remote);
});

const asArrayBuffer = (bytes: Uint8Array | ArrayBuffer): ArrayBuffer =>
    bytes instanceof ArrayBuffer
        ? bytes
        : (bytes.buffer.slice(
              bytes.byteOffset,
              bytes.byteOffset + bytes.byteLength,
          ) as ArrayBuffer);

const createMessageEvent = (bytes: Uint8Array | ArrayBuffer): MessageEvent =>
    ({ data: asArrayBuffer(bytes) }) as MessageEvent;

const versionVector = (id: string): VaultUtilTypes.VersionVector => ({
    ID: id,
    Hash: `hash-${id}`,
    Version: 1,
    DateModifiedTimestamp: 1,
    Deleted: false,
});

function createOps(
    own: LinkedDevices,
    peer: LinkedDevices,
    records: VaultUtilTypes.SyncDataResponseMessage,
): VaultOperations {
    return {
        getCredentialVersionVectors: async () =>
            getSyncVersionVectors(records.Credentials),
        getDirectoryVersionVectors: async () =>
            getSyncVersionVectors(records.Directories),
        getShareLinkVersionVectors: async () =>
            getSyncVersionVectors(records.ShareLinks),
        getConnectedAgentVersionVectors: async () =>
            getSyncVersionVectors(records.ConnectedAgents),
        getBackupDestinationVersionVectors: async () =>
            getSyncVersionVectors(records.BackupDestinations),
        getItems: async (items) => selectSyncItems(records, items),
        updateItems: async (_, credentials, _links, agents) => {
            records.Credentials.push(...credentials);
            records.ConnectedAgents = mergeReceivedConnectedAgents(
                records.ConnectedAgents,
                agents,
            );
        },
        getSynchronizationConfig: async () => own,
        getSyncSigningPublicKey: async () => own.SyncSigningPublicKey,
        getSyncSigningPrivateKey: async () => own.SyncSigningPrivateKey,
        getSyncKemPublicKey: async () => own.SyncKemPublicKey,
        getSyncKemPrivateKey: async () => own.SyncKemPrivateKey,
        getRemoteSyncPublicKey: async () => peer.SyncSigningPublicKey,
        getRemoteSyncKemPublicKey: async () => peer.SyncKemPublicKey,
    };
}

function createPair(
    records: Partial<VaultUtilTypes.SyncDataResponseMessage> = {
        Credentials: [VaultUtilTypes.Credential.create(versionVector("local"))],
    },
) {
    const local = VaultUtilTypes.SyncDataResponseMessage.create(records);
    const remote = VaultUtilTypes.SyncDataResponseMessage.create();
    const localOps = createOps(keys.local, keys.remote, local);
    const remoteOps = createOps(keys.remote, keys.local, remote);
    const localController = new SyncConnectionController(localOps);
    const remoteController = new SyncConnectionController(remoteOps);
    const localSync = (
        localController as unknown as { _vaultItemSynchronization: SyncHandle }
    )._vaultItemSynchronization;
    const remoteSync = (
        remoteController as unknown as { _vaultItemSynchronization: SyncHandle }
    )._vaultItemSynchronization;

    // Channel.send is sync in WebRTC; delivery/handling is async. Track those
    // handlers so tests can drain the full exchange before asserting.
    const pendingDeliveries: Promise<void>[] = [];
    const enqueue = (delivery: Promise<void>) => {
        pendingDeliveries.push(
            delivery.catch(() => undefined).then(() => undefined),
        );
    };
    const flush = async () => {
        // New sends can enqueue while earlier handlers run (hello → echo → …).
        while (pendingDeliveries.length > 0) {
            const batch = pendingDeliveries.splice(0);
            await Promise.all(batch);
        }
    };

    const localChannel = {
        send: jest.fn((bytes: Uint8Array | ArrayBuffer) => {
            enqueue(
                remoteSync.onDataChannelMessage(
                    "local-device",
                    remoteChannel as unknown as RTCDataChannel,
                    createMessageEvent(bytes),
                ),
            );
        }),
    };
    const remoteChannel = {
        send: jest.fn((bytes: Uint8Array | ArrayBuffer) => {
            enqueue(
                localSync.onDataChannelMessage(
                    "remote-device",
                    localChannel as unknown as RTCDataChannel,
                    createMessageEvent(bytes),
                ),
            );
        }),
    };

    return {
        local,
        remote,
        remoteOps,
        localController,
        remoteController,
        localSync,
        remoteSync,
        localChannel: localChannel as unknown as RTCDataChannel,
        remoteChannel: remoteChannel as unknown as RTCDataChannel,
        localSend: localChannel.send,
        remoteSend: remoteChannel.send,
        flush,
    };
}

describe("VaultItemSynchronization encrypted transport", () => {
    function pairedAgent() {
        return createConnectedAgentRecord({
            Name: "build box",
            AgentSignPublicKey: new Uint8Array(32).fill(1),
            AgentKEMPublicKey: new Uint8Array(1216).fill(2),
            Hostname: "build",
            OS: "linux",
            Arch: "amd64",
            AgentVersion: "0.1.0",
            ApproverSignPublicKey: new Uint8Array(32).fill(3),
            ApproverKEMPublicKey: new Uint8Array(1216).fill(4),
            ApproverName: "Laptop",
            RevocationSeed: new Uint8Array(32).fill(5),
            RelayOrigin: "",
            CredentialIDs: [],
            KeysRevision: 0,
        });
    }

    it.each(["web", "phone"])(
        "syncs a phone pause and unsent web history in one round started by %s",
        async (sender) => {
            const agent = await pairedAgent();
            const entry = VaultUtilTypes.AgentRequestRecord.create({
                Timestamp: Date.now(),
                Outcome:
                    VaultUtilTypes.AgentRequestOutcome
                        .AgentOutcomeApprovedByRule,
            });
            const web = await appendConnectedAgentHistory(agent, entry);
            const phone = await updateConnectedAgentRecord(agent, {
                Paused: true,
            });
            const [local, remote] =
                sender === "web" ? [web, phone] : [phone, web];
            const pair = createPair({ ConnectedAgents: [local] });
            pair.remote.ConnectedAgents = [remote];

            await pair.localSync.transmitSyncHello(
                "remote-device",
                pair.localChannel,
            );
            await pair.flush();

            expect(pair.local.ConnectedAgents).toEqual(
                pair.remote.ConnectedAgents,
            );
            expect(pair.local.ConnectedAgents).toMatchObject([
                { Paused: true, History: [entry] },
            ]);
        },
    );

    it("preserves password edits during SSH activity and rejects stale agent settings", async () => {
        const agent = await pairedAgent();
        const { local, remote, localSync, localChannel, flush } = createPair({
            ConnectedAgents: [agent],
        });
        const paused = await updateConnectedAgentRecord(agent, {
            Paused: true,
        });
        await localSync.transmitSyncHello("remote-device", localChannel);
        local.ConnectedAgents = [paused];
        await flush();
        expect(remote.ConnectedAgents).toEqual([]);

        const credential = VaultUtilTypes.Credential.create({
            ...versionVector("login"),
            Password: "updated",
        });
        local.Credentials = [credential];
        const activity = await appendConnectedAgentHistory(
            paused,
            VaultUtilTypes.AgentRequestRecord.create({
                Timestamp: Date.now(),
                Outcome: VaultUtilTypes.AgentRequestOutcome.AgentOutcomeRefused,
            }),
        );
        await localSync.transmitSyncHello("remote-device", localChannel);
        local.ConnectedAgents = [activity];
        await flush();
        expect(remote.Credentials).toEqual([credential]);
        expect(remote.ConnectedAgents).toEqual([paused]);

        await localSync.transmitSyncHello("remote-device", localChannel);
        await flush();
        expect(remote.ConnectedAgents).toEqual([activity]);
    });

    it("requests and applies backup destinations the remote is missing", async () => {
        const destination = createBackupDestinationRecord({
            Name: "Garage",
            Endpoint: "https://s3.example.com",
            Region: "garage",
            Bucket: "vault-backups",
            Prefix: "",
            PathStyle: true,
            AccessKeyID: "GK123",
            SecretAccessKey: "secret",
            KeepAll: false,
        });
        const pair = createPair({ BackupDestinations: [destination] });
        const updateItems = jest.spyOn(pair.remoteOps, "updateItems");

        await pair.localSync.transmitSyncHello(
            "remote-device",
            pair.localChannel,
        );
        await pair.flush();

        expect(updateItems).toHaveBeenCalledWith([], [], [], [], [destination]);
    });

    it("does not record completion after a failed save and allows a later retry", async () => {
        const pair = createPair();
        const record = jest.fn(async () => undefined);
        pair.remoteOps.recordSynchronization = record;
        const senderCompleted = jest.spyOn(
            pair.localController,
            "broadcastWebRTCSynchronizedEvent",
        );
        const completed = jest.spyOn(
            pair.remoteController,
            "broadcastWebRTCSynchronizedEvent",
        );
        const updateItems = jest
            .spyOn(pair.remoteOps, "updateItems")
            .mockRejectedValueOnce(new Error("Storage unavailable"));

        await pair.localSync.transmitSyncHello(
            "remote-device",
            pair.localChannel,
        );
        await pair.flush();
        expect(updateItems).toHaveBeenCalledTimes(1);
        expect(record).not.toHaveBeenCalled();
        expect(completed).not.toHaveBeenCalled();
        expect(senderCompleted).not.toHaveBeenCalled();

        await pair.localSync.transmitSyncHello(
            "remote-device",
            pair.localChannel,
        );
        await pair.flush();
        expect(updateItems).toHaveBeenCalledTimes(2);
        expect(record).toHaveBeenCalledTimes(1);
        expect(completed).toHaveBeenCalledTimes(1);
        expect(senderCompleted).toHaveBeenCalledTimes(1);
    });

    it("does not publish a handshake that finishes after disconnect", async () => {
        const pair = createPair();
        const entered = deferred();
        const release = deferred();
        const derive = syncCrypto.deriveAeadKey;
        const spy = jest
            .spyOn(syncCrypto, "deriveAeadKey")
            .mockImplementationOnce(async (...args) => {
                entered.resolve();
                await release.promise;
                return derive(...args);
            });
        try {
            const pending = pair.localSync.ensureOutboundSession(
                "remote-device",
                pair.localChannel,
            );
            expect(
                pair.localSync.ensureOutboundSession(
                    "remote-device",
                    pair.localChannel,
                ),
            ).toBe(pending);
            await entered.promise;
            pair.localSync.resetPeer("remote-device");
            release.resolve();
            await expect(pending).resolves.toBeNull();
            expect(pair.localSend).not.toHaveBeenCalled();
        } finally {
            release.resolve();
            spy.mockRestore();
        }
    });

    it("drops in-flight and queued ciphertext after disconnect", async () => {
        const pair = createPair();
        await pair.localSync.transmitSyncHello(
            "remote-device",
            pair.localChannel,
        );
        await pair.flush();
        pair.localSend.mockClear();
        const entered = deferred();
        const release = deferred();
        const seal = syncCrypto.sealAead;
        const spy = jest
            .spyOn(syncCrypto, "sealAead")
            .mockImplementationOnce(async (...args) => {
                entered.resolve();
                await release.promise;
                return seal(...args);
            });
        try {
            const sends = [
                pair.localSync.transmitSyncHello(
                    "remote-device",
                    pair.localChannel,
                ),
                pair.localSync.transmitSyncHello(
                    "remote-device",
                    pair.localChannel,
                ),
            ];
            await entered.promise;
            pair.localSync.resetPeer("remote-device");
            pair.remoteSync.resetPeer("local-device");
            release.resolve();
            await Promise.all(sends);
            expect(pair.localSend).not.toHaveBeenCalled();
            await pair.localSync.transmitSyncHello(
                "remote-device",
                pair.localChannel,
            );
            await pair.flush();
            expect(pair.localSend).toHaveBeenCalled();
        } finally {
            release.resolve();
            spy.mockRestore();
        }
    });

    it("recovers from a synchronous handshake send failure", async () => {
        const pair = createPair();
        pair.localSend.mockImplementationOnce(() => {
            throw new Error("channel closed");
        });
        await expect(
            pair.localSync.ensureOutboundSession(
                "remote-device",
                pair.localChannel,
            ),
        ).rejects.toThrow("channel closed");
        await pair.localSync.transmitSyncHello(
            "remote-device",
            pair.localChannel,
        );
        await pair.flush();
        expect(pair.localSend.mock.calls.length).toBeGreaterThan(2);
    });

    it("converges on one session when both devices sync concurrently", async () => {
        const pair = createPair();
        const localError = jest.spyOn(
            pair.localController,
            "broadcastWebRTCSyncErrorEvent",
        );
        const remoteError = jest.spyOn(
            pair.remoteController,
            "broadcastWebRTCSyncErrorEvent",
        );
        await Promise.all([
            pair.localSync.transmitSyncHello(
                "remote-device",
                pair.localChannel,
            ),
            pair.remoteSync.transmitSyncHello(
                "local-device",
                pair.remoteChannel,
            ),
            pair.localSync.transmitSyncHello(
                "remote-device",
                pair.localChannel,
            ),
        ]);
        await pair.flush();
        const messages = [
            ...pair.localSend.mock.calls,
            ...pair.remoteSend.mock.calls,
        ]
            .map((call) =>
                VaultUtilTypes.SynchronizationEnvelope.decode(
                    new Uint8Array(call[0] as ArrayBuffer),
                ),
            )
            .filter(
                (message) =>
                    message.Command ===
                    VaultUtilTypes.SyncWireMessageCommand.SyncEncryptedMessage,
            );
        expect(messages.length).toBeGreaterThanOrEqual(6);
        expect(new Set(messages.map((message) => message.SessionID)).size).toBe(
            1,
        );
        expect(localError).not.toHaveBeenCalled();
        expect(remoteError).not.toHaveBeenCalled();
    });

    it("starts a fresh session after the previous connection is cleared", async () => {
        const pair = createPair();
        await pair.localSync.transmitSyncHello(
            "remote-device",
            pair.localChannel,
        );
        await pair.flush();
        const firstSession = VaultUtilTypes.SynchronizationEnvelope.decode(
            new Uint8Array(pair.localSend.mock.calls[0]![0] as ArrayBuffer),
        ).SessionID;
        pair.localSync.resetPeer("remote-device");
        pair.remoteSync.resetPeer("local-device");
        pair.localSend.mockClear();
        await pair.localSync.transmitSyncHello(
            "remote-device",
            pair.localChannel,
        );
        await pair.flush();
        const nextSession = VaultUtilTypes.SynchronizationEnvelope.decode(
            new Uint8Array(pair.localSend.mock.calls[0]![0] as ArrayBuffer),
        );
        expect(nextSession.Command).toBe(
            VaultUtilTypes.SyncWireMessageCommand.SyncSessionInit,
        );
        expect(nextSession.SessionID).not.toBe(firstSession);
    });

    it("starts an authenticated ML-KEM session before sending sync data", async () => {
        const { localSync, localChannel, localSend } = createPair();

        await localSync.transmitSyncHello("remote-device", localChannel);

        expect(localSend).toHaveBeenCalled();
        const first = VaultUtilTypes.SynchronizationEnvelope.decode(
            new Uint8Array(localSend.mock.calls[0]![0] as ArrayBuffer),
        );
        expect(first.Command).toBe(
            VaultUtilTypes.SyncWireMessageCommand.SyncSessionInit,
        );
        expect(first.KemCiphertext.length).toBeGreaterThan(0);
        expect(first.HandshakeSignature.length).toBeGreaterThan(0);

        const encrypted = localSend.mock.calls
            .map((call) =>
                VaultUtilTypes.SynchronizationEnvelope.decode(
                    new Uint8Array(call[0] as ArrayBuffer),
                ),
            )
            .find(
                (message) =>
                    message.Command ===
                    VaultUtilTypes.SyncWireMessageCommand.SyncEncryptedMessage,
            );
        expect(encrypted).toBeDefined();
        expect(encrypted?.Ciphertext.length).toBeGreaterThan(0);
        expect(encrypted?.Ciphertext).not.toEqual(
            expect.arrayContaining(
                Array.from(new TextEncoder().encode("local")),
            ),
        );
    });

    it("rejects plaintext legacy sync messages", async () => {
        const { localController, localSync, localChannel } = createPair();
        const errorSpy = jest
            .spyOn(localController, "broadcastWebRTCSyncErrorEvent")
            .mockImplementation(() => undefined);
        const plaintext = await SynchronizationEnvelope.createSyncHelloMessage([
            versionVector("legacy"),
        ]);

        await localSync.onDataChannelMessage(
            "remote-device",
            localChannel,
            createMessageEvent(plaintext.data),
        );

        expect(errorSpy).toHaveBeenCalledWith("remote-device");
    });

    it("rejects tampered encrypted messages", async () => {
        const {
            localSync,
            remoteSync,
            localChannel,
            remoteChannel,
            localSend,
        } = createPair();
        await localSync.transmitSyncHello("remote-device", localChannel);

        const encrypted = localSend.mock.calls
            .map((call) => new Uint8Array(call[0] as ArrayBuffer))
            .find((bytes) => {
                const envelope =
                    VaultUtilTypes.SynchronizationEnvelope.decode(bytes);
                return (
                    envelope.Command ===
                    VaultUtilTypes.SyncWireMessageCommand.SyncEncryptedMessage
                );
            });
        expect(encrypted).toBeDefined();

        const tampered = new Uint8Array(encrypted!);
        const lastIndex = tampered.length - 1;
        tampered[lastIndex] = (tampered[lastIndex] ?? 0) ^ 1;

        await expect(
            remoteSync.onDataChannelMessage(
                "local-device",
                remoteChannel,
                createMessageEvent(tampered),
            ),
        ).resolves.toBeUndefined();
    });

    it("rejects replayed encrypted messages by sequence", async () => {
        const {
            localSync,
            remoteSync,
            localChannel,
            remoteChannel,
            localSend,
            remoteSend,
            flush,
        } = createPair();
        await localSync.transmitSyncHello("remote-device", localChannel);
        await flush();

        const encrypted = localSend.mock.calls
            .map((call) => new Uint8Array(call[0] as ArrayBuffer))
            .find((bytes) => {
                const envelope =
                    VaultUtilTypes.SynchronizationEnvelope.decode(bytes);
                return (
                    envelope.Command ===
                    VaultUtilTypes.SyncWireMessageCommand.SyncEncryptedMessage
                );
            });
        expect(encrypted).toBeDefined();
        const sendsBeforeReplay = remoteSend.mock.calls.length;

        await remoteSync.onDataChannelMessage(
            "local-device",
            remoteChannel,
            createMessageEvent(encrypted!),
        );
        await flush();

        expect(remoteSend.mock.calls).toHaveLength(sendsBeforeReplay);
    });
});

describe("Sync all across linked vaults", () => {
    const controllers: SyncConnectionController[] = [];

    afterEach(() => {
        for (const controller of controllers) controller.teardown();
        controllers.length = 0;
        jest.useRealTimers();
    });

    function linkedVault(id: string, local = false) {
        const own = local ? keys.local : keys.remote;
        const items = VaultUtilTypes.SyncDataResponseMessage.create({
            Credentials: [versionVector(id)],
        });
        const config = Object.assign(new LinkedDevices(), own, {
            Devices: [] as VaultUtilTypes.LinkedDevice[],
        });
        const ops = createOps(config, local ? keys.remote : keys.local, items);
        const controller = new SyncConnectionController(ops);
        controllers.push(controller);
        const internal = controller as unknown as {
            _vaultItemSynchronization: SyncHandle;
            _webRTConnections: Map<
                string,
                { dataChannel: RTCDataChannel; connection: { close(): void } }
            >;
        };
        ops.updateItems = async (_, incoming) => {
            items.Credentials.push(...incoming);
            controller.recordsChanged();
        };
        return {
            id,
            controller,
            records: items.Credentials,
            config,
            ops,
            internal,
        };
    }

    function link(
        phone: ReturnType<typeof linkedVault>,
        peer: ReturnType<typeof linkedVault>,
    ) {
        for (const [from, to] of [
            [phone, peer],
            [peer, phone],
        ] as const) {
            from.config.Devices.push(
                VaultUtilTypes.LinkedDevice.create({
                    ID: to.id,
                    AutoSync: true,
                }),
            );
            const channel = {
                readyState: "open",
                close() {},
                send(bytes: Uint8Array) {
                    void to.internal._vaultItemSynchronization
                        .onDataChannelMessage(
                            from.id,
                            to.internal._webRTConnections.get(from.id)!
                                .dataChannel,
                            createMessageEvent(bytes),
                        )
                        .catch(() => undefined);
                },
            } as unknown as RTCDataChannel;
            from.internal._webRTConnections.set(to.id, {
                connection: { close() {} },
                dataChannel: channel,
            });
        }
    }

    it.each(["phone", "desktop"])(
        "collects and distributes edits in a single request from %s",
        async (source) => {
            jest.useFakeTimers();
            const phone = linkedVault("phone", true);
            const laptop = linkedVault("laptop");
            const tablet = linkedVault("tablet", true);
            const desktop = linkedVault("desktop");
            const browser = linkedVault("browser");
            link(phone, laptop);
            link(laptop, tablet);
            link(phone, desktop);
            link(phone, browser);

            const start = source === "phone" ? phone : desktop;
            start.controller.automaticSync = false;
            const ids = start.config.Devices.map((device) => device.ID);
            const result = await start.controller.syncConnected(ids, {
                all: true,
            });
            for (const id of ids) expect(result.get(id)).toBe(true);
            const vaults = [phone, laptop, tablet, desktop, browser];
            const expected = vaults.map((vault) => vault.id).sort();
            for (const vault of vaults) {
                expect(vault.records.map((item) => item.ID).sort()).toEqual(
                    expected,
                );
            }
        },
        15000,
    );

    it("forwards edits made while a manual sync is waiting for a save", async () => {
        const phone = linkedVault("phone", true);
        const laptop = linkedVault("laptop");
        const tablet = linkedVault("tablet");
        link(phone, laptop);
        link(phone, tablet);
        const saving = deferred();
        const release = deferred();
        const received = deferred();
        const forwarded = deferred();
        const save = phone.ops.updateItems.bind(phone.ops);
        phone.ops.updateItems = async (...items) => {
            saving.resolve();
            await release.promise;
            await save(...items);
            if (phone.records.some((item) => item.ID === "late"))
                received.resolve();
        };
        tablet.ops.recordSynchronization = async () => {
            if (tablet.records.some((item) => item.ID === "late"))
                forwarded.resolve();
        };
        jest.useFakeTimers();
        try {
            const manual = laptop.controller.syncConnected(["phone"]);
            await saving.promise;
            laptop.records.push(
                VaultUtilTypes.Credential.create(versionVector("late")),
            );
            laptop.controller.recordsChanged();
            await jest.advanceTimersByTimeAsync(500);
            release.resolve();
            expect((await manual).get("phone")).toBe(true);
            await received.promise;
            await jest.advanceTimersByTimeAsync(500);
            await forwarded.promise;
            expect(
                tablet.records.filter((record) => record.ID === "late"),
            ).toHaveLength(1);
        } finally {
            release.resolve();
        }
    });

    it("returns saved records before a silent indirect device times out", async () => {
        const phone = linkedVault("phone", true);
        const laptop = linkedVault("laptop");
        const tablet = linkedVault("tablet");
        link(phone, laptop);
        link(phone, tablet);
        laptop.controller.automaticSync = false;
        const save = phone.ops.updateItems.bind(phone.ops);
        phone.ops.updateItems = async (...items) => {
            await jest.advanceTimersByTimeAsync(18_000);
            await save(...items);
        };
        const waiting = deferred();
        const release = deferred();
        tablet.ops.updateItems = async () => {
            waiting.resolve();
            await release.promise;
        };
        jest.useFakeTimers();
        try {
            const pending = laptop.controller.syncConnected(["phone"], {
                all: true,
            });
            await waiting.promise;
            await jest.advanceTimersByTimeAsync(13_000);
            expect((await pending).get("phone")).toBe(false);
            expect(laptop.records.map((record) => record.ID)).toContain(
                "phone",
            );
        } finally {
            release.resolve();
        }
    });

    it("does not confirm a missing record from an indirect device", async () => {
        const phone = linkedVault("phone", true);
        const a = linkedVault("a");
        const b = linkedVault("b");
        const c = linkedVault("c");
        for (const peer of [a, b, c]) link(phone, peer);
        const desktop = linkedVault("desktop", true);
        link(a, desktop);
        a.controller.automaticSync = false;
        b.ops.getItems = async () =>
            VaultUtilTypes.SyncDataResponseMessage.create();
        const result = await a.controller.syncConnected(["phone", "desktop"], {
            all: true,
        });
        expect(result.get("phone")).toBe(false);
        expect(a.records.map((item) => item.ID).sort()).toEqual([
            "a",
            "c",
            "desktop",
            "phone",
        ]);
        expect(c.records.map((record) => record.ID)).toContain("desktop");
    });
});
