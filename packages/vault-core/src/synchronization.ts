import Pusher, { type Channel } from "pusher-js";
import { ulid } from "ulidx";
import {
    LinkedDevices,
    shouldAcceptVersionedRecord,
} from "./vault-utils/vault";
import {
    createIceCandidateDiscovery,
    type IceCandidateDiscovery,
} from "./vault-utils/ice-candidate-discovery";

import { ONLINE_SERVICES_SELECTION_ID } from "./consts";
import { constructSyncPresenceChannelName } from "./presence";
import { authorizePresenceChannel } from "./pusher-auth";
import { getVaultCoreRuntime } from "./runtime";
import { getSyncVersionVectors } from "./sync-operations";
import { hashConnectedAgentSettings } from "./vault-utils/connected-agents";
import * as VaultUtilTypes from "./proto/vault";
import {
    VaultItemSynchronizationMessageCommand as Command,
    SyncItemType,
} from "./proto/vault";
import {
    // ManualConflictResolutionDialogData,
    SignalingServerMessageType,
    SignalingStatus,
    SyncConnectionControllerEventType,
    SynchronizationEnvelope,
    WebRTCMessageEventType,
    WebRTCStatus,
    iceServerURL,
    isRTCSessionDescriptionInit,
    type SCCSignalingEventHandler,
    type SCCWebRTCEventHandler,
    type SignalingServerMessage,
} from "./synchronization-utils";
import {
    decapsulateSyncKem,
    encapsulateSyncKem,
} from "./vault-utils/post-quantum-kem";
import { signSyncBytes, verifySyncBytes } from "./vault-utils/sync-signing";
import {
    buildSyncKeyBundle,
    createSessionId,
    deriveAeadKey,
    hashTranscript,
    openAead,
    sealAead,
    syncMessageAad,
    syncSessionAcceptTranscript,
    syncSessionInitTranscript,
    SYNC_PROTOCOL_VERSION,
} from "./vault-utils/sync-crypto";

const syncLog = {
    debug: (message: string, context?: Record<string, unknown>) =>
        getVaultCoreRuntime().syncLog.debug(message, context),
    info: (message: string, context?: Record<string, unknown>) =>
        getVaultCoreRuntime().syncLog.info(message, context),
    warn: (message: string, context?: Record<string, unknown>) =>
        getVaultCoreRuntime().syncLog.warn(message, context),
    error: (message: string, context?: Record<string, unknown>) =>
        getVaultCoreRuntime().syncLog.error(message, context),
};

const signalingLog = {
    debug: (message: string, context?: Record<string, unknown>) =>
        getVaultCoreRuntime().signalingLog.debug(message, context),
    info: (message: string, context?: Record<string, unknown>) =>
        getVaultCoreRuntime().signalingLog.info(message, context),
    warn: (message: string, context?: Record<string, unknown>) =>
        getVaultCoreRuntime().signalingLog.warn(message, context),
    error: (message: string, context?: Record<string, unknown>) =>
        getVaultCoreRuntime().signalingLog.error(message, context),
};

const webrtcLog = {
    debug: (message: string, context?: Record<string, unknown>) =>
        getVaultCoreRuntime().webrtcLog.debug(message, context),
    info: (message: string, context?: Record<string, unknown>) =>
        getVaultCoreRuntime().webrtcLog.info(message, context),
    warn: (message: string, context?: Record<string, unknown>) =>
        getVaultCoreRuntime().webrtcLog.warn(message, context),
    error: (message: string, context?: Record<string, unknown>) =>
        getVaultCoreRuntime().webrtcLog.error(message, context),
};

const env = {
    get NEXT_PUBLIC_PUSHER_APP_KEY() {
        return getVaultCoreRuntime().env.NEXT_PUBLIC_PUSHER_APP_KEY;
    },
    get NEXT_PUBLIC_PUSHER_APP_HOST() {
        return getVaultCoreRuntime().env.NEXT_PUBLIC_PUSHER_APP_HOST;
    },
    get NEXT_PUBLIC_PUSHER_APP_PORT() {
        return getVaultCoreRuntime().env.NEXT_PUBLIC_PUSHER_APP_PORT;
    },
    get NEXT_PUBLIC_PUSHER_APP_TLS() {
        return getVaultCoreRuntime().env.NEXT_PUBLIC_PUSHER_APP_TLS;
    },
};

function onlineServicesApi() {
    return getVaultCoreRuntime().onlineServicesApi;
}

function onlineServicesSessionPort() {
    return getVaultCoreRuntime().onlineServicesSessionPort;
}

/** Only an UNAUTHORIZED tRPC error can be fixed by a fresh session. */
function isUnauthorizedError(error: unknown): boolean {
    return (
        (error as { data?: { code?: unknown } } | null)?.data?.code ===
        "UNAUTHORIZED"
    );
}

/**
 * Interface for vault operations that the VaultItemSynchronization class needs
 */
export interface VaultOperations {
    getCredentialVersionVectors(): Promise<VaultUtilTypes.VersionVector[]>;
    getDirectoryVersionVectors(): Promise<VaultUtilTypes.VersionVector[]>;
    getShareLinkVersionVectors(): Promise<VaultUtilTypes.VersionVector[]>;
    getConnectedAgentVersionVectors(): Promise<VaultUtilTypes.VersionVector[]>;
    getBackupDestinationVersionVectors(): Promise<
        VaultUtilTypes.VersionVector[]
    >;
    getItems(
        items: VaultUtilTypes.SyncItemReference[],
    ): Promise<VaultUtilTypes.SyncDataResponseMessage>;
    /** Resolve only after persistence succeeds; reject on an apply or save failure. */
    updateItems(
        directories: VaultUtilTypes.Directory[],
        credentials: VaultUtilTypes.Credential[],
        shareLinks: VaultUtilTypes.ShareLink[],
        connectedAgents: VaultUtilTypes.ConnectedAgent[],
        backupDestinations: VaultUtilTypes.BackupDestination[],
    ): Promise<void>;
    getSynchronizationConfig(): Promise<VaultUtilTypes.LinkedDevices>;
    getSyncSigningPublicKey(): Promise<string | null>;
    getSyncSigningPrivateKey(): Promise<string | null>;
    getSyncKemPublicKey(): Promise<string | null>;
    getSyncKemPrivateKey(): Promise<string | null>;
    getRemoteSyncPublicKey(linkedDeviceId: string): Promise<string | null>;
    getRemoteSyncKemPublicKey(linkedDeviceId: string): Promise<string | null>;
    recordSynchronization?(linkedDeviceId: string): Promise<void>;
}

export type InitWebRTCOptions = {
    /** Supply the relationship ID to request TURN credentials from Online Services. */
    syncId?: string;
};

const constructSyncChannelName = constructSyncPresenceChannelName;

const MAX_SYNC_ROUNDS_PER_DEVICE = 32;
const SYNC_TIMEOUT_MS = 45_000;
const SYNC_SESSION_ACCEPT_TIMEOUT_MS = 15_000;

export type SyncQueueResult = "Queued" | "Syncing" | "Synced" | "Failed";
type SyncOutcome = "synced" | "incomplete" | "failed";

type SyncRound = {
    stage: "echo" | "comparing" | "requested" | "receipt";
    responder: boolean;
    confirmedProtocol: boolean;
    incomplete?: boolean;
    syncAllID?: string;
    advertisedAgents?: ReadonlyMap<string, VaultUtilTypes.ConnectedAgent>;
    requested?: Map<string, VaultUtilTypes.VersionVector>;
    timeout: ReturnType<typeof setTimeout>;
    forwardUntil: number;
    finish?: (outcome: SyncOutcome) => void;
};

function createReadySignal(): {
    promise: Promise<void>;
    resolve: () => void;
} {
    let resolveReady: (() => void) | undefined;
    const promise = new Promise<void>((resolve) => {
        resolveReady = resolve;
    });

    if (!resolveReady) {
        throw new Error("Failed to initialize readiness signal.");
    }

    return {
        promise,
        resolve: resolveReady,
    };
}

const fetchOnlineServicesTurnServers = async (
    syncId: string,
): Promise<RTCIceServer[]> => {
    await onlineServicesSessionPort().ensureFresh();
    try {
        return (await onlineServicesApi().getTurnCredentials(syncId))
            .iceServers;
    } catch (error) {
        if (
            !isUnauthorizedError(error) ||
            !(await onlineServicesSessionPort().forceReauthenticate())
        )
            throw error;
        return (await onlineServicesApi().getTurnCredentials(syncId))
            .iceServers;
    }
};

export const initWebRTC = async (
    stunServers: VaultUtilTypes.STUNServerConfiguration[],
    turnServers: VaultUtilTypes.TURNServerConfiguration[],
    options?: InitWebRTCOptions,
): Promise<RTCPeerConnection> => {
    const _stunServers = stunServers.map((stunServer) => ({
        urls: iceServerURL("stun", stunServer.Host),
    }));

    const syncId = options?.syncId;
    let _turnServers: RTCIceServer[];
    if (turnServers.length === 0 && syncId) {
        try {
            _turnServers = await fetchOnlineServicesTurnServers(syncId);
        } catch (error) {
            if (_stunServers.length === 0) throw error;
            webrtcLog.warn("Continuing with STUN only", { error });
            _turnServers = [];
        }
    } else {
        if (!turnServers.length && !stunServers.length)
            throw new Error("Select at least one STUN or TURN server.");
        _turnServers = turnServers.map((turnServer) => ({
            urls: iceServerURL("turn", turnServer.Host),
            username: turnServer.Username,
            credential: turnServer.Password,
        }));
    }

    return new RTCPeerConnection({
        iceServers: [..._stunServers, ..._turnServers],
    });
};

/**
 * Should not be used directly. Use the initPusherInstance function instead
 * @param syncID - The sync ID to use when connecting to the Online Services signaling server
 * @returns A new Pusher instance
 */
const onlineServicesPusherInstance = (_syncID: string): Pusher => {
    return new Pusher(env.NEXT_PUBLIC_PUSHER_APP_KEY, {
        wsHost: env.NEXT_PUBLIC_PUSHER_APP_HOST,
        wsPort: parseInt(env.NEXT_PUBLIC_PUSHER_APP_PORT) ?? 6001,
        wssPort: parseInt(env.NEXT_PUBLIC_PUSHER_APP_PORT) ?? 6001,
        forceTLS: env.NEXT_PUBLIC_PUSHER_APP_TLS,
        // encrypted: true,
        enableStats: false,
        enabledTransports: ["ws", "wss"],
        cluster: "",
        userAuthentication: {
            transport: "ajax",
            endpoint: "",
            customHandler: (req, _next) => {
                signalingLog.debug("Pusher auth request", { request: req });
                // return next(req);
            },
        },
        channelAuthorization: {
            transport: "ajax",
            endpoint: "",
            customHandler: async (req, next) => {
                const authorizeChannel = () =>
                    onlineServicesApi().authorizeSignalingChannel({
                        channelName: req.channelName,
                        socketId: req.socketId,
                    });

                try {
                    const data = await authorizeChannel();

                    return next(null, data);
                } catch (e) {
                    const reauthenticated =
                        isUnauthorizedError(e) &&
                        (await onlineServicesSessionPort().forceReauthenticate());
                    if (reauthenticated) {
                        try {
                            const data = await authorizeChannel();
                            return next(null, data);
                        } catch (retryError) {
                            signalingLog.warn(
                                "Failed to authorize Pusher channel after Online Services reauthentication",
                                { error: retryError },
                            );
                            return next(retryError as Error, null);
                        }
                    }

                    signalingLog.warn(
                        "Failed to authorize Pusher channel with Online Services",
                        { error: e },
                    );
                    return next(e as Error, null);
                }
            },
        },
    });
};

