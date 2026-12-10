import zxcvbn from "zxcvbn";

export * from "./password-policy";

// zxcvbn gets much slower with length and freezes the app on long passphrases.
const MAX_SCORED_LENGTH = 72;

export function scorePassword(password: string) {
    if (password.length === 0) {
        return null;
    }
    return zxcvbn(password.slice(0, MAX_SCORED_LENGTH));
}
