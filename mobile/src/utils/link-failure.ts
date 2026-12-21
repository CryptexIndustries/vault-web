import { t } from "@lingui/core/macro";
import { TRPCClientError } from "@trpc/client";
import { isDeviceKeyOutdatedError } from "@cryptex-industries/vault-core/online-services-session/protocol";
import type { LinkingLogCode } from "@cryptex-industries/vault-core/vault-utils/linking";

export const INVITATION_LIFETIME_MINUTES = 15;
// Allow another minute to remove an unused invitation's device from the account.
export const LINK_LOCK_HOLD_MS = (INVITATION_LIFETIME_MINUTES + 1) * 60_000;

export type LinkFailureCause =
    | "left-app"
    | "unused"
    | "not-found"
    | "connect-failed"
    | "connection-lost"
    | "unverified"
    | "service-unreachable"
    | "invitation-rejected"
    | "merge-failed"
    | "link-not-saved"
    | "unknown";

export type LinkFailure = {
    cause: LinkFailureCause;
    message?: string;
    technical: string;
};

export function linkFailureCopy(cause: LinkFailureCause): {
    title: string;
    message: string;
} {
    switch (cause) {
        case "left-app":
            return {
                title: t`Linking stopped`,
                message: t`You left Cryptex Vault while it was linking.`,
            };
        case "unused":
            return {
                title: t`Linking stopped`,
                message: t`No device used the invitation within ${INVITATION_LIFETIME_MINUTES} minutes.`,
            };
        case "not-found":
            return {
                title: t`Couldn't find the other device`,
                message: t`It stopped waiting, or one of the devices is offline.`,
            };
        case "connect-failed":
            return {
                title: t`Couldn't connect the devices`,
                message: t`A VPN, a firewall or guest Wi-Fi can block the connection. Try another network.`,
            };
        case "connection-lost":
            return {
                title: t`The connection was lost`,
                message: t`Keep both devices online and Cryptex Vault open on both.`,
            };
        case "unverified":
            return {
                title: t`Couldn't verify the other device`,
                message: t`Update Cryptex Vault on both devices, then link them again.`,
            };
        case "service-unreachable":
            return {
                title: t`Couldn't reach the connection service`,
                message: t`Check your internet connection. If you use your own servers, check those too.`,
            };
        case "invitation-rejected":
            return {
                title: t`This invitation no longer works`,
                message: t`It was cancelled or already used.`,
            };
        case "merge-failed":
            return {
                title: t`Couldn't add the vault`,
                message: t`The vault arrived, but this device couldn't save it.`,
            };
        case "link-not-saved":
            return {
                title: t`Couldn't save the link`,
                message: t`The other device may have a copy of your vault, but the two won't sync.`,
            };
        case "unknown":
            return {
                title: t`Linking didn't finish`,
                message: t`Something went wrong on this device.`,
            };
    }
}

export function causeForLinkingCode(
    code: LinkingLogCode | undefined,
): LinkFailureCause {
    switch (code) {
        case "PRIVATE_CONNECTION_SETUP_FAILED":
        case "SIGNALING_AUTHORIZATION_FAILED":
            return "service-unreachable";
        case "SENDER_DID_NOT_RESPOND":
            return "not-found";
        case "SENDER_CONNECT_FAILED":
        case "PRIVATE_CONNECTION_FAILED":
        case "ICE_CANDIDATES_FAILED":
            return "connect-failed";
        case "SENDER_STOPPED_RESPONDING":
        case "SECURE_CHANNEL_ERROR":
            return "connection-lost";
        case "KEY_EXCHANGE_FAILED":
        case "VAULT_TRANSFER_SIGNATURE_INVALID":
        case "VAULT_TRANSFER_DECRYPT_FAILED":
            return "unverified";
        default:
            return "unknown";
    }
}

const REFUSED_CODES = new Set([
    "UNAUTHORIZED",
    "FORBIDDEN",
    "NOT_FOUND",
    "BAD_REQUEST",
]);

export function causeForError(
    error: unknown,
    onRefusal: LinkFailureCause = "unknown",
): LinkFailureCause {
    if (!(error instanceof TRPCClientError)) return "unknown";
    return REFUSED_CODES.has(error.data?.code)
        ? onRefusal
        : "service-unreachable";
}

export function causeForSignInError(error: unknown): LinkFailureCause {
    // establishOnlineServicesSession wraps this one in a translated error.
    if (isDeviceKeyOutdatedError((error as Error).cause)) return "unverified";
    return causeForError(error, "invitation-rejected");
}

export function technicalText(error: unknown): string {
    return error instanceof Error
        ? `${error.name}: ${error.message}`
        : String(error);
}

export type ReceiveNextStep = "retry-merge" | "retry-link" | "new-invitation";

// On failure the sender revokes Online Services invitations.
export function receiveNextStep({
    mergePending,
    usesOnlineServicesDevice,
}: {
    mergePending: boolean;
    usesOnlineServicesDevice: boolean;
}): ReceiveNextStep {
    if (mergePending) return "retry-merge";
    return usesOnlineServicesDevice ? "new-invitation" : "retry-link";
}
