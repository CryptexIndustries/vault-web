import { View } from "react-native";
import { CircleAlert, CircleCheck } from "lucide-react-native";

import {
    UnlockedButton,
    UnlockedText,
} from "@/components/unlocked/unlocked-ui";
import { colors } from "@/theme";

export function LinkOutcome({
    tone,
    title,
    description,
}: {
    tone: "success" | "error";
    title: string;
    description: string;
}) {
    const OutcomeIcon = tone === "success" ? CircleCheck : CircleAlert;
    return (
        <View
            accessible
            accessibilityLiveRegion="polite"
            className="items-center gap-3 pt-4"
        >
            <OutcomeIcon
                size={60}
                color={tone === "success" ? colors.success : colors.primary}
                strokeWidth={0.8}
            />
            <UnlockedText
                style={{
                    fontSize: 22,
                    fontWeight: "500",
                    letterSpacing: -0.5,
                    textAlign: "center",
                }}
            >
                {title}
            </UnlockedText>
            <UnlockedText className="text-center text-[13px] leading-5 text-muted-foreground">
                {description}
            </UnlockedText>
        </View>
    );
}

export function LinkResult({
    title,
    description,
    rows,
    actionLabel,
    onAction,
}: {
    title: string;
    description: string;
    rows: { label: string; value: string }[];
    actionLabel: string;
    onAction: () => void;
}) {
    return (
        <View className="gap-6">
            <LinkOutcome
                tone="success"
                title={title}
                description={description}
            />
            <View className="border-t border-border">
                {rows.map((row) => (
                    <View
                        key={row.label}
                        className="min-h-[52px] flex-row items-center justify-between gap-5 border-b border-border"
                    >
                        <UnlockedText className="text-[13px] text-muted-foreground">
                            {row.label}
                        </UnlockedText>
                        <UnlockedText className="max-w-[60%] text-right text-[13px] text-foreground">
                            {row.value}
                        </UnlockedText>
                    </View>
                ))}
            </View>
            <UnlockedButton onPress={onAction}>{actionLabel}</UnlockedButton>
        </View>
    );
}
