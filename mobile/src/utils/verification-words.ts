import { wordlist } from "@scure/bip39/wordlists/english.js";

export const VERIFICATION_WORD_COUNT = 12;
const MAX_SUGGESTIONS = 3;
const KNOWN_WORDS = new Set(wordlist);

export function readVerificationWords(text: string) {
    const words = text
        .toLowerCase()
        .split(/[^a-z]+/)
        .filter(Boolean);
    const typing = /[a-z]$/i.test(text) ? words.at(-1)! : "";
    const matches =
        typing.length > 1
            ? wordlist.filter(
                  (word) => word !== typing && word.startsWith(typing),
              )
            : [];
    const unfinished = typing.length === 1 || matches.length > 0;
    const unknown = words.find((word, index) => {
        if (unfinished && index === words.length - 1) return false;
        return !KNOWN_WORDS.has(word);
    });
    const known = words.filter((word) => KNOWN_WORDS.has(word)).length;
    return {
        phrase: words.join(" "),
        known,
        unknown,
        suggestions: matches.slice(0, MAX_SUGGESTIONS),
        complete: known === VERIFICATION_WORD_COUNT && words.length === known,
        tooMany: words.length > VERIFICATION_WORD_COUNT,
    };
}

export function acceptSuggestion(text: string, word: string): string {
    return `${text.replace(/[a-z]+$/i, "")}${word} `;
}
