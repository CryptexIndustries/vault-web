import { ulid } from "ulidx";
import * as VaultUtilTypes from "./proto/vault";
import { err, ok } from "neverthrow";
import { ONLINE_SERVICES_SELECTION_ID } from "./consts";

/**
 * WebSocket signaling server connection status.
 */
export enum SignalingStatus {
    Disconnected,
    Connecting,
    Connected,
    Unavailable,
    Failed,
}

/**
 * Device - device WebRTC connection status.
 */
export enum WebRTCStatus {
    Disconnected,
    Connecting,
    Connected,
    Failed,
}

export const hasValidServerSelections = (
    cloudEnabled: boolean,
    signalingServerID: string,
    stunServerIDs: string[],
    turnServerIDs: string[],
    signalingServers: { ID: string }[],
    stunServers: { ID: string }[],
    turnServers: { ID: string }[],
): boolean => {
    const selected = (ids: string[], servers: { ID: string }[]) =>
        (cloudEnabled && ids.includes(ONLINE_SERVICES_SELECTION_ID)) ||
        servers.some((server) => ids.includes(server.ID));

    return (
        !!signalingServerID &&
        selected([signalingServerID], signalingServers) &&
        (selected(stunServerIDs, stunServers) ||
            selected(turnServerIDs, turnServers))
    );
};

/**
 * The ICE server URL for a saved STUN or TURN host, which is host[:port] or a
 * full URL. A scheme followed by only a port number is read as a host name,
 * so a server named "turn" saved as "turn:3478" stays a host and port.
 */
export const iceServerURL = (type: "stun" | "turn", host: string) => {
    const trimmed = host.trim();
    const scheme = /^(stun|turn)s?:(?!\d+(?:\?|$))/i.exec(trimmed)?.[0];
    return scheme
        ? scheme.toLowerCase() + trimmed.slice(scheme.length)
        : `${type}:${trimmed}`;
};

//#region Signaling Server Message
/**
 * Signaling server message types.
 * Messages that are sent over the WebSocket signaling server connection. These messages are used to establish a WebRTC connection between the two devices.
 */
export enum SignalingServerMessageType {
    ICECandidate = "ice-candidate",
    ICECompleted = "ice-completed",
    Offer = "offer",
    Answer = "answer",
}

/**
 * Interface representing a signaling server message.
 * The data field can be either an RTCSessionDescriptionInit or an RTCIceCandidateInit.
 * Type of the data can be determined by using the isRTCSessionDescriptionInit function.
 */
export interface SignalingServerMessage {
    type: SignalingServerMessageType;
    data: RTCSessionDescriptionInit | RTCIceCandidateInit;
}

/**
 * A type guard function to check if the data received from the signaling server is of type <code>RTCSessionDescriptionInit</code>.
 * @param data Data received from the signaling server
 * @returns true if the data is of type <code>RTCSessionDescriptionInit</code>, false otherwise
 */
export const isRTCSessionDescriptionInit = (
    data: RTCSessionDescriptionInit | RTCIceCandidateInit,
): data is RTCSessionDescriptionInit => "type" in data;
//#endregion Signaling Server Message

//#region SyncConnectionController Event
export enum SyncConnectionControllerEventType {
    ConnectionStatus,
    SynchronizationMessage,
}

/**
 * <code>SyncConnectionController</code> emitted event payload data type for Signaling connection events.
 */
export interface SignalingEventData {
    connectionState: SignalingStatus;
}

/**
 * WebRTC message event types.
 * @description Used only when the SCCEvent type is SynchronizationMessage.
 */
export enum WebRTCMessageEventType {
    Synchronized,
    Error,
}

/**
 * <code>SyncConnectionController</code> emitted event payload data type for WebRTC connection events.
 */
export type WebRTCEventDataPayload =
    | {
          type: SyncConnectionControllerEventType.ConnectionStatus;
          connectionState: WebRTCStatus;
      }
    | {
          type: SyncConnectionControllerEventType.SynchronizationMessage;
          event: WebRTCMessageEventType.Error;
      }
    | {
          type: SyncConnectionControllerEventType.SynchronizationMessage;
          event: WebRTCMessageEventType.Synchronized;
      };

/**
 * <code>SyncConnectionController</code> emits events using this interface.
 */
export interface SCCEvent<T extends SignalingEventData> {
    type: SyncConnectionControllerEventType;
    data: T;
}

/**
 * Type of the function that handles <code>SyncConnectionController</code> Signaling connection events.
 */
export type SCCSignalingEventHandler = (
    event: SCCEvent<SignalingEventData>,
) => void;

/**
 * Type of the function that handles <code>SyncConnectionController</code> WebRTC connection events.
 */
export type SCCWebRTCEventHandler = (event: WebRTCEventDataPayload) => void;
//#endregion SyncConnectionController Event

