import { Linking } from "react-native";
import { t } from "@lingui/core/macro";

import { normalizeCredentialUrl } from "@cryptex-industries/vault-core/credential-url";
import { useUnlockedConfirmation } from "@/components/unlocked/confirmation-sheet";
import { useUnlockedSnackbar } from "@/components/unlocked/unlocked-snackbar";

/**
 * Normalize credential URL, warn about leaving the app, then open externally.
 */
export function useOpenCredentialUrl() {
    const confirm = useUnlockedConfirmation();
    const showSnackbar = useUnlockedSnackbar();
    return (rawUrl?: string | null) => {
        const urlString = normalizeCredentialUrl(rawUrl);
        if (!urlString) {
            showSnackbar(t`Credential URL is invalid.`);
            return;
        }

        confirm({
            title: t`Open external site`,
            description: t`You are about to visit "${urlString}"`,
            cancelLabel: t`Cancel`,
            confirmLabel: t`Open URL`,
            destructive: false,
            onConfirm: () => {
                void Linking.openURL(urlString).catch(() => {
                    showSnackbar(t`Could not open this URL.`);
                });
            },
        });
    };
}
