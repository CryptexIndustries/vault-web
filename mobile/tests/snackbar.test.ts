import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { createElement, StrictMode, useEffect } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { AccessibilityInfo, Platform } from "react-native";
import {
    SnackbarHost,
    useSnackbar,
    useSnackbarFloor,
    useSnackbarLayer,
} from "@/components/snackbar";

jest.mock("react-native", () => ({
    View: "View",
    Pressable: "Pressable",
    Platform: { OS: "android" },
    Keyboard: { addListener: () => ({ remove: () => undefined }) },
    useWindowDimensions: () => ({ height: 800 }),
    AccessibilityInfo: {
        announceForAccessibility: jest.fn(),
        getRecommendedTimeoutMillis: jest.fn(async () => 16000),
    },
}));
jest.mock("lucide-react-native", () => ({ X: "X" }));
jest.mock("expo-router", () => ({
    useFocusEffect: (effect: () => () => void) => useEffect(effect, [effect]),
}));
jest.mock("react-native-safe-area-context", () => ({
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock("@/components/unlocked/unlocked-ui", () => ({
    UnlockedText: "Text",
}));
let renderer: ReactTestRenderer | undefined;
let current!: ReturnType<typeof useSnackbar>;
let scope = "vault-a";
let active = true;
let mounts = 0;
let sheetOpen = false;
function Sheet() {
    return useSnackbarLayer(sheetOpen)
        ? createElement(SnackbarHost, { inDialog: true })
        : null;
}
function Harness() {
    useEffect(() => {
        mounts++;
    }, []);
    current = useSnackbar(scope, active);
    useSnackbarFloor(60);
    return [
        createElement(SnackbarHost, { key: "screen" }),
        createElement(Sheet, { key: "sheet" }),
    ];
}
function shown() {
    const text = renderer!.root
        .findAllByType("Text" as never)
        .find((node) => node.props.accessibilityLiveRegion);
    return text ? (text.props.children as string) : null;
}
async function render(strict = false) {
    await act(async () => {
        const tree = strict
            ? createElement(StrictMode, null, createElement(Harness))
            : createElement(Harness);
        if (renderer) renderer.update(tree);
        else
            renderer = create(
                tree,
                strict ? ({ unstable_strictMode: true } as never) : undefined,
            );
    });
}
async function advance(ms: number) {
    await act(async () => jest.advanceTimersByTime(ms));
}
function action(label: string) {
    return renderer!.root
        .findAllByType("Pressable" as never)
        .find((node) => node.props.accessibilityLabel === label)!;
}
beforeEach(() => {
    jest.useFakeTimers();
    (
        globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    scope = "vault-a";
    active = true;
    mounts = 0;
    sheetOpen = false;
    (
        globalThis as { IS_REACT_NATIVE_TEST_ENVIRONMENT?: boolean }
    ).IS_REACT_NATIVE_TEST_ENVIRONMENT = true;
    Platform.OS = "android";
    jest.mocked(
        AccessibilityInfo.getRecommendedTimeoutMillis,
    ).mockResolvedValue(16000);
});
afterEach(async () => {
    await act(async () => renderer?.unmount());
    renderer = undefined;
    jest.useRealTimers();
    delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean })
        .IS_REACT_ACT_ENVIRONMENT;
});
it("shows one message and keeps an actionable recovery until it is used or dismissed", async () => {
    const retry = jest.fn<() => void>();
    await render();
    await act(async () =>
        current.show("Could not open payment.", {
            label: "Retry",
            onPress: retry,
        }),
    );
    await advance(60000);
    expect(renderer!.root.findAllByProps({ testID: "snackbar" })).toHaveLength(
        1,
    );
    expect(
        AccessibilityInfo.getRecommendedTimeoutMillis,
    ).not.toHaveBeenCalled();
    await act(async () => action("Retry").props.onPress());
    expect(retry).toHaveBeenCalledTimes(1);
    expect(shown()).toBeNull();
});
it("uses the accessibility timeout for non-action feedback", async () => {
    await render();
    await act(async () => current.show("Billing could not be opened."));
    await advance(8000);
    expect(shown()).not.toBeNull();
    await advance(8000);
    expect(shown()).toBeNull();
});
it("clears the prior timer when replacing feedback", async () => {
    await render();
    await act(async () => current.show("First"));
    await advance(12000);
    await act(async () =>
        current.show("Second", {
            label: "Retry",
            onPress: jest.fn<() => void>(),
        }),
    );
    await advance(60000);
    expect(shown()).toBe("Second");
    expect(renderer!.root.findAllByProps({ testID: "snackbar" })).toHaveLength(
        1,
    );
});
it("has accessible dismissal and live feedback without grouping away recovery controls", async () => {
    await render();
    await act(async () =>
        current.show("Could not open payment.", {
            label: "Retry",
            onPress: jest.fn<() => void>(),
        }),
    );
    expect(
        renderer!.root
            .findAllByType("Text" as never)
            .find((node) => node.props.children === "Could not open payment.")!
            .props.accessibilityLiveRegion,
    ).toBe("polite");
    expect(action("Retry").props.accessibilityRole).toBe("button");
    await act(async () => action("Dismiss message").props.onPress());
    expect(shown()).toBeNull();
});
it("announces on iOS and leaves Android announcements to the live region", async () => {
    Platform.OS = "ios";
    await render();
    await act(async () => current.show("Could not open payment."));
    expect(AccessibilityInfo.announceForAccessibility).toHaveBeenCalledWith(
        "Could not open payment.",
    );
});
it("drops old reporters after an account or view scope changes", async () => {
    await render();
    const oldReporter = current.show;
    await act(async () => current.show("Old account"));
    scope = "vault-b";
    await render();
    await act(async () =>
        oldReporter("Late result", {
            label: "Retry",
            onPress: jest.fn<() => void>(),
        }),
    );
    expect(shown()).toBeNull();
    await act(async () => current.show("Current account"));
    expect(shown()).toBe("Current account");
});
it("drops a prior reporter after closing and reopening the same sheet", async () => {
    await render();
    const oldReporter = current.show;
    active = false;
    await render();
    active = true;
    await render();
    await act(async () => oldReporter("Old checkout"));
    expect(shown()).toBeNull();
});
it("keeps the current reporter usable after StrictMode replays effects", async () => {
    await render(true);
    expect(mounts).toBe(2);
    await act(async () => current.show("Current checkout"));
    expect(shown()).toBe("Current checkout");
});
it("cleans up expiry timers and rejects emissions after unmount", async () => {
    await render();
    const oldReporter = current.show;
    await act(async () => current.show("One"));
    await advance(0);
    const expiry = jest.spyOn(globalThis, "clearTimeout");
    await act(async () => renderer!.unmount());
    renderer = undefined;
    await advance(0);
    expect(expiry).toHaveBeenCalled();
    expiry.mockRestore();
    await act(async () => oldReporter("Late checkout"));
    await render();
    expect(shown()).toBeNull();
});
it("shows the message in the open sheet instead of under it", async () => {
    await render();
    await act(async () => current.show("Could not save."));
    const snackbar = () => renderer!.root.findByProps({ testID: "snackbar" });
    expect(snackbar().props.style.bottom).toBe(72);
    sheetOpen = true;
    await render();
    expect(
        renderer!.root.findByType(Sheet).findByProps({ testID: "snackbar" })
            .props.style.bottom,
    ).toBe(12);
    sheetOpen = false;
    await render();
    expect(snackbar().props.style.bottom).toBe(72);
});
