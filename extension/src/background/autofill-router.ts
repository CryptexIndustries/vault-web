/**
 * Service-worker handlers for the autofill feature. Kept out of the
 * monolithic `background.ts` switch so the policy decisions (what to
 * return, when to wipe, when to skip the popup) all live in one file.
 *
 * Inputs are the already-decrypted payload object handed back by the
 * envelope layer, current vault state, and sender-derived origin context
 * where needed. Outputs are plain objects that the envelope layer will
 * encrypt and return to the caller.
 */

import { calculateTOTP } from "@cryptex-industries/vault-core/vault-utils/vault";
import { describeSSHKey } from "@cryptex-industries/vault-core/vault-utils/ssh-key-info";
import * as VaultUtilTypes from "@cryptex-industries/vault-core/proto";
import {
    credentialMatchesPageUrl,
    findCredentialUrlMatch,
    getCredentialUrlRules,
    isCredentialUrlRuleValid,
    normalizeCredentialUrl,
    type CredentialUrlRule,
} from "@cryptex-industries/vault-core/credential-url";
import {
    GetCredentialsForOriginResponse,
    GetCredentialSecretRequest,
    GetCredentialSecretResponse,
    GenerateTOTPResponse,
    LiteCredential,
    LiteSSHKey,
    PendingSavePrompt,
    SaveCredentialPromptRequest,
} from "../types/sw-messaging";

export const PENDING_SAVE_KEY = "PENDING_SAVE";
const PENDING_SAVE_TTL_MS = 5 * 60 * 1000;
const SAVE_BADGE = "+";

export type AutofillRequestOrigin = {
    url: string;
    host: string;
};

/** Lightweight projection of a credential for the picker UI. */
export function toLiteCredential(
    c: VaultUtilTypes.Credential,
    matchedRule: CredentialUrlRule = {
        URL: c.URL,
        MatchMode:
            c.URLMatchMode ?? VaultUtilTypes.CredentialURLMatchMode.ExactHost,
    },
): LiteCredential {
    return {
        id: c.ID,
        name: c.Name,
        username: c.Username,
        url: matchedRule.URL,
        urlMatchMode: matchedRule.MatchMode,
        additionalUrls: c.AdditionalURLs ?? [],
        hasTOTP: Boolean(c.TOTP && c.TOTP.Secret),
        directoryId: c.DirectoryID,
        type: c.Type,
        passkey: c.Passkey
            ? {
                  RPID: c.Passkey.RPID,
                  UserName: c.Passkey.UserName,
                  UserDisplayName: c.Passkey.UserDisplayName,
              }
            : undefined,
        sshKey: toLiteSSHKey(c),
    };
}

function toLiteSSHKey(c: VaultUtilTypes.Credential): LiteSSHKey | undefined {
    if (c.Type !== VaultUtilTypes.ItemType.SSHKey || !c.SSHKey)
        return undefined;
    const info = describeSSHKey(c.SSHKey);
    return {
        label: info?.label ?? "",
        fingerprint: info?.fingerprint ?? "",
        comment: c.SSHKey.Comment,
    };
}

/** SSH key items are never offered, filled or matched by autofill. */
export function isAutofillCandidate(c: VaultUtilTypes.Credential): boolean {
    return !c.Deleted && c.Type !== VaultUtilTypes.ItemType.SSHKey;
}

/** Adds non-secret search and menu fields for privileged extension views. */
export function toSearchableLiteCredential(
    credential: VaultUtilTypes.Credential,
): LiteCredential {
    return {
        ...toLiteCredential(credential),
        tags: credential.Tags ?? "",
        notes: credential.Notes ?? "",
        hasPassword: Boolean(credential.Password),
    };
}

/** Matches every active credential against the sender-derived page URL. */
export function matchCredentialsForOrigin(
    credentials: VaultUtilTypes.Credential[] | undefined,
    request: { url: string },
): LiteCredential[] {
    const matches: LiteCredential[] = [];

    for (const cred of credentials ?? []) {
        if (!isAutofillCandidate(cred)) continue;
        const match = findCredentialUrlMatch(cred, request.url);
        if (match) matches.push(toLiteCredential(cred, match.rule));
    }

    return matches;
}

