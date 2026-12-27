/**
 * Vault and Online Services state stored in Jotai atoms.
 * Keep this store compatible with the shared vault mutation coordinator.
 */
import { t } from "@lingui/core/macro";
import { atom, createStore } from "jotai";
import { focusAtom } from "jotai-optics";
import { selectAtom } from "jotai/utils";
import {
    credentialsForDisplay,
    Vault,
} from "@cryptex-industries/vault-core/vault-utils/vault";
import type { VaultMetadata } from "@/app_lib/vault-utils/storage";
import { isAutoLockDue } from "@/utils/session-timeout";

export type OnlineServicesData = {
    sessionToken?: string | null;
    sessionExpiresAt?: number | null;
    refreshToken?: string | null;
    refreshExpiresAt?: number | null;
    deviceId?: string;
    remoteData: {
        deviceId?: string;
        root: boolean;
        canLink: boolean;
        canPromoteDevices?: boolean;
        maxLinks: number;
        passwordSharing?: boolean;
        sshAgentRelay?: boolean;
        maxSshAgents?: number;
        recoveryTokenCreatedAt: Date | null;
        recoveryGenerationNeeded?: boolean;
    } | null;
};

const ONLINE_SERVICES_AUTH_STATES = [
    "CONNECTED",
    "CONNECTING",
    "DISCONNECTED",
    "FAILED",
] as const;

type OnlineServicesAuthenticationState =
    (typeof ONLINE_SERVICES_AUTH_STATES)[number];

export type OnlineServicesAuthenticationStatus = {
    status: OnlineServicesAuthenticationState;
    statusDescription: string;
};

export const onlineServicesAuthStatusLabel = (
    status: OnlineServicesAuthenticationState,
): string => {
    switch (status) {
        case "CONNECTED":
            return t`Signed in`;
        case "CONNECTING":
            return t`Signing in...`;
        case "DISCONNECTED":
            return t({
                message: "Disconnected",
                comment: "Online Services sign-in status",
            });
        case "FAILED":
            return t`Unknown failure occurred`;
    }
};

const createOnlineServicesAuthenticationStatus = (
    status: OnlineServicesAuthenticationState,
    statusDescription = onlineServicesAuthStatusLabel(status),
): OnlineServicesAuthenticationStatus => ({
    status,
    statusDescription,
});

export const onlineServicesAuthenticationStatus = {
    connected: (): OnlineServicesAuthenticationStatus =>
        createOnlineServicesAuthenticationStatus("CONNECTED"),
    connecting: (): OnlineServicesAuthenticationStatus =>
        createOnlineServicesAuthenticationStatus("CONNECTING"),
    disconnected: (): OnlineServicesAuthenticationStatus =>
        createOnlineServicesAuthenticationStatus("DISCONNECTED"),
    failed: (error?: string): OnlineServicesAuthenticationStatus =>
        createOnlineServicesAuthenticationStatus(
            "FAILED",
            error ?? onlineServicesAuthStatusLabel("FAILED"),
        ),
};

export const vaultStore = createStore();
export const unlockedVaultMetadataAtom = atom<VaultMetadata | null>(null);
export const unlockedVaultAtom = atom(new Vault());
export const isVaultUnlockedAtom = selectAtom(
    unlockedVaultMetadataAtom,
    (vault) => vault !== null,
);

export const vaultCredentialsAtom = focusAtom(unlockedVaultAtom, (baseAtom) =>
    baseAtom.prop("Credentials"),
);

export const displayCredentialsAtom = atom((get) =>
    credentialsForDisplay(get(unlockedVaultAtom)),
);

export const linkedDevicesAtom = focusAtom(unlockedVaultAtom, (baseAtom) =>
    baseAtom.prop("LinkedDevices").prop("Devices"),
);

export const getUnlockedVault = () => {
    if (isAutoLockDue()) throw new Error(t`Vault session expired.`);
    return vaultStore.get(unlockedVaultAtom);
};

export const onlineServicesStore = createStore();
export const onlineServicesDataAtom = atom<OnlineServicesData | null>(null);
export const onlineServicesAuthConnectionStatusAtom =
    atom<OnlineServicesAuthenticationStatus>(
        onlineServicesAuthenticationStatus.disconnected(),
    );

export const setOnlineServicesData = (data: OnlineServicesData | null) => {
    onlineServicesStore.set(onlineServicesDataAtom, data);
};

export const clearOnlineServicesSession = () => {
    setOnlineServicesData(null);
};
