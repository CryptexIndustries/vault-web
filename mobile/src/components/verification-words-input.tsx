import type { RefObject } from "react";
import {
    Platform,
    Pressable,
    View,
    type TextInputInstance,
} from "react-native";
import { useLingui } from "@lingui/react/macro";

import { UnlockedInput, UnlockedText } from "@/components/unlocked/unlocked-ui";
import { VaultEntryFieldError } from "@/components/vault-entry-ui";
import {
    acceptSuggestion,
    readVerificationWords,
    VERIFICATION_WORD_COUNT,
} from "@/utils/verification-words";

export function VerificationWordsInput({
    inputRef,
    value,
    onChangeText,
    error,
}: {
    inputRef: RefObject<TextInputInstance | null>;
    value: string;
    onChangeText: (value: string) => void;
    error: string;
}) {
    const { t } = useLingui();
    const { known, unknown, suggestions } = readVerificationWords(value);
    const message =
        error ||
        (unknown &&
            t`"${unknown}" isn't one of the words. Check the spelling.`);
    return (
        <View>
            <UnlockedInput
                ref={inputRef}
                value={value}
                onChangeText={onChangeText}
                invalid={!!message}
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="off"
                spellCheck={false}
                multiline
                textAlignVertical="top"
                placeholder={t`Type or paste the words`}
                accessibilityLabel={t`The 12 words`}
                testID="link-verification-words"
                style={{
                    height: 104,
                    paddingVertical: 12,
                    lineHeight: 24,
                    fontSize: 15,
                    fontFamily: Platform.select({
                        android: "monospace",
                        ios: "Menlo",
                    }),
                }}
            />
            <VaultEntryFieldError message={message} />
            <UnlockedText className="mt-2 text-xs text-muted-foreground">
                {t`${known} of ${VERIFICATION_WORD_COUNT} words`}
            </UnlockedText>
            <View className="mt-2 min-h-[44px] flex-row gap-2">
                {suggestions.map((word) => (
                    <Pressable
                        key={word}
                        accessibilityRole="button"
                        onPress={() =>
                            onChangeText(acceptSuggestion(value, word))
                        }
                        className="min-h-[44px] justify-center rounded-md border border-border px-3 active:bg-secondary"
                    >
                        <UnlockedText className="font-mono text-[13px]">
                            {word}
                        </UnlockedText>
                    </Pressable>
                ))}
            </View>
        </View>
    );
}
