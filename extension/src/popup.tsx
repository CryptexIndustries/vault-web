import "./vault-core-runtime";

import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { useLiveQuery } from "dexie-react-hooks";
import { err, ok } from "neverthrow";
import { LoaderCircle, Link2 } from "lucide-react";

import "./popup.css";
import { type EncryptionFormGroupSchemaType } from "@cryptex-industries/vault-core/vault-utils/form-schemas";
import * as Storage from "@/app_lib/vault-utils/storage";

import { Button } from "@/components/ui/button";
import { Toaster } from "@/components/ui/sonner";
import { CryptexLogoMark } from "./components/cryptex-logo-mark";

import {
    MessageType,
    type GetPendingPasskeyAssertionResponse,
    type PendingPasskeyAssertion,
    type PendingSavePrompt,
} from "./types/sw-messaging";
import {
    decryptResponseEnvelope,
    isEncryptedEnvelope,
} from "./utils/session-utils";
import { generalLog, uiLog, vaultLog } from "./utils/ext-logging";
import PopupUnlock from "./components/popup-unlock";
import PopupSaveCredential from "./components/popup-save-credential";
import PopupPasskeyAssertion from "./components/popup-passkey-assertion";
import VaultView from "./vault-view";
import {
    createPopupEnvelope,
    getServerPublicKey,
    sendEncryptedEnvelopeToSW,
    sendEnvelope,
} from "./utils/sw-envelope-client";

const WEBSITE_URL = "https://cryptex-vault.com";

const openLinkTab = () => {
    if (typeof chrome === "undefined" || !chrome.runtime || !chrome.tabs) {
        uiLog.warn("Cannot open link tab outside the extension context");
        return;
    }
    void chrome.tabs.create({
        url: chrome.runtime.getURL("/link.html"),
    });
};

const isFullPageView =
    new URLSearchParams(window.location.search).get("view") === "tab";
document.documentElement.classList.toggle("full-page", isFullPageView);

// On every layout, Chromium tries the popup at 25px wide before its real width.
// Width media queries that flip between the two restyle the whole popup, so fix
// them at the 720px set in popup.css.
if (!isFullPageView) {
    for (const sheet of document.styleSheets) {
        // Only popup.css. Toasts keep their own narrow-screen rule.
        if (!sheet.href) continue;
        for (const rule of sheet.cssRules) {
            if (!(rule instanceof CSSMediaRule)) continue;
            const query = /\((min|max)-width:\s*(\d+)px\)/.exec(
                rule.conditionText,
            );
            if (!query) continue;
            const [, bound, px] = query;
            const matches = bound === "min" ? 720 >= +px : 720 <= +px;
            rule.media.mediaText = matches ? "all" : "not all";
        }
    }
}

const openFullPageTab = () => {
    if (typeof chrome === "undefined" || !chrome.runtime || !chrome.tabs) {
        uiLog.warn("Cannot open full-page vault outside the extension context");
        return;
    }

    void chrome.tabs.create({
        url: chrome.runtime.getURL("/popup.html?view=tab"),
    });
};

const UNLOCKED_VAULT_METADATA_KEY = "UVM";
const ACTIVE_VAULT_DB_INDEX_KEY = "AVI";

type BgState = {
    unlocked: boolean;
    metadata: { id?: number; name: string } | null;
};

type ServerPublicKey = {
    keyId: string;
    publicKeyJwk: JsonWebKey;
};