/**
 * Initializes a Pusher instance.
 * @param signalingServer - The signaling server configuration to use. If null, the default (Cryptex Vault Online Services) will be used.
 * @param syncID - The sync ID to use when connecting to the signaling server
 * @returns A Pusher instance
 */
export const initPusherInstance = (
    signalingServer: VaultUtilTypes.SignalingServerConfiguration | null,
    syncID: string,
): Pusher => {
    // In case the signaling server is not defined, we'll use the default (Cryptex Vault Online Services) one
    if (!signalingServer) {
        return onlineServicesPusherInstance(syncID);
    }

    // TODO: Remove this workaround. Each device should have a unique user_id
    // The user should be able to choose their own user_id
    const user_id = ulid();

    const usingTLS = parseInt(signalingServer.SecureServicePort) != 0;

    // Else, use the signaling server provided
    return new Pusher(signalingServer.Key, {
        wsHost: signalingServer.Host,
        wsPort: parseInt(signalingServer.ServicePort) ?? 6001,
        wssPort: parseInt(signalingServer.SecureServicePort) ?? 6001,
        forceTLS: usingTLS,
        enableStats: false,
        enabledTransports: ["ws", "wss"],
        cluster: "",
        userAuthentication: undefined,
        channelAuthorization: {
            transport: "jsonp",
            endpoint: "",
            // headersProvider: createAuthHeader,
            customHandler: async (req, next) => {
                signalingLog.debug(
                    "Custom signaling server channel auth request",
                    { channelName: req.channelName },
                );

                const userData = {
                    user_id: user_id,
                    user_info: {
                        id: user_id,
                    },
                };

                try {
                    const data = await authorizePresenceChannel({
                        key: signalingServer.Key,
                        secret: signalingServer.Secret,
                        socketId: req.socketId,
                        channelName: req.channelName,
                        userData,
                    });
                    return next(null, data);
                } catch (error) {
                    return next(
                        error instanceof Error
                            ? error
                            : new Error(String(error)),
                        null,
                    );
                }
            },
        },
    });
};

/**
 * This object manages the signaling and WebRTC connections.
 * A shorthand for "Synchronization Connection Controller" is "SCC".
 */
export class SyncConnectionController {
    private _lifecycleGeneration = 0;
    private _connectAttempts = new Map<string, Promise<boolean>>();
    private _missingSyncIdLogged = new Set<string>();
    private _syncOnOpen = new Set<string>();
    private changeTimer?: ReturnType<typeof setTimeout>;
    private readonly syncAllParents = new Map<string, string | null>();
    private readonly automatic = new Map<string, Promise<SyncOutcome>>();
    private readonly manual = new Map<string, number>();
    private readonly deferredSync = new Set<string>();
    public automaticSync = true;
    // Immutable signaling server event name, over which we transport the signaling data
    private readonly _signalingEventName = "client-private-connection-setup";

    // Map<serverID, Pusher>
    private _signalingServers: Map<string, Pusher>;

    // Map<serverID, status>
    private _signalingServerConnectionStatus: Map<string, SignalingStatus>;

    // Map<serverID, Map<uniqueID, handler>>
    private _syncSignalingConnectionEventHandlers: Map<
        string,
        Map<string, SCCSignalingEventHandler>
    >;

    // Map<deviceID, { connection: RTCPeerConnection; dataChannel: RTCDataChannel | null }>
    private _webRTConnections: Map<
        string,
        { connection: RTCPeerConnection; dataChannel: RTCDataChannel | null }
    >;

    // Map<deviceID, status>
    private _webRTCStatus: Map<string, WebRTCStatus>;
    private readonly _iceCandidateDiscoveries = new WeakMap<
        RTCPeerConnection,
        IceCandidateDiscovery
    >();

    // Map<deviceID, handler>
    private _syncWebRTCEventHandlers: Map<string, SCCWebRTCEventHandler>;

    // Vault operations interface
    private _vaultOperations: VaultOperations;

    // Vault item synchronization handler
    private _vaultItemSynchronization: VaultItemSynchronization;

    constructor(vaultOperations: VaultOperations) {
        this._vaultOperations = vaultOperations;
        this._vaultItemSynchronization = new VaultItemSynchronization(
            vaultOperations,
            this,
        );

        this._signalingServers = new Map();
        this._signalingServerConnectionStatus = new Map();

        this._syncSignalingConnectionEventHandlers = new Map();
        this._syncWebRTCEventHandlers = new Map();

        this._webRTConnections = new Map();
        this._webRTCStatus = new Map();
    }

    public init() {
        syncLog.info("SyncConnectionController initialized");
    }

    /** Close background connections without dropping listeners needed on resume. */
    public pauseConnections() {
        this._lifecycleGeneration += 1;
        this._connectAttempts.clear();
        this._syncOnOpen.clear();
        clearTimeout(this.changeTimer);
        this.automatic.clear();
        this.manual.clear();
        this.deferredSync.clear();
        this.syncAllParents.clear();
        syncLog.info("Pausing signaling and WebRTC connections");

        // Tear down the signaling servers
        this._signalingServers.forEach((server, id) => {
            this._teardownSignalingConnection(id, server);
        });

        // Keep event handlers registered so resumed connections report status.
        this._webRTConnections.forEach((connPackage, id) => {
            this._teardownWebRTCConnection(id, connPackage);
        });

        syncLog.info("Signaling and WebRTC connections paused");
    }

    public teardown() {
        this._syncSignalingConnectionEventHandlers.forEach(
            (handlers, serverID) => {
                handlers.forEach((_, uniqueID) => {
                    this.removeSyncSignalingHandler(serverID, uniqueID);
                });
            },
        );
        this._syncSignalingConnectionEventHandlers.clear();

        this._syncWebRTCEventHandlers.forEach((_, id) => {
            this.removeSyncWebRTCHandler(id);
        });
        this._syncWebRTCEventHandlers.clear();
        this.pauseConnections();

        syncLog.info("SyncConnectionController torn down");
    }

    private _teardownSignalingConnection(id: string, instance: Pusher) {
        signalingLog.info(
            `Tearing down signaling connection for server ${id}`,
            { serverId: id },
        );

        instance.connection.unbind();
        instance.disconnect();
        instance.unbind_global();

        this._signalingServers.delete(id);
        this._signalingServerConnectionStatus.delete(id);
    }

    private _teardownWebRTCConnection(
        id: string,
        instance: {
            connection: RTCPeerConnection;
            dataChannel: RTCDataChannel | null;
        },
    ) {
        webrtcLog.info(`Tearing down WebRTC connection for device ${id}`, {
            deviceId: id,
        });

        // if (
        //     instance.dataChannel &&
        //     instance.dataChannel.readyState !== "closed"
        // ) {
        if (instance.dataChannel) {
            instance.dataChannel.onopen = null;
            instance.dataChannel.onclose = null;
            instance.dataChannel.onerror = null;
            instance.dataChannel.onmessage = null;
            instance.dataChannel.close();
        }
        // }

        this._iceCandidateDiscoveries.get(instance.connection)?.cancel();
        instance.connection.onconnectionstatechange = null;
        instance.connection.onicecandidate = null;
        instance.connection.ondatachannel = null;
        instance.connection.close();

        this._webRTConnections.delete(id);
        this.broadcastWebRTCConnectionEvent(id, WebRTCStatus.Disconnected);
        this._webRTCStatus.delete(id);
        this._vaultItemSynchronization.resetPeer(id);
    }

    public getSignalingStatus(serverID: string): SignalingStatus {
        return (
            this._signalingServerConnectionStatus.get(serverID) ??
            SignalingStatus.Disconnected
        );
    }

    public getWebRTCStatus(deviceID: string): WebRTCStatus {
        return this._webRTCStatus.get(deviceID) ?? WebRTCStatus.Disconnected;
    }

    /**
     * Connects to the signaling server.
     * @param syncID - The device synchronization relationship identifier
     * @param server - The signaling server configuration to use. If null, the default (Cryptex Vault Online Services) will be used.
     * @returns A Pusher instance
     */
    private _connectSignalingServer(
        syncID: string,
        server: VaultUtilTypes.SignalingServerConfiguration | null,
    ) {
        const id = server?.ID ?? ONLINE_SERVICES_SELECTION_ID;

        if (server)
            signalingLog.info(
                `Connecting to signaling server - ID: ${server.ID} | Name: ${server.Name} | Sync ID: ${syncID}`,
                {
                    serverId: server.ID,
                    serverName: server.Name,
                    syncId: syncID,
                },
            );
        else
            signalingLog.info(
                `Connecting to Online Services signaling server with sync ID: ${syncID}`,
                { syncId: syncID },
            );

        this._signalingServerConnectionStatus.set(
            id,
            SignalingStatus.Disconnected,
        );

        this.broadcastSignalingServerEvent(id, SignalingStatus.Disconnected);

        const signalingServerConn = initPusherInstance(server, syncID);

        this._bindSignalingServerConnectionEvents(signalingServerConn, id);

        this._signalingServers.set(id, signalingServerConn);

        return signalingServerConn;
    }

    private _bindSignalingServerConnectionEvents(
        signalingServerConn: Pusher,
        serverID: string,
    ) {
        type PusherInternalConnectionState =
            | "initialized"
            | "connecting"
            | "connected"
            | "unavailable"
            | "disconnected"
            | "failed";
        signalingServerConn.connection.bind(
            "state_change",
            (state: {
                previous: PusherInternalConnectionState;
                current: PusherInternalConnectionState;
            }) => {
                let newSignalingStatus: SignalingStatus;
                switch (state.current) {
                    case "connecting":
                        newSignalingStatus = SignalingStatus.Connecting;
                        break;
                    case "connected":
                        newSignalingStatus = SignalingStatus.Connected;
                        break;
                    case "unavailable":
                        newSignalingStatus = SignalingStatus.Unavailable;
                        break;
                    case "failed":
                        newSignalingStatus = SignalingStatus.Failed;
                        break;
                    case "initialized":
                    case "disconnected":
                    default:
                        newSignalingStatus = SignalingStatus.Disconnected;
                        break;
                }

                signalingLog.debug(
                    `Connection state changed: ${state.previous} -> ${state.current}`,
                    {
                        previous: state.previous,
                        current: state.current,
                        serverId: serverID,
                    },
                );

                this._signalingServerConnectionStatus.set(
                    serverID,
                    newSignalingStatus,
                );

                this.broadcastSignalingServerEvent(
                    serverID,
                    newSignalingStatus,
                );
            },
        );
    }

