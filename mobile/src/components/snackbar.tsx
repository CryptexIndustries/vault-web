import {
    useCallback,
    useEffect,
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
    id: number;
    message: string;
    action?: FeedbackAction;
};

// The app shows one message at a time. SnackbarHost draws it inside the
// topmost open dialog, because dialogs are native windows above the screen.
let message: (SnackbarMessage & { owner: object }) | null = null;
let nextId = 0;
let expiry: ReturnType<typeof setTimeout> | undefined;
const layers: object[] = [];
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
    clearTimeout(expiry);
    const entry = { id: ++nextId, message: text, action, owner };
    message = entry;
    notify();
    // Android's live region handles its announcement. iOS needs an explicit one.
    if (Platform.OS === "ios") AccessibilityInfo.announceForAccessibility(text);
    if (action) return;
    const schedule = (duration: number) => {
        if (message === entry)
            expiry = setTimeout(
                () => dismissSnackbar(owner),
                Math.max(8000, duration),
            );
    };
    if (AccessibilityInfo.getRecommendedTimeoutMillis) {
        void AccessibilityInfo.getRecommendedTimeoutMillis(8000).then(
            schedule,
            () => schedule(8000),
        );
    } else schedule(8000);
}

/** Clears the message, or only the one `owner` showed. */
export function dismissSnackbar(owner?: object) {
    if (!message || (owner && message.owner !== owner)) return;
    clearTimeout(expiry);
    message = null;
    notify();
}

/** Registers an open dialog; true while it is the topmost one. */
export function useSnackbarLayer(open: boolean) {
    const [layer] = useState(() => ({}));
    useEffect(() => {
        if (!open) return;
        layers.push(layer);
        notify();
        return () => {
            layers.splice(layers.indexOf(layer), 1);
            notify();
        };
    }, [open, layer]);
    return useSyncExternalStore(subscribe, () => layers.at(-1) === layer);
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

/**
 * Draws the app's message. The screen's host steps aside while a dialog is
 * open, and the topmost dialog draws it instead.
 */
export function SnackbarHost({ inDialog = false }: { inDialog?: boolean }) {
    const insets = useSafeAreaInsets();
    const keyboard = useKeyboardHeight();
    const entry = useSyncExternalStore(subscribe, () => message);
    const covered = useSyncExternalStore(subscribe, () => layers.length > 0);
    const bars = useSyncExternalStore(subscribe, () => floors);
    const { height: windowHeight } = useWindowDimensions();
    const [height, setHeight] = useState(0);
    const dismiss = useCallback(() => {
        if (message === entry) dismissSnackbar();
    }, [entry]);
    if (!inDialog && covered) return null;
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
            edges={
                inDialog
                    ? { bottom: 12, left: 18, right: 18 }
                    : {
                          // A short window gets the message over the bar
                          // rather than off the top of the screen.
                          bottom: Math.min(
                              clear + 12,
                              windowHeight - insets.top - height - 12,
                          ),
                          left: left + 18,
                          right: insets.right + 18,
                      }
            }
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
    feedback: SnackbarMessage | null;
    onDismiss: () => void;
    onLayout: (event: LayoutChangeEvent) => void;
    edges: { bottom: number; left: number; right: number };
}) {
    const { t } = useLingui();
    if (!feedback) return null;
    return (
        <View
            testID="snackbar"
            pointerEvents="box-none"
            onLayout={onLayout}
            style={{ position: "absolute", ...edges, zIndex: 2 }}
        >
            <View
                style={{
                    width: "100%",
                    maxWidth: layout.contentMaxWidth,
                    alignSelf: "center",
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
                    {feedback.action ? (
                        <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={feedback.action.label}
                            onPress={() => {
                                const action = feedback.action!;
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
                                {feedback.action.label}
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