export async function handleGetCredentialsForOrigin(
    vault: VaultUtilTypes.Vault | null,
    requestOrigin: AutofillRequestOrigin,
): Promise<GetCredentialsForOriginResponse> {
    if (!normalizeCredentialUrl(requestOrigin.url)) {
        return { ok: false, matches: [], error: "INVALID_ORIGIN" };
    }
    if (!vault) {
        return {
            ok: false,
            matches: [],
            error: "VAULT_NOT_UNLOCKED",
        };
    }

    const matches = matchCredentialsForOrigin(vault.Credentials, {
        url: requestOrigin.url,
    });
    return { ok: true, matches };
}

export async function handleGetCredentialSecret(
    payload: GetCredentialSecretRequest | null | undefined,
    vault: VaultUtilTypes.Vault | null,
    requestOrigin: AutofillRequestOrigin,
): Promise<GetCredentialSecretResponse> {
    if (!payload || typeof payload.id !== "string") {
        return { ok: false, error: "INVALID_PAYLOAD" };
    }
    if (!vault) {
        return { ok: false, error: "VAULT_NOT_UNLOCKED" };
    }

    const cred = (vault.Credentials ?? []).find(
        (c) => c.ID === payload.id && isAutofillCandidate(c),
    );
    if (!cred) {
        return { ok: false, error: "NOT_FOUND" };
    }
    const originCheck = credentialMatchesRequestOrigin(cred, requestOrigin);
    if (!originCheck.ok) {
        return { ok: false, error: originCheck.error };
    }

    return {
        ok: true,
        username: cred.Username ?? "",
        password: cred.Password ?? "",
        totpSecret:
            cred.TOTP && cred.TOTP.Secret
                ? {
                      secret: cred.TOTP.Secret,
                      algorithm: cred.TOTP.Algorithm,
                      digits: cred.TOTP.Digits,
                      period: cred.TOTP.Period,
                  }
                : null,
    };
}

export async function handleGenerateTOTP(
    payload: { id: string } | null | undefined,
    vault: VaultUtilTypes.Vault | null,
    requestOrigin: AutofillRequestOrigin,
): Promise<GenerateTOTPResponse> {
    if (!payload || typeof payload.id !== "string") {
        return { ok: false, error: "INVALID_PAYLOAD" };
    }
    if (!vault) {
        return { ok: false, error: "VAULT_NOT_UNLOCKED" };
    }
    const cred = (vault.Credentials ?? []).find(
        (c) => c.ID === payload.id && isAutofillCandidate(c),
    );
    if (!cred) return { ok: false, error: "NOT_FOUND" };
    const originCheck = credentialMatchesRequestOrigin(cred, requestOrigin);
    if (!originCheck.ok) {
        return { ok: false, error: originCheck.error };
    }
    if (!cred.TOTP || !cred.TOTP.Secret) {
        return { ok: false, error: "TOTP_NOT_CONFIGURED" };
    }
    try {
        const { code, timeRemaining } = calculateTOTP(cred.TOTP);
        return { ok: true, code, timeRemaining };
    } catch (err) {
        return {
            ok: false,
            error: err instanceof Error ? err.message : "TOTP_FAILED",
        };
    }
}

function credentialMatchesRequestOrigin(
    cred: VaultUtilTypes.Credential,
    requestOrigin: AutofillRequestOrigin,
): { ok: true } | { ok: false; error: string } {
    const hasVerifiedUrl = getCredentialUrlRules(cred).some(
        isCredentialUrlRuleValid,
    );
    if (!hasVerifiedUrl) {
        return { ok: false, error: "CREDENTIAL_ORIGIN_UNVERIFIED" };
    }
    if (credentialMatchesPageUrl(cred, requestOrigin.url)) {
        return { ok: true };
    }
    return { ok: false, error: "ORIGIN_MISMATCH" };
}