    private _setupSignalingSubscriptions(
        signalingServerConn: Pusher,
        device: VaultUtilTypes.LinkedDevice,
        channelName: string,
        webRTCReady?: Promise<void>,
    ) {
        //console.debug(channelName, signalingServerConn.allChannels());
        // Check if we're already subscribed to this channel
        const existing = signalingServerConn
            .allChannels()
            .find((c) => c.name === channelName);
        if (existing) {
            signalingLog.debug(
                `Already subscribed to channel, cleaning up and resubscribing`,
                { channelName },
            );

            // Remove the old channel subscription
            existing.unsubscribe();
            existing.unbind();
        }

        // Subscribe to correct topics and trigger WebRTC connection setup
        const channel = signalingServerConn.subscribe(channelName);
        channel.bind(
            "pusher:subscription_succeeded",
            async (context: { count: number }) => {
                signalingLog.info(`Channel subscription succeeded`, {
                    channelName,
                    memberCount: context.count,
                });
            },
        );

        channel.bind(
            this._signalingEventName,
            async (data: SignalingServerMessage) => {
                signalingLog.debug(`Received signaling event: ${data.type}`, {
                    type: data.type,
                    deviceId: device.ID,
                });

                this._processSignalingData(channel, device, data);
            },
        );

        channel.bind("pusher:member_added", async (data: { id: string }) => {
            signalingLog.info(`Member joined channel`, {
                memberId: data.id,
                channelName,
            });

            await webRTCReady;
            if (!this._webRTConnections.has(device.ID)) {
                signalingLog.warn(
                    "Skipping WebRTC offer because connection setup is unavailable",
                    { memberId: data.id, channelName },
                );
                return;
            }

            // Create a WebRTC offer and send it to the new device to initiate the connection
            const offer = await this._craftWebRTCOffer(device.ID);
            if (!offer) return;

            channel.trigger(this._signalingEventName, {
                type: SignalingServerMessageType.Offer,
                data: offer,
            });

            signalingLog.debug("Sent WebRTC offer to new member", {
                memberId: data.id,
            });
        });
        return channel;
    }

    private async _craftWebRTCOffer(deviceID: string) {
        // Get the WebRTC connection for the device
        const webRTC = this._webRTConnections.get(deviceID);

        // If there is no WebRTC connection, we can't do anything
        if (!webRTC) {
            signalingLog.error(
                `No initialized WebRTC connection found for device while crafting offer`,
                { deviceId: deviceID },
            );

            return;
        }

        const offer = await webRTC.connection.createOffer();
        await webRTC.connection.setLocalDescription(offer);

        signalingLog.debug(`Crafted WebRTC offer for device ${deviceID}`, {
            deviceId: deviceID,
            offer: offer,
        });

        return offer;
    }

    private async _processSignalingData(
        signalingChannel: Channel,
        device: VaultUtilTypes.LinkedDevice,
        data: SignalingServerMessage,
    ) {
        // Get the WebRTC connection for the device
        const webRTC = this._webRTConnections.get(device.ID);

        // If there is no WebRTC connection, we can't do anything
        if (!webRTC) {
            signalingLog.error(
                `No initialized WebRTC connection found for device while processing signaling data`,
                { deviceId: device.ID, deviceName: device.Name },
            );

            // Not sure if this needs to be broadcast, so leave it alone ATM
            //this.broadcastWebRTCConnectionEvent(device.ID, WebRTCStatus.Failed, "Received an ICE candidate with no data. Failed to exchange ICE candidates.");
            //this.broadcastSignalingServerEvent(device.SignalingServerID, SignalingStatus.Connected, `Could not find an initialized WebRTC connection for device "${device.ID}", but received a signaling message. This should never happen.`);
            return;
        }

        // Configure the WebRTC connection
        if (data.type === SignalingServerMessageType.ICECandidate) {
            if (!data.data) {
                signalingLog.error(
                    `Received an ICE candidate with no data. Failed to exchange ICE candidates.`,
                    { deviceId: device.ID, deviceName: device.Name },
                );
                this.broadcastWebRTCConnectionEvent(
                    device.ID,
                    WebRTCStatus.Failed,
                );
                return;
            }

            // The data needs to be an ICE candidate object
            if (isRTCSessionDescriptionInit(data.data)) return;

            await webRTC.connection.addIceCandidate(data.data);
        } else if (
            data.data &&
            (data.type === SignalingServerMessageType.Offer ||
                data.type === SignalingServerMessageType.Answer)
        ) {
            // Make sure that the data isn't an ICE candidate object
            if (!isRTCSessionDescriptionInit(data.data)) return;

            await webRTC.connection.setRemoteDescription(data.data);

            const isOffer = data.type === SignalingServerMessageType.Offer;
            if (isOffer) {
                const answer = await webRTC.connection.createAnswer();
                await webRTC.connection.setLocalDescription(answer);

                signalingChannel.trigger(this._signalingEventName, {
                    type: SignalingServerMessageType.Answer,
                    data: answer,
                });

                signalingLog.debug("Sent WebRTC answer", {
                    deviceId: device.ID,
                });
            }
        } else if (data.type === SignalingServerMessageType.ICECompleted) {
            signalingLog.debug("Received ICE completed event from peer", {
                deviceId: device.ID,
            });
        } else {
            signalingLog.error("Received unknown signaling message type", {
                type: data.type,
                deviceId: device.ID,
            });
        }
    }

    private async _setupWebRTCConnection(
        linkedDevices: VaultUtilTypes.LinkedDevices,
        signalingChannel: Channel,
        device: VaultUtilTypes.LinkedDevice,
    ) {
        const generation = this._lifecycleGeneration;
        const stun = linkedDevices.STUNServers.filter((server) =>
            device.STUNServerIDs.includes(server.ID),
        );
        const turn = linkedDevices.TURNServers.filter((server) =>
            device.TURNServerIDs.includes(server.ID),
        );

        const webRTC = await initWebRTC(
            stun,
            turn,
            LinkedDevices.isUsingOnlineServices(device)
                ? { syncId: device.SyncID }
                : undefined,
        );
        if (generation !== this._lifecycleGeneration) {
            this._iceCandidateDiscoveries.get(webRTC)?.cancel();
            webRTC.close();
            throw new Error("Synchronization connection was cancelled.");
        }

        const discovery = createIceCandidateDiscovery(() => {
            if (
                generation !== this._lifecycleGeneration ||
                this._webRTConnections.get(device.ID)?.connection !== webRTC ||
                webRTC.connectionState === "connected" ||
                webRTC.connectionState === "closed"
            )
                return;
            signalingChannel.trigger(this._signalingEventName, {
                type: SignalingServerMessageType.ICECandidate,
                data: null,
            });
            this._webRTCStatus.set(device.ID, WebRTCStatus.Failed);
            this._vaultItemSynchronization.resetPeer(device.ID);
            signalingLog.error("Failed to generate any ICE candidates", {
                deviceId: device.ID,
                deviceName: device.Name,
            });
            this.broadcastWebRTCConnectionEvent(device.ID, WebRTCStatus.Failed);
        });
        this._iceCandidateDiscoveries.set(webRTC, discovery);

        webRTC.onconnectionstatechange = () => {
            if (
                ["connected", "disconnected", "failed", "closed"].includes(
                    webRTC.connectionState,
                )
            )
                discovery.cancel();
            let newWebRTCStatus: WebRTCStatus;
            if (webRTC.connectionState === "connected") {
                signalingChannel.unsubscribe();
                signalingChannel.unbind();

                newWebRTCStatus =
                    this._webRTConnections.get(device.ID)?.dataChannel
                        ?.readyState === "open"
                        ? WebRTCStatus.Connected
                        : WebRTCStatus.Connecting;
            } else if (webRTC.connectionState === "connecting") {
                newWebRTCStatus = WebRTCStatus.Connecting;
            } else if (webRTC.connectionState === "disconnected") {
                newWebRTCStatus = WebRTCStatus.Disconnected;
            } else if (webRTC.connectionState === "failed") {
                newWebRTCStatus = WebRTCStatus.Failed;
            } else {
                webrtcLog.warn(`Received unknown connection state`, {
                    state: webRTC.connectionState,
                    deviceId: device.ID,
                    deviceName: device.Name,
                });
                newWebRTCStatus = WebRTCStatus.Failed;
            }

            this._webRTCStatus.set(device.ID, newWebRTCStatus);
            if (
                newWebRTCStatus === WebRTCStatus.Disconnected ||
                newWebRTCStatus === WebRTCStatus.Failed
            ) {
                this._vaultItemSynchronization.resetPeer(device.ID);
            }
            webrtcLog.info(
                `Connection state changed ${WebRTCStatus[newWebRTCStatus]}`,
                {
                    deviceId: device.ID,
                    deviceName: device.Name,
                    state: webRTC.connectionState,
                },
            );
            this.broadcastWebRTCConnectionEvent(device.ID, newWebRTCStatus);
        };

        let iceCandidatesWeGenerated = 0;
        webRTC.onicecandidate = async (event) => {
            if (event && event.candidate) {
                discovery.candidateReceived();
                signalingLog.debug(`Sending ICE candidate`, {
                    deviceId: device.ID,
                    deviceName: device.Name,
                    candidateType: event.candidate.type,
                });

                signalingChannel.trigger(this._signalingEventName, {
                    type: SignalingServerMessageType.ICECandidate,
                    data: event.candidate,
                });

                iceCandidatesWeGenerated++;
            }

            // When the event.candidate object is null - we're done
            // NOTE: Might be helpful to send that to the other device so that we can show a notification
            if (event?.candidate == null) {
                signalingLog.debug(
                    `ICE gathering complete, sending ICE completed event`,
                    {
                        deviceId: device.ID,
                        deviceName: device.Name,
                        candidatesGenerated: iceCandidatesWeGenerated,
                    },
                );

                signalingChannel.trigger(this._signalingEventName, {
                    type: SignalingServerMessageType.ICECompleted,
                });
            }

            // Empty completion starts a bounded deadline for late native candidates.
            if (event?.candidate == null) discovery.gatheringCompleted();
        };

        const dataChannelOnOpen =
            (dataChannel: RTCDataChannel) => (_event: Event) => {
                discovery.cancel();
                webrtcLog.info(`Data channel opened`, {
                    deviceId: device.ID,
                    deviceName: device.Name,
                    channelLabel: dataChannel.label,
                });

                // Save the data channel in the WebRTC connections map
                const currentConnection = this._webRTConnections.get(device.ID);
                if (
                    currentConnection?.connection !== webRTC ||
                    currentConnection.dataChannel === dataChannel
                )
                    return;
                currentConnection.dataChannel = dataChannel;
                this._webRTCStatus.set(device.ID, WebRTCStatus.Connected);
                this.broadcastWebRTCConnectionEvent(
                    device.ID,
                    WebRTCStatus.Connected,
                );

                const requested = this._syncOnOpen.delete(device.ID);
                if (requested) this.transmitSyncHello(device.ID);
                else void this.startAutomaticSync(device.ID);
            };

        const dataChannelOnClose = () => (_event: Event) => {
            discovery.cancel();
            webrtcLog.info(`Data channel closed`, {
                deviceId: device.ID,
                deviceName: device.Name,
            });

            // Broadcast the disconnection - we treat this as a general disconnect event
            // NOTE: Even though we could probably recover from this state by  opening a new data channel?
            // Should investigate possible connection recovery procedures
            this._webRTCStatus.set(device.ID, WebRTCStatus.Disconnected);
            this._vaultItemSynchronization.resetPeer(device.ID);
            webrtcLog.info(`Data channel closed`, {
                deviceId: device.ID,
                deviceName: device.Name,
            });
            this.broadcastWebRTCConnectionEvent(
                device.ID,
                WebRTCStatus.Disconnected,
            );
        };

        const dataChannelOnError = () => (_event: Event) => {
            discovery.cancel();
            webrtcLog.error(`Data channel error`, {
                deviceId: device.ID,
                deviceName: device.Name,
            });

            // Broadcast the failure - we treat this as a general WebRTC failure
            // NOTE: Even though we could probably recover from this state by opening a new data channel?
            // Should investigate possible connection recovery procedures
            this._webRTCStatus.set(device.ID, WebRTCStatus.Failed);
            this._vaultItemSynchronization.resetPeer(device.ID);
            webrtcLog.error(`Data channel error`, {
                deviceId: device.ID,
                deviceName: device.Name,
            });
            this.broadcastWebRTCConnectionEvent(device.ID, WebRTCStatus.Failed);
        };

        const dataChannelOnMessage =
            (dataChannel: RTCDataChannel) => (event: MessageEvent) => {
                webrtcLog.debug(`Received data channel message`, {
                    deviceId: device.ID,
                    deviceName: device.Name,
                    dataSize: event.data?.length ?? 0,
                });

                void this._vaultItemSynchronization
                    .onDataChannelMessage(device.ID, dataChannel, event)
                    .catch((error) => {
                        syncLog.warn(
                            "Could not process synchronization message",
                            { deviceId: device.ID, error },
                        );
                        this.broadcastWebRTCSyncErrorEvent(device.ID);
                    });
            };

        // NOTE: This event is not triggered for local data channels
        // Meaning, this is used when the remote device creates a data channel, and we connect to it
        webRTC.ondatachannel = (event) => {
            const dataChannel = event.channel;
            if (dataChannel.readyState === "open") discovery.cancel();
            dataChannel.binaryType = "arraybuffer";
            webrtcLog.info(`Remote data channel received`, {
                deviceId: device.ID,
                deviceName: device.Name,
                channelLabel: dataChannel.label,
            });

            dataChannel.onopen = dataChannelOnOpen(dataChannel);
            dataChannel.onclose = dataChannelOnClose();
            dataChannel.onerror = dataChannelOnError();
            dataChannel.onmessage = dataChannelOnMessage(dataChannel);
            if (dataChannel.readyState === "open")
                dataChannelOnOpen(dataChannel)(event);
        };

        // Create a data channel - will be used if we're the first to create it
        const dataChannel = webRTC.createDataChannel("data-channel");
        dataChannel.binaryType = "arraybuffer";

        dataChannel.onmessage = dataChannelOnMessage(dataChannel);
        // Local channel status handlers remain disabled below; its lifecycle
        // still ends any pending candidate-discovery deadline.
        dataChannel.onopen = () => discovery.cancel();
        dataChannel.onclose = () => discovery.cancel();
        dataChannel.onerror = () => discovery.cancel();

        // FIXME: These binds caused duplicated events to be triggered
        // FIXME: ??Does the onDataChannel actually trigger for both vaults??
        // dataChannel.onopen = dataChannelOnOpen(dataChannel);
        // dataChannel.onclose = dataChannelOnClose(dataChannel);
        // dataChannel.onerror = dataChannelOnError(dataChannel);

        return webRTC;
    }

