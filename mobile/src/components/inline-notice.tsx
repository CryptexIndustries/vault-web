import * as React from "react";
import {
    ActivityIndicator,
    Pressable,
    View,
    type ViewProps,
    type ViewInstance,
} from "react-native";
import { AlertCircle, TriangleAlert } from "lucide-react-native";

import { UnlockedText as Text } from "@/components/unlocked/unlocked-ui";
import { cn } from "@/lib/utils";
import { colors } from "@/theme";
import { useScrollToNode } from "@/components/keyboard-scroll";

type InlineNoticeTone = "info" | "success" | "error" | "loading" | "warning";

type InlineNoticeProps = ViewProps & {
    tone?: InlineNoticeTone;
    title?: string;
    message: string;
    className?: string;
    autoScroll?: boolean;
    /** A way to fix the problem in place, shown under the message. */
    action?: { label: string; onPress: () => void; testID?: string };
};

function InlineNotice({
    tone = "info",
    title,
    message,
    className,
    autoScroll = false,
    action,
    ...props
}: InlineNoticeProps) {
    const noticeRef = React.useRef<ViewInstance>(null);
    const scrollToNode = useScrollToNode();
    const Icon =
        tone === "error"
            ? AlertCircle
            : tone === "warning"
              ? TriangleAlert
              : null;

    React.useEffect(() => {
        if (!autoScroll) return;
        const frame = requestAnimationFrame(() =>
            scrollToNode(noticeRef.current, 48),
        );
        return () => cancelAnimationFrame(frame);
    }, [autoScroll, message, scrollToNode]);

    return (
        <View
            ref={noticeRef}
            collapsable={false}
            accessibilityRole={Icon ? "alert" : undefined}
            accessibilityLiveRegion="polite"
            className={cn("flex-row items-start gap-2.5", className)}
            {...props}
        >
            {Icon ? (
                <Icon
                    size={19}
                    strokeWidth={1.8}
                    color={tone === "error" ? "#ff9ba8" : colors.primary}
                    accessibilityElementsHidden
                    importantForAccessibility="no"
                />
            ) : tone === "loading" ? (
                <ActivityIndicator
                    size={16}
                    color={colors.muted}
                    style={{ marginTop: 2 }}
                    importantForAccessibility="no"
                />
            ) : null}
            <View className="flex-1">
                {title ? (
                    <Text className="mb-1 font-medium text-sm">{title}</Text>
                ) : null}
                <Text
                    className={cn(
                        "text-[13px] leading-5",
                        (title || tone === "info" || tone === "loading") &&
                            "text-muted-foreground",
                    )}
                >
                    {message}
                </Text>
                {action ? (
                    <Pressable
                        testID={action.testID}
                        accessibilityRole="button"
                        onPress={action.onPress}
                        className="min-h-[48px] justify-center self-start"
                    >
                        <Text className="font-semibold text-sm text-primary">
                            {action.label}
                        </Text>
                    </Pressable>
                ) : null}
            </View>
        </View>
    );
}

export { InlineNotice };
export type { InlineNoticeProps, InlineNoticeTone };
