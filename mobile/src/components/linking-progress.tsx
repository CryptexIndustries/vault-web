import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Animated, Easing, View } from "react-native";
import type { MessageDescriptor } from "@lingui/core";
import { useLingui } from "@lingui/react/macro";

import { Check } from "lucide-react-native";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { colors } from "@/theme";
import { AdvancedDisclosure } from "@/components/section";
import { InvitationHeader } from "@/components/invitation-header";
import { LinkOutcome } from "@/components/link-result";
import {
    UnlockedButton,
    UnlockedText,
} from "@/components/unlocked/unlocked-ui";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import { linkFailureCopy, type LinkFailure } from "@/utils/link-failure";

export type LinkStep = {
    title: MessageDescriptor;
    detail: MessageDescriptor;
};

export type LinkActivityEntry = {
    id: number;
    elapsedSeconds: number;
    message: string;
};

function TechnicalDetails({
    activity,
    error,
}: {
    activity: LinkActivityEntry[];
    error?: string;
}) {
    const { t } = useLingui();
    return (
        <AdvancedDisclosure ruled title={t`Technical details`}>
            {error ? (
                <UnlockedText
                    selectable
                    className="font-mono text-xs leading-5 text-primary"
                >
                    {error}
                </UnlockedText>
            ) : null}
            <View>
                {activity.map((entry) => (
                    <View
                        key={entry.id}
                        className="flex-row border-b border-border py-2 last:border-b-0"
                    >
                        <UnlockedText className="mr-2 font-mono text-[11px] text-primary">
                            +{String(entry.elapsedSeconds).padStart(2, "0")}s
                        </UnlockedText>
                        <UnlockedText
                            selectable
                            className="flex-1 font-mono text-[11px] leading-[18px] text-muted-foreground"
                        >
                            {entry.message}
                        </UnlockedText>
                    </View>
                ))}
            </View>
        </AdvancedDisclosure>
    );
}

export function MovingBlocks() {
    const reducedMotion = useReducedMotion();
    const values = useRef([
        new Animated.Value(0),
        new Animated.Value(0),
        new Animated.Value(0),
    ]).current;

    useEffect(() => {
        if (reducedMotion) {
            values.forEach((value) => value.setValue(0.55));
            return;
        }
        const animation = Animated.loop(
            Animated.stagger(
                140,
                values.map((value) =>
                    Animated.sequence([
                        Animated.timing(value, {
                            toValue: 1,
                            duration: 360,
                            easing: Easing.inOut(Easing.quad),
                            useNativeDriver: true,
                        }),
                        Animated.timing(value, {
                            toValue: 0,
                            duration: 360,
                            easing: Easing.inOut(Easing.quad),
                            useNativeDriver: true,
                        }),
                    ]),
                ),
            ),
        );
        animation.start();
        return () => animation.stop();
    }, [reducedMotion, values]);

    return (
        <View
            className="flex-row gap-1"
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
        >
            {values.map((value, index) => (
                <Animated.View
                    key={index}
                    className="h-2 w-2 rounded-[2px] bg-primary"
                    style={{
                        opacity: value.interpolate({
                            inputRange: [0, 1],
                            outputRange: [0.3, 1],
                        }),
                        transform: [
                            {
                                translateX: value.interpolate({
                                    inputRange: [0, 1],
                                    outputRange: [0, 4],
                                }),
                            },
                        ],
                    }}
                />
            ))}
        </View>
    );
}