    /**
     * Connects to the given device.
     * Initiates the signaling server connection if necessary (if the connection hasn't been established yet).
     * Also sets up the WebRTC connection object that will be used when the signaling server connection is established.
     * @param deviceID - The ID of the device to connect to
     * @returns A boolean indicating whether the connection was successful or not
     */
    public connectDevice(deviceID: string): Promise<boolean> {
        const existing = this._connectAttempts.get(deviceID);
        if (existing) return existing;
        const attempt = this._connectDevice(deviceID).finally(() => {
            if (this._connectAttempts.get(deviceID) === attempt)
                this._connectAttempts.delete(deviceID);
        });
        this._connectAttempts.set(deviceID, attempt);
        return attempt;
    }

    /** Manual sync also works with an existing connection or one still opening. */
    public async synchronizeDevice(deviceID: string): Promise<boolean> {
        this._syncOnOpen.add(deviceID);
        try {
            await this.connectDevice(deviceID);
            const peer = this._webRTConnections.get(deviceID);
            if (!peer) {
                this._syncOnOpen.delete(deviceID);
                return false;
            }
            if (
                peer.dataChannel?.readyState === "open" &&
                this._syncOnOpen.delete(deviceID)
            ) {
                this.transmitSyncHello(deviceID);
            }
            return true;
        } catch (error) {
            this._syncOnOpen.delete(deviceID);
            throw error;
        }
    }

    private async _connectDevice(deviceID: string) {
        const generation = this._lifecycleGeneration;
        const linkedDevicesConfig =
            await this._vaultOperations.getSynchronizationConfig();
        if (generation !== this._lifecycleGeneration) return false;
        const device = linkedDevicesConfig.Devices.find(
            (i) => i.ID === deviceID,
        );

        if (!device) {
            syncLog.error("Device not found", { deviceId: deviceID });
            return false;
        }

        // Devices linked before sync IDs existed decode with SyncID "", and the server rejects "presence-sync-".
        if (!device.SyncID) {
            if (!this._missingSyncIdLogged.has(device.ID)) {
                this._missingSyncIdLogged.add(device.ID);
                syncLog.warn(
                    "Skipping linked device without a sync ID; relink it to sync",
                    { deviceId: device.ID, deviceName: device.Name },
                );
            }
            return false;
        }

        syncLog.info("Initiating device connection", {
            deviceId: deviceID,
            deviceName: device.Name,
        });

        // Check if we have a signaling server for the current device
        let signalingServerConn = this._signalingServers.get(
            device.SignalingServerID,
        );

        // When the signaling server connection doesn't exist or is faulty - try to create a new one
        if (
            !signalingServerConn ||
            (signalingServerConn.connection.state !== "connecting" &&
                signalingServerConn.connection.state !== "connected")
        ) {
            const signalingServerConfig =
                linkedDevicesConfig.SignalingServers.find(
                    (i) => i.ID === device.SignalingServerID,
                );

            if (
                !signalingServerConfig &&
                device.SignalingServerID !== ONLINE_SERVICES_SELECTION_ID
            ) {
                signalingLog.error(
                    "Device configured to use unknown signaling server",
                    {
                        deviceId: device.ID,
                        signalingServerId: device.SignalingServerID,
                    },
                );
                return false;
            }

            signalingServerConn = this._connectSignalingServer(
                device.SyncID,
                signalingServerConfig ?? null, // If this comes out to null - it's an Online Services server
            );
        }

        if (!signalingServerConn) {
            signalingLog.error("Signaling connection instantiation failed", {
                deviceId: device.ID,
            });
            return false;
        }

        const existingWebRTC = this._webRTConnections.get(device.ID);

        if (
            existingWebRTC &&
            (existingWebRTC.connection.connectionState === "connected" ||
                existingWebRTC.connection.connectionState === "connecting")
        ) {
            webrtcLog.debug(`Existing connection found, skipping`, {
                deviceId: device.ID,
                state: existingWebRTC.connection.connectionState,
            });
            return false;
        }

        // Clean up the existing connection handlers
        if (existingWebRTC) {
            this._teardownWebRTCConnection(device.ID, existingWebRTC);
        }

        const channelName = constructSyncChannelName(device.SyncID);
        const webRTCReady = createReadySignal();

        const channel = this._setupSignalingSubscriptions(
            signalingServerConn,
            device,
            channelName,
            webRTCReady.promise,
        );

        let webRTC: RTCPeerConnection;
        try {
            webRTC = await this._setupWebRTCConnection(
                linkedDevicesConfig,
                channel,
                device,
            );
        } catch (error) {
            webRTCReady.resolve();
            channel.unsubscribe();
            channel.unbind();
            if (generation !== this._lifecycleGeneration) return false;
            webrtcLog.error("Failed to initialize WebRTC connection", {
                deviceId: device.ID,
                error,
            });
            this._webRTCStatus.set(device.ID, WebRTCStatus.Failed);
            this.broadcastWebRTCConnectionEvent(device.ID, WebRTCStatus.Failed);
            return false;
        }

        if (generation !== this._lifecycleGeneration) {
            this._iceCandidateDiscoveries.get(webRTC)?.cancel();
            webRTC.close();
            channel.unsubscribe();
            channel.unbind();
            webRTCReady.resolve();
            return false;
        }
        this._webRTConnections.set(device.ID, {
            connection: webRTC,
            dataChannel: null,
        });
        webRTCReady.resolve();

        return true;
    }

    public async disconnectDevice(device: VaultUtilTypes.LinkedDevice) {
        syncLog.info(`Disconnecting device`, {
            deviceId: device.ID,
            deviceName: device.Name,
        });

        const signalingServer = this._signalingServers.get(
            device.SignalingServerID,
        );

        // Check if the signaling server is used for anything, if not - tear the connection down
        if (signalingServer) {
            const linkedDevicesConfig =
                await this._vaultOperations.getSynchronizationConfig();

            // Get all devices specifying the same Signaling server
            const linkedDevicesUsingSS = linkedDevicesConfig.Devices.filter(
                (i) => i.SignalingServerID === device.SignalingServerID,
            ).map((i) => i.ID);

            const webRTCInstances = Array.from(
                this._webRTConnections.entries(),
            );
            const youngConnectionExists = webRTCInstances
                .filter((i) => linkedDevicesUsingSS.includes(i[0]))
                .some((i) => i[1].connection.connectionState === "new");

            // If any connection is in the "new" state, it means that it still needs to be established
            // Therefore, we should not kill it's signaling server
            if (!youngConnectionExists) {
                this._teardownSignalingConnection(
                    device.SignalingServerID,
                    signalingServer,
                );
            }
        }

        // Try to get a WebRTC connection
        const webRTC = this._webRTConnections.get(device.ID);

        if (!webRTC) {
            webrtcLog.debug(`No WebRTC handle found for disconnection`, {
                deviceId: device.ID,
            });
            return false;
        }

        // Clean up the webRTC connection
        this._teardownWebRTCConnection(device.ID, webRTC);
        return true;
    }

    public registerSyncSignalingHandler(
        serverID: string,
        handler: SCCSignalingEventHandler,
    ) {
        // If the signaling server event handlers map doesn't exist, create it
        if (!this._syncSignalingConnectionEventHandlers.has(serverID)) {
            this._syncSignalingConnectionEventHandlers.set(serverID, new Map());
        }

        const handlerList =
            this._syncSignalingConnectionEventHandlers.get(serverID);

        // If the handler list doesn't exist, return null (this should never happen since we created it above just in case)
        if (!handlerList) return null;

        // Generate a unique ID for the event handler
        const uniqueID = ulid();

        // Remove the event handler if it already exists
        if (handlerList.has(uniqueID)) {
            // NOTE: Just remove the reference to the event handler
            // leave it to the GC to clean it up
            handlerList.delete(uniqueID);
        }

        // Create the event handlers map for the device ID
        handlerList.set(uniqueID, handler);
        this._syncSignalingConnectionEventHandlers.set(serverID, handlerList);

        return uniqueID;
    }

    public removeSyncSignalingHandler(serverID: string, handlerID: string) {
        // Remove the event handler if it exists
        if (!this._syncSignalingConnectionEventHandlers.has(serverID)) return;

        const handlerList =
            this._syncSignalingConnectionEventHandlers.get(serverID);

        // If the handler list doesn't exist, return
        if (!handlerList) return;

        // NOTE: Just remove the reference to the event handler
        // leave it to the GC to clean it up
        handlerList.delete(handlerID);

        this._syncSignalingConnectionEventHandlers.set(serverID, handlerList);
    }

    public registerSyncWebRTCHandler(
        deviceID: string,
        handler: SCCWebRTCEventHandler,
    ) {
        // Remove the event handler if it already exists
        if (this._syncWebRTCEventHandlers.has(deviceID)) {
            // NOTE: Just remove the reference to the event handler
            // leave it to the GC to clean it up
            this._syncWebRTCEventHandlers.delete(deviceID);
        }

        // Create the event handlers map for the device ID
        this._syncWebRTCEventHandlers.set(deviceID, handler);
    }