const App = () => {
    const [bg, setBg] = useState<BgState>({
        unlocked: false,
        metadata: null,
    });
    const [bgStateLoaded, setBgStateLoaded] = useState(false);
    const [bgStateFailed, setBgStateFailed] = useState(false);
    // Ignore state reads started before a lock or vault switch.
    const sessionChangeCountRef = useRef(0);
    const [serverPublicKey, setServerPublicKey] =
        useState<ServerPublicKey | null>(null);
    const [pendingSave, setPendingSave] = useState<PendingSavePrompt | null>(
        null,
    );
    const [pendingPasskey, setPendingPasskey] =
        useState<PendingPasskeyAssertion | null>(null);

    const rawVaults = useLiveQuery(() => Storage.db.vaults.toArray());
    const hasVaults = (rawVaults?.length ?? 0) > 0;
    const vaultsLoaded = rawVaults != null;

    /**
     * Requests the server's public key for encrypted messaging. Shares the
     * envelope client's cache, so the popup fetches it once.
     * @returns An error if the public key request fails, otherwise ok.
     */
    const requestServerPublicKey = useCallback(async (forceRefresh = false) => {
        const key = await getServerPublicKey(forceRefresh);
        if (!key) {
            return err("Failed to get public key");
        }

        setServerPublicKey(key);
        return ok();
    }, []);

    /**
     * Handles STALE_KEY error by refreshing the public key.
     * @returns An error if the public key refresh fails, otherwise ok.
     */
    const handleStaleKeyError = useCallback(async () => {
        generalLog.debug("Stale key handler called, refreshing public key");

        const res = await requestServerPublicKey(true);

        if (res.isErr()) {
            return err("STALE_KEY_REFRESH_FAILED: " + res.error);
        }

        return ok();
    }, [requestServerPublicKey]);

    const loadBackgroundState = useCallback(async () => {
        setBgStateFailed(false);
        const res = await requestServerPublicKey();
        if (res.isErr()) {
            generalLog.error("Failed to get server public key on popup init", {
                error: res.error,
            });
            setBgStateFailed(true);
            return;
        }

        const changesBeforeRead = sessionChangeCountRef.current;
        const state = await sendEncryptedEnvelopeToSW<BgState>(
            MessageType.GetState,
            null,
        ).catch((error: unknown) => ({
            ok: false as const,
            error: error instanceof Error ? error.message : String(error),
        }));
        // A STALE_KEY retry refreshes only the shared cache; pick the
        // new key up from there (no extra message).
        await requestServerPublicKey();
        // Without the state the popup can't tell locked from unlocked.
        if (!state.ok) {
            generalLog.error("Failed to fetch state on popup init", {
                error: state.error,
            });
            setBgStateFailed(true);
            return;
        }
        if (sessionChangeCountRef.current === changesBeforeRead) {
            setBg({
                unlocked: state.payload.unlocked,
                metadata: state.payload.metadata,
            });
        }
        setBgStateLoaded(true);
    }, [requestServerPublicKey]);

    useEffect(() => {
        void loadBackgroundState();
    }, [loadBackgroundState]);

    // The worker can lock without this page asking (idle lock, another
    // popup or tab). A full-page tab stays open, so follow the session key.
    useEffect(() => {
        const onStorageChanged = (
            changes: Record<string, chrome.storage.StorageChange>,
            areaName: string,
        ) => {
            if (areaName !== "session") return;
            const metadata = changes[UNLOCKED_VAULT_METADATA_KEY];
            const index = changes[ACTIVE_VAULT_DB_INDEX_KEY];
            const locked = metadata && !metadata.newValue;
            const switched =
                index?.oldValue != null && index.newValue !== index.oldValue;
            if (!locked && !switched) return;
            sessionChangeCountRef.current++;
            setBg({ unlocked: false, metadata: null });
            if (switched && !locked) void loadBackgroundState();
        };
        chrome.storage.onChanged.addListener(onStorageChanged);
        return () => chrome.storage.onChanged.removeListener(onStorageChanged);
    }, [loadBackgroundState]);

    useEffect(() => {
        if (!bg.unlocked) {
            setPendingSave(null);
            return;
        }
        let cancelled = false;
        (async () => {
            const [saveResult, passkeyResult] = await Promise.all([
                sendEncryptedEnvelopeToSW<{
                    ok: true;
                    prompt: PendingSavePrompt | null;
                }>(MessageType.GetPendingSavePrompt, null),
                isFullPageView
                    ? null
                    : sendEncryptedEnvelopeToSW<GetPendingPasskeyAssertionResponse>(
                          MessageType.GetPendingPasskeyAssertion,
                          null,
                      ),
            ]);
            if (cancelled) return;
            if (saveResult.ok && saveResult.payload?.ok) {
                setPendingSave(saveResult.payload.prompt);
            }
            if (passkeyResult?.ok && passkeyResult.payload?.ok) {
                setPendingPasskey(passkeyResult.payload.pending);
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [bg.unlocked]);

    const tryDecryptVault = async (
        metadata: Storage.VaultMetadata,
        formData: EncryptionFormGroupSchemaType,
        protectionPhrase?: string,
    ) => {
        const res = await _tryDecryptVault(
            metadata,
            formData,
            protectionPhrase,
        );

        const recordSuccess = () => {
            setBg({
                unlocked: true,
                metadata: {
                    id: metadata.DBIndex,
                    name: metadata.Name,
                },
            });
            vaultLog.info("Vault unlocked", { vaultId: metadata.DBIndex });
        };

        if (res.isErr()) {
            if (res.error === "STALE_KEY") {
                const pubKeyRetry = await handleStaleKeyError();
                if (pubKeyRetry.isErr()) {
                    vaultLog.error(
                        "Failed to refresh public key while unlocking",
                        { error: pubKeyRetry.error },
                    );
                    return err(
                        ("DECRYPTION_FAILED: " +
                            pubKeyRetry.error) as "DECRYPTION_FAILED",
                    );
                }

                const retryRes = await _tryDecryptVault(
                    metadata,
                    formData,
                    protectionPhrase,
                );
                if (retryRes.isErr()) {
                    vaultLog.error("Unlock retry failed", {
                        error: retryRes.error,
                    });
                    return err(
                        ("DECRYPTION_FAILED: " +
                            retryRes.error) as "DECRYPTION_FAILED",
                    );
                }

                recordSuccess();
                return ok();
            }

            return err(
                ("DECRYPTION_FAILED: " + res.error) as "DECRYPTION_FAILED",
            );
        }

        recordSuccess();
        return ok();
    };

    const _tryDecryptVault = async (
        metadata: Storage.VaultMetadata,
        formData: EncryptionFormGroupSchemaType,
        protectionPhrase?: string,
    ) => {
        if (!serverPublicKey) {
            return err("NO_PUBLIC_KEY_AVAILABLE");
        }

        const envelope = await createPopupEnvelope(
            MessageType.Unlock,
            {
                index: metadata.DBIndex,
                form: formData,
                protectionPhrase,
            },
            serverPublicKey,
        );

        const res = await sendEnvelope(envelope);

        if (isEncryptedEnvelope(res)) {
            const decryptedPayload = await decryptResponseEnvelope<
                { ok: false; error: string } | { ok: true }
            >(res, envelope.requestId);

            if (!decryptedPayload?.ok) {
                return err("ENVELOPE_FAILED_DECRYPTION");
            }

            if (!decryptedPayload.payload.ok) {
                return err(
                    "VAULT_UNLOCK_FAILED: " + decryptedPayload.payload.error,
                );
            }

            return ok();
        }

        if (res.payload?.code === "STALE_KEY") {
            return err("STALE_KEY");
        }

        return err("UNKNOWN_NON_ENCRYPTED_ENVELOPE");
    };

    const handleLock = async () => {
        const res = await _handleLock();

        const recordSuccess = () => {
            setBg({ unlocked: false, metadata: null });
            vaultLog.info("Vault locked");
        };

        if (res.isOk()) {
            recordSuccess();
            return ok();
        }

        if (res.error !== "STALE_KEY") {
            return err("LOCK_VAULT_FAILED: " + res.error);
        }

        const pubKeyRetry = await handleStaleKeyError();
        if (pubKeyRetry.isErr()) {
            vaultLog.error("Failed to refresh public key while locking", {
                error: pubKeyRetry.error,
            });
            return err("LOCK_VAULT_FAILED_STALE_KEY: " + pubKeyRetry.error);
        }

        const retryRes = await _handleLock();
        if (retryRes.isErr()) {
            vaultLog.error("Lock retry failed", { error: retryRes.error });
            return err("LOCK_VAULT_FAILED_AFTER_RETRY: " + retryRes.error);
        }

        recordSuccess();
        return ok();
    };

    const _handleLock = async () => {
        if (!serverPublicKey) {
            return err("NO_PUBLIC_KEY_AVAILABLE");
        }

        const envelope = await createPopupEnvelope(
            MessageType.Lock,
            null,
            serverPublicKey,
        );

        const res = await sendEnvelope(envelope);

        if (isEncryptedEnvelope(res)) {
            const decryptedPayload = await decryptResponseEnvelope<
                { ok: false; error: string } | { ok: true }
            >(res, envelope.requestId);

            if (!decryptedPayload?.ok) {
                return err("ENVELOPE_FAILED_DECRYPTION");
            }

            if (!decryptedPayload.payload.ok) {
                return err(
                    "VAULT_LOCK_FAILED: " + decryptedPayload.payload.error,
                );
            }

            return ok();
        }

        if (res.payload?.code === "STALE_KEY") {
            return err("STALE_KEY");
        }

        return err("UNKNOWN_NON_ENCRYPTED_ENVELOPE");
    };

    const renderBody = () => {
        if (bgStateFailed) {
            return (
                <div className="flex h-full items-center justify-center p-4">
                    <div className="flex w-full max-w-sm flex-col items-stretch gap-3 text-center">
                        <p className="text-sm text-muted-foreground">
                            Cryptex Vault couldn't reach its background service.
                        </p>
                        <Button
                            type="button"
                            size="sm"
                            onClick={() => void loadBackgroundState()}
                        >
                            Try again
                        </Button>
                    </div>
                </div>
            );
        }

        if (!vaultsLoaded || !bgStateLoaded) {
            return (
                <div className="flex h-full items-center justify-center p-4">
                    <LoaderCircle className="h-5 w-5 animate-spin text-muted-foreground" />
                </div>
            );
        }

        if (bg.unlocked && bg.metadata) {
            if (pendingPasskey) {
                return <PopupPasskeyAssertion pending={pendingPasskey} />;
            }
            if (pendingSave) {
                return (
                    <PopupSaveCredential
                        prompt={pendingSave}
                        onDone={() => setPendingSave(null)}
                    />
                );
            }
            return (
                <VaultView
                    key={bg.metadata.id}
                    vaultIndex={bg.metadata.id}
                    lockVaultFn={handleLock}
                    openFullPageFn={
                        isFullPageView ? undefined : openFullPageTab
                    }
                    serverPublicKey={serverPublicKey}
                    onStaleKeyError={handleStaleKeyError}
                />
            );
        }

        if (!hasVaults) {
            return (
                <div className="flex h-full items-center justify-center p-4">
                    <div className="flex w-full max-w-sm flex-col items-stretch gap-4 text-center">
                        <span className="mx-auto rounded-md bg-primary/15 p-2 text-primary">
                            <CryptexLogoMark className="h-5 w-5" />
                        </span>
                        <div className="space-y-1">
                            <h1 className="text-sm font-semibold">
                                No vault on this device
                            </h1>
                            <p className="text-[11px] leading-snug text-muted-foreground">
                                Create a vault on the mobile app or the web app
                                at{" "}
                                <a
                                    href={WEBSITE_URL}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="font-medium text-foreground underline underline-offset-2"
                                >
                                    cryptex-vault.com
                                </a>
                                , then link it to this extension. Linking opens
                                in a new tab.
                            </p>
                        </div>
                        <Button
                            type="button"
                            size="sm"
                            onClick={() => {
                                uiLog.info("Opening link tab from popup CTA");
                                openLinkTab();
                            }}
                        >
                            <Link2 className="mr-1 h-3.5 w-3.5" />
                            Use invitation
                        </Button>
                        <p className="text-[10px] text-muted-foreground">
                            Once the linked vault is saved, this popup will
                            switch to the unlock screen automatically.
                        </p>
                    </div>
                </div>
            );
        }

        return (
            <div className="flex h-full items-center justify-center p-4">
                <div className="w-full max-w-sm">
                    <PopupUnlock onUnlock={tryDecryptVault} />
                </div>
            </div>
        );
    };

    return (
        <div className="dark flex h-full flex-col bg-background text-foreground">
            <div className="flex-1 overflow-y-auto">{renderBody()}</div>
            <Toaster />
        </div>
    );
};

const root = createRoot(document.getElementById("root")!);
root.render(<App />);
