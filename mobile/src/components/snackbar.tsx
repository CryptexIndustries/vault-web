import {
    useCallback,
    useEffect,
    useLayoutEffect,
    useRef,
    useState,
    useSyncExternalStore,
} from "react";
import {
    AccessibilityInfo,
    Keyboard,
    type LayoutChangeEvent,
    Platform,
    Pressable,
    ScrollView,
    useWindowDimensions,
    View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useFocusEffect } from "expo-router";
import { X } from "lucide-react-native";
import { useLingui } from "@lingui/react/macro";

import { UnlockedText as Text } from "@/components/unlocked/unlocked-ui";
import { colors, layout } from "@/theme";

export type FeedbackAction = {
    label: string;
    onPress: () => void | Promise<void>;
};

type SnackbarMessage = {
    owner: object;
    shown: boolean;
    message: string;
    action?: FeedbackAction;
};

// Dialogs are native windows. Each needs its own message above the screen.
type Layer = { message: SnackbarMessage | null };
const screen: Layer = { message: null };
const layers = [screen];
const currentLayer = () => layers[layers.length - 1];
let floors: { height: number; left: number; underKeyboard: boolean }[] = [];
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
};
const notify = () => listeners.forEach((listener) => listener());
const appOwner = {};

export function showSnackbar(
    text: string,
    action?: FeedbackAction,
    owner: object = appOwner,
) {
    currentLayer().message = { message: text, action, owner, shown: false };
    notify();
}

/** Background results wait until the screen is visible. */
export function showBackgroundSnackbar(text: string) {
    screen.message = { message: text, owner: appOwner, shown: false };
    notify();
}

export function dismissSnackbar(owner?: object) {
    for (const layer of layers) {
        if (!owner || layer.message?.owner === owner) layer.message = null;
    }
    notify();
}

/** Registers an open dialog; true while it is the topmost one. */
export function useSnackbarLayer(open: boolean) {
    const [layer] = useState<Layer>(() => ({ message: null }));
    useLayoutEffect(() => {
        if (!open) return;
        const previous = currentLayer();
        if (previous.message?.shown && !previous.message.action)
            previous.message = null;
        layers.push(layer);
        notify();
        return () => {
            layers.splice(layers.indexOf(layer), 1);
            // A sheet may close in the same update that sends its result.
            if (layer.message && !layer.message.shown)
                currentLayer().message = layer.message;
            layer.message = null;
            notify();
        };
    }, [open, layer]);
    return useSyncExternalStore(subscribe, () => currentLayer() === layer);
}

/**
 * Keeps the message above a bar at the bottom of the focused screen. `height`
 * leaves out the safe area, and `left` is the width of a side rail. The
 * keyboard covers an `underKeyboard` bar instead of lifting it. Uses a focus
 * effect because useIsFocused would re-render the whole screen on tab changes.
 */
export function useSnackbarFloor(
    height: number,
    { underKeyboard = false, left = 0 } = {},
) {
    useFocusEffect(
        useCallback(() => {
            const floor = { height, left, underKeyboard };
            floors = [...floors, floor];
            notify();
            return () => {
                floors = floors.filter((other) => other !== floor);
                notify();
            };
        }, [height, left, underKeyboard]),
    );
}

/** Feedback belongs to one account/sheet lifetime. Actions remain until dismissed. */
export function useSnackbar(scope: string | number, active = true) {
    const [owner] = useState(() => ({}));
    const mounted = useRef(true);
    const lifetime = useRef({ scope, active, revision: 0 });
    if (lifetime.current.scope !== scope || lifetime.current.active !== active)
        lifetime.current = {
            scope,
            active,
            revision: lifetime.current.revision + 1,
        };
    const revision = lifetime.current.revision;
    const dismiss = useCallback(() => dismissSnackbar(owner), [owner]);
    const show = useCallback(
        (text: string, action?: FeedbackAction) => {
            if (
                mounted.current &&
                active &&
                lifetime.current.revision === revision
            )
                showSnackbar(text, action, owner);
        },
        [active, revision, owner],
    );
    useEffect(dismiss, [scope, active, dismiss]);
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
            dismissSnackbar(owner);
        };
    }, [owner]);
    return { show, dismiss };
}