    public removeSyncWebRTCHandler(deviceID: string) {
        // Remove the event handler if it exists
        if (!this._syncWebRTCEventHandlers.has(deviceID)) {
            return;
        }

        // NOTE: Just remove the reference to the event handler
        // leave it to the GC to clean it up
        this._syncWebRTCEventHandlers.delete(deviceID);
    }

    private broadcastSignalingServerEvent(
        serverID: string,
        connectionState: SignalingStatus,
    ) {
        // Get the signaling server event handlers for the server ID
        const deviceEventHandlers =
            this._syncSignalingConnectionEventHandlers.get(serverID);

        if (!deviceEventHandlers) return;

        signalingLog.debug(
            `Broadcasting signaling status: ${SignalingStatus[connectionState]}`,
            { serverId: serverID, status: SignalingStatus[connectionState] },
        );

        deviceEventHandlers.forEach((handler) => {
            handler({
                type: SyncConnectionControllerEventType.ConnectionStatus,
                data: {
                    connectionState: connectionState,
                },
            });
        });
    }

    private broadcastWebRTCConnectionEvent(
        deviceID: string,
        connectionState: WebRTCStatus,
    ) {
        if (!this._webRTCStatus.has(deviceID)) return;

        // Get the WebRTC status event handlers for the device ID
        const deviceEventHandler = this._syncWebRTCEventHandlers.get(deviceID);

        // In case there is no event handler for the device, we can just return
        if (!deviceEventHandler) return;

        webrtcLog.debug(
            `Broadcasting WebRTC status: ${WebRTCStatus[connectionState]}`,
            { deviceId: deviceID, status: WebRTCStatus[connectionState] },
        );

        // deviceEventHandler({
        //     type: SyncConnectionControllerEventType.ConnectionStatus,
        //     data: {
        //         connectionState: connectionState,
        //     },
        // });
        deviceEventHandler({
            type: SyncConnectionControllerEventType.ConnectionStatus,
            connectionState,
        });
    }

    public broadcastWebRTCSyncErrorEvent(deviceID: string) {
        if (!this._webRTCStatus.has(deviceID)) return;

        // Get the WebRTC status event handlers for the device ID
        const deviceEventHandler = this._syncWebRTCEventHandlers.get(deviceID);

        // In case there is no event handler for the device, we can just return
        if (!deviceEventHandler) return;

        deviceEventHandler({
            type: SyncConnectionControllerEventType.SynchronizationMessage,
            event: WebRTCMessageEventType.Error,
        });
    }

    public broadcastWebRTCSynchronizedEvent(deviceID: string) {
        if (!this._webRTCStatus.has(deviceID)) return;

        // Get the WebRTC status event handlers for the device ID
        const deviceEventHandler = this._syncWebRTCEventHandlers.get(deviceID);

        // In case there is no event handler for the device, we can just return
        if (!deviceEventHandler) return;

        syncLog.info(`Synchronization completed`, { deviceId: deviceID });

        deviceEventHandler({
            type: SyncConnectionControllerEventType.SynchronizationMessage,
            event: WebRTCMessageEventType.Synchronized,
        });
    }

    public transmitSyncHello(deviceID: string) {
        void this.exchange(deviceID);
    }

    private exchange(
        deviceID: string,
        automatic = false,
        syncAllID?: string,
    ): Promise<SyncOutcome> {
        const channel = this._webRTConnections.get(deviceID)?.dataChannel;
        if (channel?.readyState !== "open") return Promise.resolve("failed");
        return new Promise<SyncOutcome>((resolve) => {
            void this._vaultItemSynchronization
                .transmitSyncHello(
                    deviceID,
                    channel,
                    { automatic, syncAllID },
                    resolve,
                )
                .catch((error) => {
                    syncLog.warn("Could not start synchronization", {
                        deviceId: deviceID,
                        error,
                    });
                    this.broadcastWebRTCSyncErrorEvent(deviceID);
                    resolve("failed");
                });
        });
    }

    public async autoSyncEnabled(deviceID: string) {
        const config = await this._vaultOperations.getSynchronizationConfig();
        return (
            this.automaticSync &&
            config.Devices.some(
                (device) => device.ID === deviceID && device.AutoSync,
            )
        );
    }

    public recordsChanged() {
        clearTimeout(this.changeTimer);
        if (!this._webRTConnections.size) return;
        this.changeTimer = setTimeout(() => {
            for (const id of this._webRTConnections.keys()) {
                void this.startAutomaticSync(id);
            }
        }, 400);
    }

    private async startAutomaticSync(id: string) {
        const generation = this._lifecycleGeneration;
        try {
            const previous = this.automatic.get(id);
            if (previous) await previous;
            if (generation !== this._lifecycleGeneration) return;
            if (!(await this.autoSyncEnabled(id))) return;
            if (
                generation !== this._lifecycleGeneration ||
                this.automatic.has(id)
            )
                return;
            if (this.manual.has(id)) {
                this.deferredSync.add(id);
                return;
            }
            const pending = this.exchange(id, true);
            this.automatic.set(id, pending);
            await pending;
            if (this.automatic.get(id) === pending) this.automatic.delete(id);
        } catch (error) {
            syncLog.warn("Automatic sync failed", { deviceId: id, error });
        }
    }

    public async forwardSyncAll(syncAllID: string, source: string) {
        if (syncAllID.length !== 26 || !this.automaticSync) return true;
        // Only the first sender can revisit this branch without creating a cycle.
        const parent = this.syncAllParents.get(syncAllID);
        if (parent !== undefined && parent !== source) return true;
        this.rememberSyncAll(syncAllID, source);
        const generation = this._lifecycleGeneration;
        const config = await this._vaultOperations.getSynchronizationConfig();
        if (generation !== this._lifecycleGeneration) return false;
        const ids = config.Devices.filter(
            (device) =>
                device.ID !== source &&
                device.AutoSync &&
                this._webRTConnections.get(device.ID)?.dataChannel
                    ?.readyState === "open",
        ).map((device) => device.ID);
        const results = await this.syncConnected(ids, { forward: syncAllID });
        return ids.every((id) => results.get(id));
    }

    private rememberSyncAll(id: string, parent: string | null) {
        this.syncAllParents.set(id, parent);
        if (this.syncAllParents.size > 128)
            this.syncAllParents.delete(
                this.syncAllParents.keys().next().value!,
            );
    }

    public async syncConnected(
        deviceIDs: string[],
        options: {
            all?: boolean;
            forward?: string;
            stopped?: () => boolean;
            progress?: (id: string, status: SyncQueueResult) => void;
        } = {},
    ) {
        const generation = this._lifecycleGeneration;
        const ids = [...new Set(deviceIDs)];
        let syncAllID = options.forward;
        if (options.all) {
            syncAllID = ulid();
            this.rememberSyncAll(syncAllID, null);
        }
        const results = new Map<string, boolean>();
        const completed = new Map<string, number>();
        const stopped = () =>
            generation !== this._lifecycleGeneration || options.stopped?.();
        const visit = async (id: string) => {
            if (
                options.forward &&
                (!(await this.autoSyncEnabled(id)) || stopped())
            ) {
                results.set(id, false);
                return;
            }
            options.progress?.(id, "Syncing");
            const advertised = this._vaultItemSynchronization.receivedBatches;
            const outcome = await this.exchange(
                id,
                !!options.forward,
                syncAllID,
            );
            const success = outcome === "synced";
            results.set(id, success);
            if (outcome !== "failed") completed.set(id, advertised);
            options.progress?.(id, success ? "Synced" : "Failed");
        };
        for (const id of ids)
            this.manual.set(id, (this.manual.get(id) ?? 0) + 1);
        try {
            for (const id of ids) {
                if (stopped()) break;
                await visit(id);
            }
            // A peer may miss records that arrive during or after its exchange.
            if (ids.length > 1 && !stopped()) {
                const latest = this._vaultItemSynchronization.receivedBatches;
                const revisit = ids.filter(
                    (id) => completed.has(id) && completed.get(id) !== latest,
                );
                for (const id of revisit) options.progress?.(id, "Queued");
                for (const id of revisit) {
                    if (stopped()) break;
                    await visit(id);
                }
            }
        } finally {
            if (generation !== this._lifecycleGeneration) {
                results.clear();
            } else {
                for (const id of ids) {
                    const remaining = (this.manual.get(id) ?? 1) - 1;
                    if (remaining > 0) {
                        this.manual.set(id, remaining);
                        continue;
                    }
                    this.manual.delete(id);
                    if (this.deferredSync.delete(id))
                        void this.startAutomaticSync(id);
                }
            }
        }
        return results;
    }
}

type SyncSessionState = {
    sessionID: string;
    key: CryptoKey;
    sendSequence: number;
    receiveSequence: number;
    ready: boolean;
    initiatorBundle: VaultUtilTypes.SyncKeyBundle;
    responderBundle: VaultUtilTypes.SyncKeyBundle;
    localBundle: VaultUtilTypes.SyncKeyBundle;
    remoteBundle: VaultUtilTypes.SyncKeyBundle;
    kemCiphertext: Uint8Array;
    transcriptHash: Uint8Array;
    readyPromise?: Promise<void>;
    resolveReady?: () => void;
    rejectReady?: (error: Error) => void;
};

/**
 * Handles vault item synchronization operations using callbacks instead of global state
 */
class VaultItemSynchronization {
    public receivedBatches = 0;
    private readonly vaultOps: VaultOperations;
    private readonly context: SyncConnectionController;
    private readonly rounds = new Map<string, Map<string, SyncRound>>();
    private readonly syncSessions = new Map<string, SyncSessionState>();
    private readonly outboundSessions = new Map<
        string,
        Promise<SyncSessionState | null>
    >();
    private readonly peerGenerations = new Map<string, number>();
    private readonly incomingMessages = new Map<string, Promise<unknown>>();
    private readonly outgoingMessages = new Map<string, Promise<unknown>>();

    private queueMessage<T>(
        queue: Map<string, Promise<unknown>>,
        deviceID: string,
        action: () => Promise<T>,
    ): Promise<T> {
        const pending = (queue.get(deviceID) ?? Promise.resolve())
            .catch(() => undefined)
            .then(action);
        queue.set(deviceID, pending);
        void pending
            .finally(() => {
                if (queue.get(deviceID) === pending) queue.delete(deviceID);
            })
            .catch(() => undefined);
        return pending;
    }

    constructor(
        vaultOperations: VaultOperations,
        context: SyncConnectionController,
    ) {
        this.vaultOps = vaultOperations;
        this.context = context;
    }

    public resetPeer(linkedDeviceId: string): void {
        for (const id of this.rounds.get(linkedDeviceId)?.keys() ?? []) {
            this.endRound(linkedDeviceId, id, "failed");
        }
        this.peerGenerations.set(
            linkedDeviceId,
            (this.peerGenerations.get(linkedDeviceId) ?? 0) + 1,
        );
        this.syncSessions
            .get(linkedDeviceId)
            ?.rejectReady?.(new Error("SYNC_CONNECTION_CLOSED"));
        this.syncSessions.delete(linkedDeviceId);
        this.outboundSessions.delete(linkedDeviceId);
        this.incomingMessages.delete(linkedDeviceId);
        this.outgoingMessages.delete(linkedDeviceId);
    }