function LinkingTimelineRow({
    title,
    detail,
    index,
    current,
    last,
}: {
    title: string;
    detail: string;
    index: number;
    current: number;
    last: boolean;
}) {
    const reducedMotion = useReducedMotion();
    const complete = index < current;
    const active = index === current;
    const completion = useRef(new Animated.Value(complete ? 1 : 0)).current;
    const brightness = useRef(
        new Animated.Value(active || complete ? 1 : 0),
    ).current;

    useEffect(() => {
        const completionTarget = complete ? 1 : 0;
        const brightnessTarget = active || complete ? 1 : 0;
        if (reducedMotion) {
            completion.setValue(completionTarget);
            brightness.setValue(brightnessTarget);
            return;
        }
        const animation = Animated.parallel([
            Animated.timing(completion, {
                toValue: completionTarget,
                duration: 260,
                easing: Easing.out(Easing.cubic),
                useNativeDriver: true,
            }),
            Animated.timing(brightness, {
                toValue: brightnessTarget,
                duration: 220,
                easing: Easing.out(Easing.quad),
                useNativeDriver: true,
            }),
        ]);
        animation.start();
        return () => animation.stop();
    }, [active, brightness, complete, completion, reducedMotion]);

    return (
        <View className="min-h-[60px] flex-row">
            <View className="mr-3 items-center">
                <Animated.View
                    className={cn(
                        "h-8 w-8 items-center justify-center rounded-md border border-border bg-background",
                        active && "border-primary",
                        complete && "border-success",
                    )}
                    style={
                        active
                            ? {
                                  shadowColor: colors.primary,
                                  shadowOpacity: 0.2,
                                  shadowRadius: 8,
                                  transform: [
                                      {
                                          scale: brightness.interpolate({
                                              inputRange: [0, 1],
                                              outputRange: [0.96, 1],
                                          }),
                                      },
                                  ],
                              }
                            : undefined
                    }
                >
                    <Animated.View
                        className="absolute"
                        style={{ opacity: completion }}
                    >
                        <Icon as={Check} size={16} color={colors.success} />
                    </Animated.View>
                    <Animated.View
                        style={{
                            opacity: complete
                                ? completion.interpolate({
                                      inputRange: [0, 1],
                                      outputRange: [1, 0],
                                  })
                                : 1,
                        }}
                    >
                        <UnlockedText
                            className={cn(
                                "text-xs text-muted-foreground",
                                active && "text-primary",
                            )}
                        >
                            {index + 1}
                        </UnlockedText>
                    </Animated.View>
                </Animated.View>
                {!last ? (
                    <View className="relative w-px flex-1 overflow-hidden bg-border">
                        <Animated.View
                            className="absolute inset-0 bg-primary"
                            style={{
                                opacity: completion,
                                transformOrigin: "top",
                                transform: [{ scaleY: completion }],
                            }}
                        />
                    </View>
                ) : null}
            </View>
            <Animated.View
                className="flex-1 pb-4 pt-1.5"
                style={{
                    opacity: brightness.interpolate({
                        inputRange: [0, 1],
                        outputRange: [0.58, 1],
                    }),
                }}
            >
                <UnlockedText
                    className={cn("text-sm", active && "font-semibold")}
                >
                    {title}
                </UnlockedText>
                {active ? (
                    <UnlockedText
                        className="mt-1 text-xs leading-[18px] text-muted-foreground"
                        style={{ fontVariant: ["tabular-nums"] }}
                    >
                        {detail}
                    </UnlockedText>
                ) : null}
            </Animated.View>
        </View>
    );
}

/** Whole seconds until deadline (epoch ms), updated every second. */
function useSecondsLeft(deadline: number | null): number | null {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        if (deadline === null) return;
        setNow(Date.now());
        const timer = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(timer);
    }, [deadline]);
    if (deadline === null) return null;
    return Math.max(0, Math.ceil((deadline - now) / 1000));
}

export function LinkingProgress({
    steps,
    current,
    deadline = null,
    activity,
    onCancel,
}: {
    steps: LinkStep[];
    current: number;
    /** When the current wait gives up (epoch ms); shown as a countdown. */
    deadline?: number | null;
    activity: LinkActivityEntry[];
    onCancel?: () => void;
}) {
    const { t } = useLingui();
    const secondsLeft = useSecondsLeft(deadline);
    const announcement = t(steps[current].title);
    useEffect(() => {
        AccessibilityInfo.announceForAccessibility(announcement);
    }, [announcement]);
    const withCountdown = (detail: string) => {
        if (secondsLeft === null) return detail;
        const time = `${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, "0")}`;
        return t({
            message: `${detail} ${time} left`,
            comment:
                "detail is a full sentence about the current step; time is a countdown in minutes:seconds",
        });
    };
    return (
        <View className="gap-6">
            <InvitationHeader title={t`Linking`}>
                {t`Keep Cryptex Vault open on both devices.`}
            </InvitationHeader>
            <View>
                {steps.map((step, index) => (
                    <LinkingTimelineRow
                        key={step.title.id}
                        title={t(step.title)}
                        detail={withCountdown(t(step.detail))}
                        index={index}
                        current={current}
                        last={index === steps.length - 1}
                    />
                ))}
            </View>
            <TechnicalDetails activity={activity} />
            {onCancel ? (
                <UnlockedButton variant="secondary" onPress={onCancel}>
                    {t`Cancel linking`}
                </UnlockedButton>
            ) : null}
        </View>
    );
}

export function LinkingFailure({
    failure,
    outcome,
    note,
    actionLabel,
    onAction,
    secondaryLabel,
    onSecondary,
    activity,
}: {
    failure: LinkFailure;
    outcome?: string;
    note?: string;
    actionLabel: string;
    onAction: () => void;
    secondaryLabel?: string;
    onSecondary: () => void;
    activity: LinkActivityEntry[];
}) {
    const copy = linkFailureCopy(failure.cause);
    const message = failure.message ?? copy.message;
    return (
        <View className="gap-6">
            <LinkOutcome
                tone="error"
                title={copy.title}
                description={outcome ? `${message} ${outcome}` : message}
            />
            {note ? <LinkNote>{note}</LinkNote> : null}
            <View className="gap-3">
                <UnlockedButton onPress={onAction}>
                    {actionLabel}
                </UnlockedButton>
                {secondaryLabel ? (
                    <UnlockedButton variant="outline" onPress={onSecondary}>
                        {secondaryLabel}
                    </UnlockedButton>
                ) : null}
            </View>
            <TechnicalDetails activity={activity} error={failure.technical} />
        </View>
    );
}

export function LinkNote({ children }: { children: string }) {
    return (
        <View className="border-l-2 border-muted pl-[13px]">
            <UnlockedText className="text-[13px] leading-5 text-muted-foreground">
                {children}
            </UnlockedText>
        </View>
    );
}
