import {
    signDeviceChallenge,
    type MlDsaSigner,
} from "../vault-utils/device-signing-key";
import { base64ToUint8 } from "../encoding";

export const SESSION_REFRESH_LEAD_MS = 60_000;
export const FORCED_REAUTH_COOLDOWN_MS = 30_000;

export type OnlineServicesSessionTokens = {
    sessionToken: string;
    refreshToken: string;
    expiresAt: number;
    refreshExpiresAt: number;
};

export type OnlineServicesAuthApi = {
    challenge(deviceId: string): Promise<{
        challengeId: string;
        challenge: string;
    }>;
    verify(input: {
        challengeId: string;
        signature: string;
        pqPublicKey?: string;
        pqSignature?: string;
        deviceId: string;
    }): Promise<OnlineServicesSessionTokens>;
    refresh(refreshToken: string): Promise<OnlineServicesSessionTokens>;
    /** Replaces the JavaScript ML-DSA implementation. */
    mlDsaSigner?: MlDsaSigner;
};

export function shouldRefreshOnlineServicesSession(
    expiresAtMs: number,
    nowMs: number = Date.now(),
): boolean {
    return expiresAtMs - nowMs <= SESSION_REFRESH_LEAD_MS;
}

export async function performOnlineServicesDeviceSigningKeyAuth(
    api: OnlineServicesAuthApi,
    args: { deviceId: string; privateKeyJWK: string },
): Promise<OnlineServicesSessionTokens> {
    const challenge = await api.challenge(args.deviceId);
    const challengeBytes = base64ToUint8(challenge.challenge);
    const signatures = await signDeviceChallenge(
        args.privateKeyJWK,
        challengeBytes,
        "login",
        api.mlDsaSigner,
    );

    return api.verify({
        challengeId: challenge.challengeId,
        ...signatures,
        deviceId: args.deviceId,
    });
}

/**
 * auth.verify fails this way only when it needs an ML-DSA signature this copy
 * of the vault can't make, for example after restoring a backup without the seed.
 */
export function isDeviceKeyOutdatedError(error: unknown): boolean {
    return (
        (error as { data?: { code?: string } } | null)?.data?.code ===
        "PRECONDITION_FAILED"
    );
}

export async function refreshOnlineServicesSessionTokens(
    api: OnlineServicesAuthApi,
    refreshToken: string,
): Promise<OnlineServicesSessionTokens | null> {
    try {
        return await api.refresh(refreshToken);
    } catch {
        return null;
    }
}

export function createRefreshInFlightRunner(): {
    run<T>(task: () => Promise<T>): Promise<T>;
} {
    let refreshInFlight: Promise<unknown> | null = null;

    return {
        run<T>(task: () => Promise<T>): Promise<T> {
            if (refreshInFlight) {
                return refreshInFlight as Promise<T>;
            }

            refreshInFlight = task().finally(() => {
                refreshInFlight = null;
            });

            return refreshInFlight as Promise<T>;
        },
    };
}

export function createForcedReauthGate(
    cooldownMs: number = FORCED_REAUTH_COOLDOWN_MS,
): {
    tryEnter(nowMs?: number): boolean;
} {
    let nextForcedReauthAtMs = 0;

    return {
        tryEnter(nowMs: number = Date.now()): boolean {
            if (nowMs < nextForcedReauthAtMs) {
                return false;
            }

            nextForcedReauthAtMs = nowMs + cooldownMs;
            return true;
        },
    };
}
