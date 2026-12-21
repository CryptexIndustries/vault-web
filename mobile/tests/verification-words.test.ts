import { describe, expect, it } from "@jest/globals";
import {
    acceptSuggestion,
    readVerificationWords,
} from "@/utils/verification-words";

const phrase =
    "task garlic sphere impact add reflect protect alien milk please daring pluck";

describe("verification words", () => {
    it("reads a full phrase however it was typed or pasted", () => {
        const numbered = phrase
            .split(" ")
            .map((word, index) => `${index + 1}. ${word}`)
            .join("\n");
        for (const text of [`  ${phrase.toUpperCase()} `, numbered])
            expect(readVerificationWords(text)).toMatchObject({
                phrase,
                known: 12,
                unknown: undefined,
                complete: true,
            });
    });

    it("suggests words without flagging the one being typed", () => {
        expect(readVerificationWords("task garlic prot")).toMatchObject({
            known: 2,
            unknown: undefined,
            suggestions: ["protect"],
            complete: false,
        });
        expect(readVerificationWords("task g")).toMatchObject({
            unknown: undefined,
            suggestions: [],
        });
        expect(acceptSuggestion("task garlic prot", "protect")).toBe(
            "task garlic protect ",
        );
    });

    it("flags a word that can't be in the phrase", () => {
        expect(readVerificationWords("task garlik").unknown).toBe("garlik");
        expect(readVerificationWords("task garl sphere").unknown).toBe("garl");
    });

    it("does not accept a phrase with a word too many", () => {
        expect(readVerificationWords(`${phrase} zoo`)).toMatchObject({
            complete: false,
            tooMany: true,
        });
    });
});
