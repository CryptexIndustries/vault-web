import {
    dismissSnackbar,
    showBackgroundSnackbar,
    showSnackbar,
} from "@/components/snackbar";
import { isVaultUnlockedAtom, vaultStore } from "@/utils/atoms";
import { vaultLockStateAtom } from "@/utils/vault-lock";

// A result that arrives after the vault locks must not show over the lock screen.
const show = (message: string, { background = false } = {}) => {
    if (
        vaultStore.get(isVaultUnlockedAtom) &&
        vaultStore.get(vaultLockStateAtom) === "idle"
    ) {
        if (background) showBackgroundSnackbar(message);
        else showSnackbar(message);
    }
};
const clear = () => dismissSnackbar();

export function useUnlockedSnackbar() {
    return show;
}

/** Clears the notice, for screens it must not cover, like an approval prompt. */
export function useClearUnlockedSnackbar() {
    return clear;
}