/**
 * A class that represents a synchronization message.
 * A serialized version of this class is sent over a data channel to the remote device.
 */
export class SynchronizationEnvelope
    implements VaultUtilTypes.SynchronizationEnvelope
{
    ID: string;
    Command: VaultUtilTypes.SyncWireMessageCommand;
    ProtocolVersion: number;
    SessionID: string;
    Sequence: number;
    Nonce: Uint8Array;
    Ciphertext: Uint8Array;
    KemCiphertext: Uint8Array;
    HandshakeSignature: Uint8Array;

    private constructor(
        id: string,
        command: VaultUtilTypes.SyncWireMessageCommand,
        protocolVersion: number,
        sessionID: string,
        sequence: number,
        nonce: Uint8Array,
        ciphertext: Uint8Array,
        kemCiphertext: Uint8Array = new Uint8Array(),
        handshakeSignature: Uint8Array = new Uint8Array(),
    ) {
        this.ID = id ?? ulid();
        this.Command = command;
        this.ProtocolVersion = protocolVersion;
        this.SessionID = sessionID;
        this.Sequence = sequence;
        this.Nonce = nonce;
        this.Ciphertext = ciphertext;
        this.KemCiphertext = kemCiphertext;
        this.HandshakeSignature = handshakeSignature;
    }

    public static async deserialize(data: ArrayBuffer) {
        let message: VaultUtilTypes.SyncPlaintextMessage;
        try {
            message = VaultUtilTypes.SyncPlaintextMessage.decode(
                new Uint8Array(data),
            );
        } catch {
            return err("SYNC_ENVELOPE_DESERIALIZATION_FAILED");
        }

        switch (message.Command) {
            case VaultUtilTypes.VaultItemSynchronizationMessageCommand
                .SyncHello:
                try {
                    const syncHelloMessage =
                        VaultUtilTypes.SyncHelloMessage.decode(message.Payload);
                    return ok({
                        id: message.ID,
                        command: message.Command,
                        data: syncHelloMessage,
                    });
                } catch {
                    return err("SYNC_HELLO_DESERIALIZATION_FAILED");
                }
            case VaultUtilTypes.VaultItemSynchronizationMessageCommand
                .SyncHelloEcho:
                try {
                    const syncHelloEchoMessage =
                        VaultUtilTypes.SyncHelloEchoMessage.decode(
                            message.Payload,
                        );
                    return ok({
                        id: message.ID,
                        command: message.Command,
                        data: syncHelloEchoMessage,
                    });
                } catch {
                    return err("SYNC_HELLO_ECHO_DESERIALIZATION_FAILED");
                }
            case VaultUtilTypes.VaultItemSynchronizationMessageCommand
                .SyncDataRequest:
                try {
                    const syncDataRequestMessage =
                        VaultUtilTypes.SyncDataRequestMessage.decode(
                            message.Payload,
                        );
                    return ok({
                        id: message.ID,
                        command: message.Command,
                        data: syncDataRequestMessage,
                    });
                } catch {
                    return err("SYNC_DATA_REQUEST_DESERIALIZATION_FAILED");
                }
            case VaultUtilTypes.VaultItemSynchronizationMessageCommand
                .SyncDataResponse:
                try {
                    const syncDataResponseMessage =
                        VaultUtilTypes.SyncDataResponseMessage.decode(
                            message.Payload,
                        );
                    return ok({
                        id: message.ID,
                        command: message.Command,
                        data: syncDataResponseMessage,
                    });
                } catch {
                    return err("SYNC_DATA_RESPONSE_DESERIALIZATION_FAILED");
                }
            case VaultUtilTypes.VaultItemSynchronizationMessageCommand
                .SyncSaved:
            case VaultUtilTypes.VaultItemSynchronizationMessageCommand
                .SyncFailed:
                return ok({
                    id: message.ID,
                    command: message.Command,
                    data: null,
                });
            default:
                return err("SYNC_INVALID_COMMAND");
        }
    }

    public static serialize(instance: SynchronizationEnvelope): Uint8Array {
        return VaultUtilTypes.SynchronizationEnvelope.encode(instance).finish();
    }

    public static async encodeEnvelope(
        envelopeID: string,
        command: VaultUtilTypes.VaultItemSynchronizationMessageCommand,
        payload: Uint8Array,
    ): Promise<Uint8Array> {
        return new Uint8Array(
            VaultUtilTypes.SyncPlaintextMessage.encode({
                ID: envelopeID,
                Command: command,
                Payload: payload,
            }).finish(),
        );
    }

    public static async createSyncHelloMessage(
        credentialVersionVectors: VaultUtilTypes.VersionVector[],
        directoryVersionVectors: VaultUtilTypes.VersionVector[] = [],
        shareLinkVersionVectors: VaultUtilTypes.VersionVector[] = [],
        connectedAgentVersionVectors: VaultUtilTypes.VersionVector[] = [],
        backupDestinationVersionVectors: VaultUtilTypes.VersionVector[] = [],
        options: { automatic?: boolean; syncAllID?: string } = {},
        envelopeID = ulid(),
    ) {
        const payload = VaultUtilTypes.SyncHelloMessage.encode({
            RequestReceipt: true,
            Automatic: options.automatic ?? false,
            SyncAllID: options.syncAllID ?? "",
            CredentialVersionVectors: credentialVersionVectors,
            DirectoryVersionVectors: directoryVersionVectors,
            ShareLinkVersionVectors: shareLinkVersionVectors,
            ConnectedAgentVersionVectors: connectedAgentVersionVectors,
            BackupDestinationVersionVectors: backupDestinationVersionVectors,
        }).finish();
        const data = await SynchronizationEnvelope.encodeEnvelope(
            envelopeID,
            VaultUtilTypes.VaultItemSynchronizationMessageCommand.SyncHello,
            payload,
        );

        return {
            envelopeID,
            data,
        };
    }

    public static async createSyncHelloEchoMessage(
        credentialVersionVectors: VaultUtilTypes.VersionVector[],
        directoryVersionVectors: VaultUtilTypes.VersionVector[] = [],
        shareLinkVersionVectors: VaultUtilTypes.VersionVector[] = [],
        connectedAgentVersionVectors: VaultUtilTypes.VersionVector[] = [],
        backupDestinationVersionVectors: VaultUtilTypes.VersionVector[] = [],
        envelopeID = ulid(),
        incomplete = false,
    ) {
        const payload = VaultUtilTypes.SyncHelloEchoMessage.encode({
            Incomplete: incomplete,
            CredentialVersionVectors: credentialVersionVectors,
            DirectoryVersionVectors: directoryVersionVectors,
            ShareLinkVersionVectors: shareLinkVersionVectors,
            ConnectedAgentVersionVectors: connectedAgentVersionVectors,
            BackupDestinationVersionVectors: backupDestinationVersionVectors,
        }).finish();
        const data = await SynchronizationEnvelope.encodeEnvelope(
            envelopeID,
            VaultUtilTypes.VaultItemSynchronizationMessageCommand.SyncHelloEcho,
            payload,
        );

        return {
            envelopeID,
            data,
        };
    }

    public static async createSyncDataRequestMessage(
        items: VaultUtilTypes.SyncItemReference[],
        envelopeID = ulid(),
    ) {
        const payload = VaultUtilTypes.SyncDataRequestMessage.encode({
            Items: items,
        }).finish();
        const data = await SynchronizationEnvelope.encodeEnvelope(
            envelopeID,
            VaultUtilTypes.VaultItemSynchronizationMessageCommand
                .SyncDataRequest,
            payload,
        );

        return {
            envelopeID,
            data,
        };
    }

    public static async createSyncDataResponseMessage(
        envelopeID: string,
        credentials: VaultUtilTypes.Credential[],
        directories: VaultUtilTypes.Directory[] = [],
        shareLinks: VaultUtilTypes.ShareLink[] = [],
        connectedAgents: VaultUtilTypes.ConnectedAgent[] = [],
        backupDestinations: VaultUtilTypes.BackupDestination[] = [],
    ) {
        const payload = VaultUtilTypes.SyncDataResponseMessage.encode({
            Credentials: credentials,
            Directories: directories,
            ShareLinks: shareLinks,
            ConnectedAgents: connectedAgents,
            BackupDestinations: backupDestinations,
        }).finish();

        return SynchronizationEnvelope.encodeEnvelope(
            envelopeID,
            VaultUtilTypes.VaultItemSynchronizationMessageCommand
                .SyncDataResponse,
            payload,
        );
    }
}

/**
 * Options for manual synchronization item selection.
 * Used to determine the action to take when resolving a manual synchronization conflict.
 */
export enum ManualSyncItemOption {
    KeepOurs,
    KeepTheirs,
    KeepBoth,
    Remove,
    Keep,
}

/**
 * Data that is used by the manual conflict resolution dialog for initial display.
 */
export interface ManualConflictResolutionDialogData {
    ourCredentials: VaultUtilTypes.Credential[];
    theirCredentials: VaultUtilTypes.Credential[];
    dialogList: Map<string, ManualSyncItemOption>;
}

/**
 * Data that is used by the manual conflict resolution function to apply
 * the differences to the vault, and send the differences to the remote device.
 */
export interface ManualConflictResolutionData {
    ourCredentials: VaultUtilTypes.Credential[];
    theirCredentials: VaultUtilTypes.Credential[];
    userChoices: Map<string, ManualSyncItemOption>;
}