    private beginRound(
        deviceID: string,
        id: string,
        stage: "echo" | "comparing",
        confirmedProtocol: boolean,
        finish?: (outcome: SyncOutcome) => void,
        syncAllID?: string,
    ) {
        const rounds =
            this.rounds.get(deviceID) ?? new Map<string, SyncRound>();
        if (rounds.has(id) || rounds.size >= MAX_SYNC_ROUNDS_PER_DEVICE) {
            finish?.("failed");
            return;
        }
        this.rounds.set(deviceID, rounds);
        const timeout = setTimeout(() => {
            this.endRound(deviceID, id, "failed");
            this.context.broadcastWebRTCSyncErrorEvent(deviceID);
        }, SYNC_TIMEOUT_MS);
        const round: SyncRound = {
            stage,
            responder: stage === "comparing",
            confirmedProtocol,
            finish,
            timeout,
            forwardUntil: Date.now() + SYNC_TIMEOUT_MS - 15_000,
            syncAllID,
        };
        rounds.set(id, round);
        return round;
    }

    private endRound(deviceID: string, id: string, outcome: SyncOutcome) {
        const rounds = this.rounds.get(deviceID);
        const round = rounds?.get(id);
        if (!rounds || !round) return;
        clearTimeout(round.timeout);
        rounds.delete(id);
        if (!rounds.size) this.rounds.delete(deviceID);
        round.finish?.(outcome);
    }

    private async sendReceipt(
        deviceID: string,
        channel: RTCDataChannel,
        id: string,
        command: Command.SyncSaved | Command.SyncFailed,
    ) {
        const data = await SynchronizationEnvelope.encodeEnvelope(
            id,
            command,
            new Uint8Array(),
        );
        return this.sendEncryptedPlaintextMessage(
            deviceID,
            channel,
            id,
            command,
            data,
        );
    }

    private async complete(deviceID: string, id: string) {
        const round = this.rounds.get(deviceID)?.get(id);
        if (!round) return;
        if (round.incomplete) {
            this.endRound(deviceID, id, "incomplete");
            return;
        }
        await this.vaultOps.recordSynchronization?.(deviceID);
        if (this.rounds.get(deviceID)?.get(id) !== round) return;
        this.endRound(deviceID, id, "synced");
        this.context.broadcastWebRTCSynchronizedEvent(deviceID);
    }

    private async saved(deviceID: string, channel: RTCDataChannel, id: string) {
        const round = this.rounds.get(deviceID)?.get(id);
        if (!round) return;
        if (round.responder) {
            if (round.syncAllID) {
                // Waiting here would block overlapping requests on this channel.
                void this.replyToSyncAll(deviceID, channel, id, round);
                return;
            }
            await this.sendEcho(deviceID, channel, id, round);
        } else if (
            round.confirmedProtocol &&
            (await this.sendReceipt(deviceID, channel, id, Command.SyncSaved))
        ) {
            await this.complete(deviceID, id);
        } else {
            this.endRound(deviceID, id, "failed");
        }
    }

