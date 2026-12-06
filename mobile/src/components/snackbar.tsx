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
    Platform,
    Pressable,
    View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { X } from "lucide-react-native";
import { useLingui } from "@lingui/react/macro";

import { UnlockedText as Text } from "@/components/unlocked/unlocked-ui";
import { colors } from "@/theme";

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
    const keyboard = useIosKeyboardHeight();
    const entry = useSyncExternalStore(subscribe, () => message);
    const covered = useSyncExternalStore(subscribe, () => layers.length > 0);
    const dismiss = useCallback(() => {
        if (message === entry) dismissSnackbar();
    }, [entry]);
    if (!inDialog && covered) return null;
    // Clear of the footer buttons on task screens, the tab bar and the keyboard.
    return (
        <Snackbar
            feedback={entry}
            onDismiss={dismiss}
            floating={!inDialog}
            bottomOffset={Math.max(insets.bottom + 90, keyboard + 12)}
        />
    );
}

// Android resizes the app for the keyboard. iOS draws it over the app.
function useIosKeyboardHeight() {
    const [height, setHeight] = useState(0);
    useEffect(() => {
        if (Platform.OS !== "ios") return;
        const show = Keyboard.addListener("keyboardWillShow", (event) =>
            setHeight(event.endCoordinates.height),
        );
        const hide = Keyboard.addListener("keyboardWillHide", () =>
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
    floating = true,
    bottomOffset = 12,
}: {
    feedback: SnackbarMessage | null;
    onDismiss: () => void;
    floating?: boolean;
    /** Distance from the bottom edge; screens without a tab bar add the safe-area inset. */
    bottomOffset?: number;
}) {
    const { t } = useLingui();
    if (!feedback) return null;
    return (
        <View
            testID="snackbar"
            pointerEvents="box-none"
            style={
                floating
                    ? {
                          position: "absolute",
                          left: 18,
                          right: 18,
                          bottom: bottomOffset,
                          zIndex: 2,
                      }
                    : { marginHorizontal: 18, marginBottom: 12 }
            }
        >
            <View
                style={{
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