/**
 * Stash a save-prompt in session storage and surface a UI cue. The
 * content script mounts a persistent in-page save panel; the toolbar
 * badge and popup `GetPendingSavePrompt` poll are fallbacks when the
 * user navigates away before acting.
 */
export async function handleSaveCredentialPrompt(
    payload: SaveCredentialPromptRequest | null | undefined,
    sender: chrome.runtime.MessageSender,
): Promise<{ ok: boolean; error?: string }> {
    const tabId = sender.tab?.id;
    if (tabId == null) return { ok: false, error: "TAB_UNAVAILABLE" };
    if (
        !payload ||
        typeof payload.host !== "string" ||
        typeof payload.url !== "string" ||
        typeof payload.password !== "string"
    ) {
        return { ok: false, error: "INVALID_PAYLOAD" };
    }
    if (payload.kind === "passkey" && !payload.passkey) {
        return { ok: false, error: "PASSKEY_DATA_REQUIRED" };
    }
    if (payload.kind !== "passkey" && !payload.password) {
        return { ok: false, error: "EMPTY_PASSWORD" };
    }

    const prompt: PendingSavePrompt = {
        kind: payload.kind ?? "login",
        host: payload.host,
        url: payload.url,
        username: payload.username ?? "",
        password: payload.password,
        passkey: payload.passkey,
        tabId,
        stashedAt: Date.now(),
    };

    await updatePendingSaves((pending) => [
        ...pending.filter((other) => other.tabId !== tabId),
        prompt,
    ]);
    return { ok: true };
}

/**
 * A page gets only the prompt its own tab stashed, whatever host the tab is on
 * now. The popup gets the newest from any tab, which may have closed since.
 */
export async function handleGetPendingSavePrompt(
    sender: chrome.runtime.MessageSender,
): Promise<{
    ok: true;
    prompt: PendingSavePrompt | null;
}> {
    const pending = await updatePendingSaves();
    const prompt = sender.url?.startsWith(chrome.runtime.getURL("/popup.html"))
        ? pending.at(-1)
        : pending.find(({ tabId }) => tabId === sender.tab?.id);
    return { ok: true, prompt: prompt ?? null };
}

export async function handleConsumePendingSavePrompt(
    payload: { tabId?: number },
    sender: chrome.runtime.MessageSender,
): Promise<{
    ok: true;
}> {
    // The in-page panel sends no tabId. Its prompt is its own tab's.
    const tabId = payload.tabId ?? sender.tab?.id;
    await updatePendingSaves((pending) =>
        pending.filter((prompt) => prompt.tabId !== tabId),
    );
    return { ok: true };
}

/**
 * Drops expired prompts, applies any change, and returns the prompts left,
 * oldest first. The lock keeps an update from overwriting another tab's or
 * restoring prompts that locking the vault cleared.
 */
function updatePendingSaves(
    change?: (pending: PendingSavePrompt[]) => PendingSavePrompt[],
): Promise<PendingSavePrompt[]> {
    return navigator.locks.request(PENDING_SAVE_KEY, async () => {
        const data = await chrome.storage.session.get([PENDING_SAVE_KEY]);
        const stored = (data[PENDING_SAVE_KEY] ?? []) as PendingSavePrompt[];
        const fresh = stored.filter(
            ({ stashedAt }) => Date.now() - stashedAt <= PENDING_SAVE_TTL_MS,
        );
        if (!change && fresh.length === stored.length) return fresh;

        const pending = change?.(fresh) ?? fresh;
        await chrome.storage.session.set({ [PENDING_SAVE_KEY]: pending });
        try {
            await chrome.action.setBadgeText({
                text: pending.length ? SAVE_BADGE : "",
            });
            await chrome.action.setBadgeBackgroundColor({ color: "#22c55e" });
        } catch (err) {
            console.debug("[SW] setBadge failed", err);
        }
        return pending;
    });
}

export async function handleOpenPopup(): Promise<{
    ok: boolean;
    error?: string;
}> {
    try {
        await chrome.action.openPopup();
        return { ok: true };
    } catch (err) {
        return {
            ok: false,
            error: err instanceof Error ? err.message : "OPEN_POPUP_FAILED",
        };
    }
}
