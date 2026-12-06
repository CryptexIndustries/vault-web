import { dismissSnackbar, showSnackbar } from "@/components/snackbar";
import { isVaultUnlockedAtom, vaultStore } from "@/utils/atoms";
import { vaultLockStateAtom } from "@/utils/vault-lock";

// A result that arrives after the vault locks must not show over the lock screen.
const show = (message: string) => {
    if (
        vaultStore.get(isVaultUnlockedAtom) &&
        vaultStore.get(vaultLockStateAtom) === "idle"
    )
        showSnackbar(message);
};
const clear = () => dismissSnackbar();

/**
 * Shows a short notice in the app's snackbar. It lives above the screens, so
 * a notice survives navigating, e.g. "Connected" on the agent page.
 */
export function useUnlockedSnackbar() {
    return show;
}

/** Clears the notice, for screens it must not cover, like an approval prompt. */
export function useClearUnlockedSnackbar() {
    return clear;
}