    private async replyToSyncAll(
        deviceID: string,
        channel: RTCDataChannel,
        id: string,
        round: SyncRound,
    ) {
        // Reserve time to return the records we have if another device goes silent.
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            const forwarded = await Promise.race([
                this.context.forwardSyncAll(round.syncAllID!, deviceID),
                new Promise<false>((resolve) => {
                    timer = setTimeout(
                        () => resolve(false),
                        Math.max(0, round.forwardUntil - Date.now()),
                    );
                }),
            ]);
            round.incomplete = !forwarded;
            await this.sendEcho(deviceID, channel, id, round);
            return;
        } catch (error) {
            syncLog.warn("Could not finish Sync all", { deviceID, error });
        } finally {
            clearTimeout(timer);
        }
        if (this.rounds.get(deviceID)?.get(id) !== round) return;
        this.endRound(deviceID, id, "failed");
        await this.sendReceipt(deviceID, channel, id, Command.SyncFailed).catch(
            () => false,
        );
    }

    // History can change mid-transfer without scheduling another sync.
    private async advertiseAgents(round: SyncRound) {
        const vectors = await this.vaultOps.getConnectedAgentVersionVectors();
        if (!vectors.length) return vectors;
        const { ConnectedAgents } = await this.vaultOps.getItems(
            vectors.map(({ ID }) => ({
                Type: SyncItemType.ConnectedAgentItem,
                ID,
            })),
        );
        const advertised = new Map(
            ConnectedAgents.map((agent) => [agent.ID, agent]),
        );
        if (vectors.some(({ ID }) => !advertised.has(ID)))
            throw new Error("Missing requested sync records");
        round.advertisedAgents = advertised;
        return getSyncVersionVectors(ConnectedAgents);
    }

    private async sendEcho(
        deviceID: string,
        channel: RTCDataChannel,
        id: string,
        round: SyncRound,
    ) {
        const echo = await SynchronizationEnvelope.createSyncHelloEchoMessage(
            await this.vaultOps.getCredentialVersionVectors(),
            await this.vaultOps.getDirectoryVersionVectors(),
            await this.vaultOps.getShareLinkVersionVectors(),
            await this.advertiseAgents(round),
            await this.vaultOps.getBackupDestinationVersionVectors(),
            id,
            round.incomplete,
        );
        if (this.rounds.get(deviceID)?.get(id) !== round) return;
        round.stage = "receipt";
        const sent = await this.sendEncryptedPlaintextMessage(
            deviceID,
            channel,
            id,
            Command.SyncHelloEcho,
            echo.data,
        );
        if (!sent || !round.confirmedProtocol)
            this.endRound(deviceID, id, "failed");
    }

    private async getLocalKeyMaterial(): Promise<{
        signingPublicKey: string;
        signingPrivateKey: string;
        kemPublicKey: string;
        kemPrivateKey: string;
    } | null> {
        const [
            signingPublicKey,
            signingPrivateKey,
            kemPublicKey,
            kemPrivateKey,
        ] = await Promise.all([
            this.vaultOps.getSyncSigningPublicKey(),
            this.vaultOps.getSyncSigningPrivateKey(),
            this.vaultOps.getSyncKemPublicKey(),
            this.vaultOps.getSyncKemPrivateKey(),
        ]);

        if (
            !signingPublicKey ||
            !signingPrivateKey ||
            !kemPublicKey ||
            !kemPrivateKey
        ) {
            return null;
        }

        return {
            signingPublicKey,
            signingPrivateKey,
            kemPublicKey,
            kemPrivateKey,
        };
    }

    private async getRemoteKeyBundle(
        linkedDeviceId: string,
    ): Promise<VaultUtilTypes.SyncKeyBundle | null> {
        const [signingPublicKey, kemPublicKey] = await Promise.all([
            this.vaultOps.getRemoteSyncPublicKey(linkedDeviceId),
            this.vaultOps.getRemoteSyncKemPublicKey(linkedDeviceId),
        ]);
        if (!signingPublicKey || !kemPublicKey) {
            return null;
        }
        return buildSyncKeyBundle(signingPublicKey, kemPublicKey);
    }

    private ensureOutboundSession(
        remoteDeviceID: string,
        dataChannel: RTCDataChannel,
    ): Promise<SyncSessionState | null> {
        const pending = this.outboundSessions.get(remoteDeviceID);
        if (pending) return pending;
        const attempt = this.startOutboundSession(
            remoteDeviceID,
            dataChannel,
        ).finally(() => {
            if (this.outboundSessions.get(remoteDeviceID) === attempt)
                this.outboundSessions.delete(remoteDeviceID);
        });
        this.outboundSessions.set(remoteDeviceID, attempt);
        return attempt;
    }

    private async startOutboundSession(
        remoteDeviceID: string,
        dataChannel: RTCDataChannel,
    ): Promise<SyncSessionState | null> {
        const generation = this.peerGenerations.get(remoteDeviceID);
        const current = this.syncSessions.get(remoteDeviceID);
        if (current?.ready) {
            return current;
        }
        if (current?.readyPromise) {
            await current.readyPromise;
            return this.syncSessions.get(remoteDeviceID) ?? null;
        }

        const localKeys = await this.getLocalKeyMaterial();
        const remoteBundle = await this.getRemoteKeyBundle(remoteDeviceID);
        if (!localKeys || !remoteBundle) {
            syncLog.info(
                "Cannot start encrypted sync session - sync keys are unavailable",
                {
                    deviceId: remoteDeviceID,
                    localKeysAvailable: !!localKeys,
                    remoteBundleAvailable: !!remoteBundle,
                },
            );
            return null;
        }

        const initiatorBundle = buildSyncKeyBundle(
            localKeys.signingPublicKey,
            localKeys.kemPublicKey,
        );
        const sessionID = createSessionId();
        const { kemCiphertext, sharedSecret } = encapsulateSyncKem(
            remoteBundle.SyncKemPublicKey,
        );
        const initTranscript = syncSessionInitTranscript(
            sessionID,
            initiatorBundle,
            remoteBundle,
            kemCiphertext,
        );
        const initTranscriptHash = await hashTranscript(initTranscript);
        const handshakeSignature = await signSyncBytes(
            localKeys.signingPrivateKey,
            initTranscript,
        );
        const key = await deriveAeadKey(sharedSecret, initTranscript);
        if (generation !== this.peerGenerations.get(remoteDeviceID))
            return null;
        // A simultaneous inbound handshake may have won while crypto was running.
        const adopted = this.syncSessions.get(remoteDeviceID);
        if (adopted?.ready) return adopted;

        let resolveReady: (() => void) | undefined;
        let rejectReady: ((error: Error) => void) | undefined;
        const readyPromise = new Promise<void>((resolve, reject) => {
            resolveReady = resolve;
            rejectReady = reject;
        });
        // A channel can close synchronously during send, before the waiter attaches.
        void readyPromise.catch(() => undefined);
        const session: SyncSessionState = {
            sessionID,
            key,
            sendSequence: 0,
            receiveSequence: 0,
            ready: false,
            initiatorBundle,
            responderBundle: remoteBundle,
            localBundle: initiatorBundle,
            remoteBundle,
            kemCiphertext,
            transcriptHash: initTranscriptHash,
            readyPromise,
            resolveReady,
            rejectReady,
        };
        this.syncSessions.set(remoteDeviceID, session);

        const envelope = VaultUtilTypes.SynchronizationEnvelope.encode({
            ID: sessionID,
            Command: VaultUtilTypes.SyncWireMessageCommand.SyncSessionInit,
            ProtocolVersion: SYNC_PROTOCOL_VERSION,
            SessionID: sessionID,
            Sequence: 0,
            Nonce: new Uint8Array(),
            Ciphertext: new Uint8Array(),
            KemCiphertext: kemCiphertext,
            HandshakeSignature: handshakeSignature,
        }).finish();
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            dataChannel.send(this.toArrayBuffer(envelope));
            await Promise.race([
                readyPromise,
                new Promise<never>((_, reject) => {
                    timer = setTimeout(
                        () => reject(new Error("SYNC_SESSION_ACCEPT_TIMEOUT")),
                        SYNC_SESSION_ACCEPT_TIMEOUT_MS,
                    );
                }),
            ]);
        } catch (error) {
            if (this.syncSessions.get(remoteDeviceID) === session) {
                this.syncSessions.delete(remoteDeviceID);
            }
            throw error;
        } finally {
            clearTimeout(timer);
        }
        return this.syncSessions.get(remoteDeviceID) ?? null;
    }

    private sendEncryptedPlaintextMessage(
        remoteDeviceID: string,
        dataChannel: RTCDataChannel,
        envelopeID: string,
        command: VaultUtilTypes.VaultItemSynchronizationMessageCommand,
        plaintext: Uint8Array,
    ): Promise<boolean> {
        const generation = this.peerGenerations.get(remoteDeviceID);
        return this.queueMessage(
            this.outgoingMessages,
            remoteDeviceID,
            async () => {
                if (generation !== this.peerGenerations.get(remoteDeviceID))
                    return false;
                return this.sendEncryptedMessage(
                    remoteDeviceID,
                    dataChannel,
                    envelopeID,
                    command,
                    plaintext,
                );
            },
        );
    }

    private async sendEncryptedMessage(
        remoteDeviceID: string,
        dataChannel: RTCDataChannel,
        envelopeID: string,
        command: VaultUtilTypes.VaultItemSynchronizationMessageCommand,
        plaintext: Uint8Array,
    ): Promise<boolean> {
        const generation = this.peerGenerations.get(remoteDeviceID);
        let session: SyncSessionState | null;
        try {
            session = await this.ensureOutboundSession(
                remoteDeviceID,
                dataChannel,
            );
        } catch (error) {
            if (generation !== this.peerGenerations.get(remoteDeviceID))
                return false;
            syncLog.info("Encrypted sync session setup failed", {
                deviceId: remoteDeviceID,
                error,
            });
            return false;
        }
        if (
            !session?.ready ||
            generation !== this.peerGenerations.get(remoteDeviceID)
        ) {
            return false;
        }

        const sequence = ++session.sendSequence;
        const sealed = await sealAead(
            session.key,
            plaintext,
            syncMessageAad(
                session.sessionID,
                envelopeID,
                sequence,
                session.localBundle.SyncSigningPublicKey,
                session.remoteBundle.SyncSigningPublicKey,
                session.transcriptHash,
            ),
        );
        const envelope = VaultUtilTypes.SynchronizationEnvelope.encode({
            ID: envelopeID,
            Command: VaultUtilTypes.SyncWireMessageCommand.SyncEncryptedMessage,
            ProtocolVersion: SYNC_PROTOCOL_VERSION,
            SessionID: session.sessionID,
            Sequence: sequence,
            Nonce: sealed.nonce,
            Ciphertext: sealed.ciphertext,
            KemCiphertext: new Uint8Array(),
            HandshakeSignature: new Uint8Array(),
        }).finish();
        if (this.syncSessions.get(remoteDeviceID) !== session) return false;
        dataChannel.send(this.toArrayBuffer(envelope));
        return true;
    }

    private async handleSessionInit(
        remoteDeviceID: string,
        dataChannel: RTCDataChannel,
        envelope: VaultUtilTypes.SynchronizationEnvelope,
    ): Promise<void> {
        const generation = this.peerGenerations.get(remoteDeviceID);
        const localKeys = await this.getLocalKeyMaterial();
        const remoteBundle = await this.getRemoteKeyBundle(remoteDeviceID);
        if (!localKeys || !remoteBundle) {
            syncLog.info(
                "Dropped sync session init - sync keys are unavailable",
                {
                    deviceId: remoteDeviceID,
                    localKeysAvailable: !!localKeys,
                    remoteBundleAvailable: !!remoteBundle,
                },
            );
            return;
        }

        const localBundle = buildSyncKeyBundle(
            localKeys.signingPublicKey,
            localKeys.kemPublicKey,
        );
        const initTranscript = syncSessionInitTranscript(
            envelope.SessionID,
            remoteBundle,
            localBundle,
            envelope.KemCiphertext,
        );
        const initTranscriptHash = await hashTranscript(initTranscript);
        const valid = await verifySyncBytes(
            remoteBundle.SyncSigningPublicKey,
            envelope.HandshakeSignature,
            initTranscript,
        );
        if (!valid) {
            syncLog.info("Dropped sync session init - invalid signature", {
                deviceId: remoteDeviceID,
            });
            return;
        }

        const sharedSecret = decapsulateSyncKem(
            envelope.KemCiphertext,
            localKeys.kemPrivateKey,
        );
        const key = await deriveAeadKey(sharedSecret, initTranscript);
        if (generation !== this.peerGenerations.get(remoteDeviceID)) return;
        const session: SyncSessionState = {
            sessionID: envelope.SessionID,
            key,
            sendSequence: 0,
            receiveSequence: 0,
            ready: true,
            initiatorBundle: remoteBundle,
            responderBundle: localBundle,
            localBundle,
            remoteBundle,
            kemCiphertext: envelope.KemCiphertext,
            transcriptHash: initTranscriptHash,
        };
        const acceptTranscript = syncSessionAcceptTranscript(
            envelope.SessionID,
            remoteBundle,
            localBundle,
            envelope.KemCiphertext,
        );
        const signature = await signSyncBytes(
            localKeys.signingPrivateKey,
            acceptTranscript,
        );
        const accept = VaultUtilTypes.SynchronizationEnvelope.encode({
            ID: envelope.SessionID,
            Command: VaultUtilTypes.SyncWireMessageCommand.SyncSessionAccept,
            ProtocolVersion: SYNC_PROTOCOL_VERSION,
            SessionID: envelope.SessionID,
            Sequence: 0,
            Nonce: new Uint8Array(),
            Ciphertext: new Uint8Array(),
            KemCiphertext: envelope.KemCiphertext,
            HandshakeSignature: signature,
        }).finish();
        if (generation !== this.peerGenerations.get(remoteDeviceID)) return;
        const previous = this.syncSessions.get(remoteDeviceID);
        // Match the existing clients: the lower authenticated session ID wins.
        if (previous && previous.sessionID <= session.sessionID) return;
        this.syncSessions.set(remoteDeviceID, session);
        try {
            dataChannel.send(this.toArrayBuffer(accept));
        } catch (error) {
            this.resetPeer(remoteDeviceID);
            previous?.rejectReady?.(new Error("SYNC_CONNECTION_CLOSED"));
            throw error;
        }
        previous?.resolveReady?.();

        syncLog.debug("Sent sync session accept", {
            deviceId: remoteDeviceID,
            sessionId: envelope.SessionID,
        });
    }

    private async handleSessionAccept(
        remoteDeviceID: string,
        envelope: VaultUtilTypes.SynchronizationEnvelope,
    ): Promise<void> {
        const session = this.syncSessions.get(remoteDeviceID);
        if (!session || session.sessionID !== envelope.SessionID) {
            syncLog.info("Dropped sync session accept - no pending session", {
                deviceId: remoteDeviceID,
                sessionId: envelope.SessionID,
            });
            return;
        }

        const transcript = syncSessionAcceptTranscript(
            session.sessionID,
            session.initiatorBundle,
            session.responderBundle,
            session.kemCiphertext,
        );
        const valid = await verifySyncBytes(
            session.responderBundle.SyncSigningPublicKey,
            envelope.HandshakeSignature,
            transcript,
        );
        if (this.syncSessions.get(remoteDeviceID) !== session) return;
        if (!valid) {
            session.rejectReady?.(new Error("SYNC_SESSION_ACCEPT_INVALID"));
            this.syncSessions.delete(remoteDeviceID);

            syncLog.info("Dropped sync session accept - invalid signature", {
                deviceId: remoteDeviceID,
            });
            return;
        }

        session.ready = true;
        session.readyPromise = undefined;
        session.resolveReady?.();

        syncLog.debug("Accepted sync session", {
            deviceId: remoteDeviceID,
            sessionId: envelope.SessionID,
        });
    }

    private async openEncryptedMessage(
        remoteDeviceID: string,
        envelope: VaultUtilTypes.SynchronizationEnvelope,
    ): Promise<Uint8Array | null> {
        const session = this.syncSessions.get(remoteDeviceID);
        if (!session?.ready || session.sessionID !== envelope.SessionID) {
            syncLog.info("Dropped encrypted sync message - no active session", {
                deviceId: remoteDeviceID,
                sessionId: envelope.SessionID,
            });
            return null;
        }
        if (envelope.Sequence !== session.receiveSequence + 1) {
            syncLog.info("Dropped encrypted sync message - invalid sequence", {
                deviceId: remoteDeviceID,
                sessionId: envelope.SessionID,
                sequence: envelope.Sequence,
            });
            return null;
        }

        try {
            const plaintext = await openAead(
                session.key,
                { nonce: envelope.Nonce, ciphertext: envelope.Ciphertext },
                syncMessageAad(
                    envelope.SessionID,
                    envelope.ID,
                    envelope.Sequence,
                    session.remoteBundle.SyncSigningPublicKey,
                    session.localBundle.SyncSigningPublicKey,
                    session.transcriptHash,
                ),
            );
            if (this.syncSessions.get(remoteDeviceID) !== session) return null;
            session.receiveSequence = envelope.Sequence;
            return plaintext;
        } catch (error) {
            syncLog.info(
                "Dropped encrypted sync message - authentication failed",
                {
                    deviceId: remoteDeviceID,
                    sessionId: envelope.SessionID,
                    error,
                },
            );
            return null;
        }
    }

    private toArrayBuffer(data: Uint8Array): ArrayBuffer {
        return data.buffer.slice(
            data.byteOffset,
            data.byteOffset + data.byteLength,
        ) as ArrayBuffer;
    }

    public async transmitSyncHello(
        deviceID: string,
        dataChannel: RTCDataChannel,
        options: { automatic?: boolean; syncAllID?: string } = {},
        finish?: (outcome: SyncOutcome) => void,
    ): Promise<void> {
        const id = "sync:" + ulid();
        const round = this.beginRound(deviceID, id, "echo", true, finish);
        if (!round) return;
        try {
            const { data } =
                await SynchronizationEnvelope.createSyncHelloMessage(
                    await this.vaultOps.getCredentialVersionVectors(),
                    await this.vaultOps.getDirectoryVersionVectors(),
                    await this.vaultOps.getShareLinkVersionVectors(),
                    await this.advertiseAgents(round),
                    await this.vaultOps.getBackupDestinationVersionVectors(),
                    options,
                    id,
                );
            if (!this.rounds.get(deviceID)?.has(id)) return;
            const sent = await this.sendEncryptedPlaintextMessage(
                deviceID,
                dataChannel,
                id,
                Command.SyncHello,
                data,
            );
            if (!sent) this.endRound(deviceID, id, "failed");
        } catch (error) {
            this.endRound(deviceID, id, "failed");
            throw error;
        }
    }

    public async onDataChannelMessage(
        remoteDeviceID: string,
        dataChannel: RTCDataChannel,
        event: MessageEvent,
    ): Promise<void> {
        let envelope: VaultUtilTypes.SynchronizationEnvelope;
        try {
            envelope = VaultUtilTypes.SynchronizationEnvelope.decode(
                new Uint8Array(event.data),
            );
        } catch {
            syncLog.info(
                "Dropped sync message - plaintext or malformed envelope",
                { deviceId: remoteDeviceID },
            );
            this.context.broadcastWebRTCSyncErrorEvent(remoteDeviceID);
            return;
        }

        if (envelope.ProtocolVersion !== SYNC_PROTOCOL_VERSION) {
            syncLog.info(
                "Dropped sync message - unsupported protocol version",
                {
                    deviceId: remoteDeviceID,
                    protocolVersion: envelope.ProtocolVersion,
                },
            );
            this.context.broadcastWebRTCSyncErrorEvent(remoteDeviceID);
            return;
        }

        if (
            envelope.Command ===
            VaultUtilTypes.SyncWireMessageCommand.SyncSessionInit
        ) {
            await this.handleSessionInit(remoteDeviceID, dataChannel, envelope);
            return;
        }
        if (
            envelope.Command ===
            VaultUtilTypes.SyncWireMessageCommand.SyncSessionAccept
        ) {
            await this.handleSessionAccept(remoteDeviceID, envelope);
            return;
        }
        if (
            envelope.Command !==
            VaultUtilTypes.SyncWireMessageCommand.SyncEncryptedMessage
        ) {
            syncLog.info("Dropped sync message - invalid wire command", {
                deviceId: remoteDeviceID,
                command: envelope.Command,
            });
            return;
        }

        // Handshakes bypass this queue: a queued reply may be waiting for accept.
        const generation = this.peerGenerations.get(remoteDeviceID);
        return this.queueMessage(
            this.incomingMessages,
            remoteDeviceID,
            async () => {
                if (generation === this.peerGenerations.get(remoteDeviceID)) {
                    await this.handleEncryptedMessage(
                        remoteDeviceID,
                        dataChannel,
                        envelope,
                    );
                }
            },
        );
    }

    private async handleEncryptedMessage(
        remoteDeviceID: string,
        dataChannel: RTCDataChannel,
        envelope: VaultUtilTypes.SynchronizationEnvelope,
    ): Promise<void> {
        const plaintext = await this.openEncryptedMessage(
            remoteDeviceID,
            envelope,
        );
        if (!plaintext) return;

        const deserializedMessageResult =
            await SynchronizationEnvelope.deserialize(
                this.toArrayBuffer(plaintext),
            );

        if (deserializedMessageResult.isErr()) {
            const error = deserializedMessageResult.error;
            syncLog.error("Failed to deserialize sync message", {
                error: error,
                dataSize: plaintext.byteLength,
                deviceId: remoteDeviceID,
            });

            this.context.broadcastWebRTCSyncErrorEvent(remoteDeviceID);
            return;
        }

        const { command, id, data } = deserializedMessageResult.value;
        const generation = this.peerGenerations.get(remoteDeviceID);
        const round = this.rounds.get(remoteDeviceID)?.get(id);
        try {
            switch (command) {
                case Command.SyncHello: {
                    if (round) return;
                    if (
                        data.Automatic &&
                        !(await this.context.autoSyncEnabled(remoteDeviceID))
                    ) {
                        await this.sendReceipt(
                            remoteDeviceID,
                            dataChannel,
                            id,
                            Command.SyncFailed,
                        );
                        return;
                    }
                    if (generation !== this.peerGenerations.get(remoteDeviceID))
                        return;
                    if (
                        !this.beginRound(
                            remoteDeviceID,
                            id,
                            "comparing",
                            data.RequestReceipt,
                            undefined,
                            data.SyncAllID,
                        )
                    )
                        return;
                    await this.handleSyncHelloMessage(
                        remoteDeviceID,
                        dataChannel,
                        id,
                        data,
                    );
                    break;
                }
                case Command.SyncHelloEcho:
                    if (round) {
                        if (round.stage !== "echo") return;
                        round.incomplete = data.Incomplete;
                        round.stage = "comparing";
                    } else {
                        // Only older clients generate a fresh, unprefixed echo ID.
                        if (id.startsWith("sync:")) return;
                        const pending = this.rounds.get(remoteDeviceID);
                        const unconfirmed =
                            pending &&
                            [...pending].find(
                                ([, item]) => item.stage === "echo",
                            );
                        if (!unconfirmed) return;
                        this.endRound(remoteDeviceID, unconfirmed[0], "failed");
                        const legacy = this.beginRound(
                            remoteDeviceID,
                            id,
                            "echo",
                            false,
                        );
                        if (!legacy) return;
                        legacy.stage = "comparing";
                    }
                    await this.handleSyncHelloMessage(
                        remoteDeviceID,
                        dataChannel,
                        id,
                        data,
                    );
                    break;
                case Command.SyncDataRequest:
                    await this.handleSyncDataRequestMessage(
                        remoteDeviceID,
                        dataChannel,
                        id,
                        data,
                    );
                    break;
                case Command.SyncDataResponse:
                    if (round?.stage !== "requested") return;
                    await this.handleSyncDataResponseMessage(
                        remoteDeviceID,
                        dataChannel,
                        id,
                        data,
                    );
                    break;
                case Command.SyncSaved:
                    if (round?.stage === "receipt" && round.confirmedProtocol)
                        await this.complete(remoteDeviceID, id);
                    break;
                case Command.SyncFailed:
                    this.endRound(remoteDeviceID, id, "failed");
                    break;
            }
        } catch (error) {
            if (generation !== this.peerGenerations.get(remoteDeviceID)) return;
            const failed = this.rounds.get(remoteDeviceID)?.get(id);
            this.endRound(remoteDeviceID, id, "failed");
            if (failed?.confirmedProtocol) {
                await this.sendReceipt(
                    remoteDeviceID,
                    dataChannel,
                    id,
                    Command.SyncFailed,
                );
            }
            throw error;
        }
    }

    private async handleSyncHelloMessage(
        remoteDeviceID: string,
        dataChannel: RTCDataChannel,
        envelopeID: string,
        message:
            | VaultUtilTypes.SyncHelloMessage
            | VaultUtilTypes.SyncHelloEchoMessage,
    ) {
        const round = this.rounds.get(remoteDeviceID)?.get(envelopeID);
        if (!round) return;
        const items: VaultUtilTypes.SyncItemReference[] = [];
        const requested = new Map<string, VaultUtilTypes.VersionVector>();
        for (const [type, remote, local] of [
            [
                SyncItemType.CredentialItem,
                message.CredentialVersionVectors,
                await this.vaultOps.getCredentialVersionVectors(),
            ],
            [
                SyncItemType.DirectoryItem,
                message.DirectoryVersionVectors,
                await this.vaultOps.getDirectoryVersionVectors(),
            ],
            [
                SyncItemType.ShareLinkItem,
                message.ShareLinkVersionVectors,
                await this.vaultOps.getShareLinkVersionVectors(),
            ],
            [
                SyncItemType.ConnectedAgentItem,
                message.ConnectedAgentVersionVectors,
                await this.vaultOps.getConnectedAgentVersionVectors(),
            ],
            [
                SyncItemType.BackupDestinationItem,
                message.BackupDestinationVersionVectors,
                await this.vaultOps.getBackupDestinationVersionVectors(),
            ],
        ] as const) {
            const byID = new Map(local.map((record) => [record.ID, record]));
            for (const vector of remote) {
                const current = byID.get(vector.ID);
                if (
                    current?.Version === vector.Version &&
                    current.Hash === vector.Hash
                )
                    continue;
                // A device with older agent settings may have unsynced requests.
                const mergeActivity =
                    type === SyncItemType.ConnectedAgentItem &&
                    current &&
                    !current.Deleted &&
                    !vector.Deleted &&
                    current.Hash !== vector.Hash;
                if (
                    !mergeActivity &&
                    !shouldAcceptVersionedRecord(current, vector)
                )
                    continue;
                items.push({ Type: type, ID: vector.ID });
                requested.set(type + ":" + vector.ID, vector);
            }
        }
        if (this.rounds.get(remoteDeviceID)?.get(envelopeID) !== round) return;
        if (!items.length) {
            await this.saved(remoteDeviceID, dataChannel, envelopeID);
            return;
        }
        round.stage = "requested";
        round.requested = requested;
        const { data } =
            await SynchronizationEnvelope.createSyncDataRequestMessage(
                items,
                envelopeID,
            );
        await this.sendEncryptedPlaintextMessage(
            remoteDeviceID,
            dataChannel,
            envelopeID,
            Command.SyncDataRequest,
            data,
        );
    }

    private async handleSyncDataRequestMessage(
        remoteDeviceID: string,
        dataChannel: RTCDataChannel,
        envelopeID: string,
        message: VaultUtilTypes.SyncDataRequestMessage,
    ) {
        const items = message.Items;
        const itemIDs = items.map((item) => item.ID);

        syncLog.info(
            "Received a sync data request message from the remote device",
            {
                envelopeId: envelopeID,
                itemIDsCount: itemIDs.length,
                itemIDs,
                deviceId: remoteDeviceID,
            },
        );

        const generation = this.peerGenerations.get(remoteDeviceID);
        const response = await this.vaultOps.getItems(items);
        const advertised = this.rounds
            .get(remoteDeviceID)
            ?.get(envelopeID)?.advertisedAgents;
        const agents = response.ConnectedAgents.map((current) => {
            const previous = advertised?.get(current.ID);
            return previous &&
                !current.Deleted &&
                previous.Hash !== current.Hash &&
                previous.Version === current.Version &&
                hashConnectedAgentSettings(previous) ===
                    hashConnectedAgentSettings(current)
                ? previous
                : current;
        });

        const envelope =
            await SynchronizationEnvelope.createSyncDataResponseMessage(
                envelopeID,
                response.Credentials,
                response.Directories,
                response.ShareLinks,
                agents,
                response.BackupDestinations,
            );

        if (generation !== this.peerGenerations.get(remoteDeviceID)) return;
        await this.sendEncryptedPlaintextMessage(
            remoteDeviceID,
            dataChannel,
            envelopeID,
            Command.SyncDataResponse,
            envelope,
        );

        syncLog.info("Sent a sync data response message to the remote device", {
            envelopeId: envelopeID,
            itemIDsCount: itemIDs.length,
            itemIDs,
            deviceId: remoteDeviceID,
        });
    }

    private async handleSyncDataResponseMessage(
        remoteDeviceID: string,
        dataChannel: RTCDataChannel,
        envelopeID: string,
        message: VaultUtilTypes.SyncDataResponseMessage,
    ) {
        const requested = this.rounds
            .get(remoteDeviceID)
            ?.get(envelopeID)?.requested;
        if (!requested) return;
        // The sender may have edited a record after advertising its version.
        for (const [kind, records] of [
            [SyncItemType.CredentialItem, message.Credentials],
            [SyncItemType.DirectoryItem, message.Directories],
            [SyncItemType.ShareLinkItem, message.ShareLinks],
            [SyncItemType.ConnectedAgentItem, message.ConnectedAgents],
            [SyncItemType.BackupDestinationItem, message.BackupDestinations],
        ] as const) {
            for (const record of records) {
                const key = kind + ":" + record.ID;
                const expected = requested.get(key);
                if (
                    !expected ||
                    expected.Version !== record.Version ||
                    expected.Hash !== record.Hash
                )
                    throw new Error("Sync record changed during transfer");
                requested.delete(key);
            }
        }
        if (requested.size) throw new Error("Missing requested sync records");
        const credentials = message.Credentials;
        const directories = message.Directories;

        syncLog.info(
            "Received a sync data response message from the remote device",
            {
                envelopeId: envelopeID,
                credentialsCount: credentials.length,
                credentialIds: credentials.map((c) => c.ID),
                deviceId: remoteDeviceID,
            },
        );

        // Directory state, especially tombstones, must be applied before
        // credential assignments from the same response.
        await this.vaultOps.updateItems(
            directories,
            credentials,
            message.ShareLinks,
            message.ConnectedAgents,
            message.BackupDestinations,
        );

        this.receivedBatches++;
        syncLog.info("Updated credentials in the vault", {
            envelopeId: envelopeID,
            credentialsCount: credentials.length,
            credentialIds: credentials.map((c) => c.ID),
            deviceId: remoteDeviceID,
        });
        await this.saved(remoteDeviceID, dataChannel, envelopeID);
    }
}
