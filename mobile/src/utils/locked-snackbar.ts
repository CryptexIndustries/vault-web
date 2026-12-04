import { atom } from "jotai";

type LockedSnackbar = {
    message: string;
    /** Lifts the snackbar above controls pinned to the bottom of the screen. */
    bottomOffset?: number;
};

export const lockedSnackbarAtom = atom<LockedSnackbar | null>(null);