/** Shows feedback inline in dialogs and above the bottom bars on screens. */
export function SnackbarHost({ inDialog = false }: { inDialog?: boolean }) {
    const insets = useSafeAreaInsets();
    const keyboard = useKeyboardHeight();
    const layer = useSyncExternalStore(subscribe, currentLayer);
    const entry = useSyncExternalStore(subscribe, () =>
        inDialog === (layer !== screen) ? layer.message : null,
    );
    const bars = useSyncExternalStore(subscribe, () => floors);
    const { height: windowHeight } = useWindowDimensions();
    const [height, setHeight] = useState(0);
    const dismiss = useCallback(() => {
        if (!entry || layer.message !== entry) return;
        layer.message = null;
        notify();
    }, [entry, layer]);

    useEffect(() => {
        if (!entry) return;
        if (!entry.shown && Platform.OS === "ios")
            AccessibilityInfo.announceForAccessibility(entry.message);
        entry.shown = true;
        if (entry.action) return;
        let expiry: ReturnType<typeof setTimeout> | undefined;
        let active = true;
        const schedule = (duration: number) => {
            if (active) expiry = setTimeout(dismiss, Math.max(8000, duration));
        };
        if (AccessibilityInfo.getRecommendedTimeoutMillis) {
            void AccessibilityInfo.getRecommendedTimeoutMillis(8000).then(
                schedule,
                () => schedule(8000),
            );
        } else schedule(8000);
        return () => {
            active = false;
            clearTimeout(expiry);
        };
    }, [entry, dismiss]);

    if (!entry) return null;
    if (inDialog)
        return (
            <ScrollView
                style={{
                    zIndex: 2,
                    backgroundColor: colors.background,
                    maxHeight: windowHeight / 4,
                    flexGrow: 0,
                    flexShrink: 0,
                }}
                keyboardShouldPersistTaps="handled"
            >
                <Snackbar feedback={entry} onDismiss={dismiss} />
            </ScrollView>
        );
    // Bars on screen at once stack, like a form's buttons above a tab bar.
    let underKeyboard = insets.bottom;
    let aboveKeyboard = 0;
    let left = insets.left;
    for (const bar of bars) {
        if (bar.underKeyboard) underKeyboard += bar.height;
        else aboveKeyboard += bar.height;
        left = Math.max(left, bar.left);
    }
    // Android leaves the navigation bar under the keyboard out of its height.
    const keyboardTop =
        Platform.OS === "android" ? keyboard + insets.bottom : keyboard;
    const clear = Math.max(underKeyboard, keyboardTop) + aboveKeyboard;
    return (
        <Snackbar
            feedback={entry}
            onDismiss={dismiss}
            onLayout={(event) => setHeight(event.nativeEvent.layout.height)}
            edges={{
                bottom: Math.min(
                    clear + 12,
                    windowHeight - insets.top - height - 12,
                ),
                left: left + 18,
                right: insets.right + 18,
            }}
        />
    );
}

// Android only sends the "Did" events.
function useKeyboardHeight() {
    const [height, setHeight] = useState(0);
    useEffect(() => {
        const when = Platform.OS === "ios" ? "Will" : "Did";
        const show = Keyboard.addListener(`keyboard${when}Show`, (event) =>
            setHeight(event.endCoordinates.height),
        );
        const hide = Keyboard.addListener(`keyboard${when}Hide`, () =>
            setHeight(0),
        );
        return () => {
            show.remove();
            hide.remove();
        };
    }, []);
    return height;
}

function Snackbar({
    feedback,
    onDismiss,
    onLayout,
    edges,
}: {
    feedback: SnackbarMessage;
    onDismiss: () => void;
    onLayout?: (event: LayoutChangeEvent) => void;
    edges?: { bottom: number; left: number; right: number };
}) {
    const { t } = useLingui();
    const { action } = feedback;
    return (
        <View
            testID="snackbar"
            pointerEvents="box-none"
            onLayout={onLayout}
            style={
                edges
                    ? { position: "absolute", ...edges, zIndex: 2 }
                    : { paddingHorizontal: 16, paddingBottom: 8 }
            }
        >
            <View
                style={{
                    width: "100%",
                    maxWidth: layout.contentMaxWidth,
                    alignSelf: "center",
                    ...(edges && {
                        backgroundColor: colors.secondary,
                        borderColor: colors.border,
                        borderWidth: 1,
                        borderRadius: 14,
                        paddingLeft: 18,
                        paddingVertical: 10,
                        paddingRight: 6,
                        elevation: 8,
                        shadowColor: "#000",
                        shadowOffset: { width: 0, height: 3 },
                        shadowOpacity: 0.25,
                        shadowRadius: 8,
                    }),
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 8,
                }}
            >
                <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                    <Text
                        accessibilityLiveRegion="polite"
                        style={{ fontSize: 13, lineHeight: 20 }}
                    >
                        {feedback.message}
                    </Text>
                    {action ? (
                        <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={action.label}
                            onPress={() => {
                                onDismiss();
                                void action.onPress();
                            }}
                            style={{
                                minHeight: 48,
                                minWidth: 48,
                                justifyContent: "center",
                                alignSelf: "flex-start",
                                paddingRight: 12,
                            }}
                        >
                            <Text
                                style={{
                                    color: colors.primary,
                                    fontSize: 13,
                                    fontWeight: "600",
                                }}
                            >
                                {action.label}
                            </Text>
                        </Pressable>
                    ) : null}
                </View>
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t`Dismiss message`}
                    onPress={onDismiss}
                    style={{
                        minWidth: 48,
                        minHeight: 48,
                        alignItems: "center",
                        justifyContent: "center",
                    }}
                >
                    <X size={18} color={colors.muted} />
                </Pressable>
            </View>
        </View>
    );
}
