import { jest } from "@jest/globals";
import { createElement, type ReactNode } from "react";

jest.mock("expo-router", () => ({
    router: { back: jest.fn(), replace: jest.fn() },
}));
jest.mock("expo-camera", () => ({
    CameraView: "CameraView",
    useCameraPermissions: () => [{ granted: true }, jest.fn()],
}));
jest.mock("lucide-react-native", () => ({
    Check: "Check",
    ChevronDown: "ChevronDown",
    ChevronRight: "ChevronRight",
    FileKey: "FileKey",
    FileUp: "FileUp",
    Plus: "Plus",
    ScanLine: "ScanLine",
    Shield: "Shield",
    Trash2: "Trash2",
    X: "X",
}));
jest.mock("@/components/unlocked/confirmation-sheet", () => ({
    useUnlockedConfirmation: () => jest.fn(),
}));
jest.mock("@/components/unlocked/unlocked-ui", () => ({
    UnlockedDialogTitle: "DialogTitle",
    UnlockedTaskScreen: ({
        children,
        footer,
        ...props
    }: {
        children: ReactNode;
        footer?: ReactNode;
    }) => createElement("TaskScreen", props, children, footer),
    UnlockedText: "Text",
    UnlockedButton: "Button",
    UnlockedInput: "Input",
    UnlockedLabel: "Label",
}));
jest.mock("@/components/ui/dialog", () => ({
    Dialog: ({ open, children }: { open: boolean; children: ReactNode }) =>
        open ? createElement("Dialog", {}, children) : null,
    DialogDescription: "DialogDescription",
    DialogFooter: "DialogFooter",
    DialogHeader: "DialogHeader",
}));
jest.mock("@/components/ui/switch", () => ({ Switch: "Switch" }));
jest.mock("@/components/ui/separator", () => ({ Separator: "Separator" }));
jest.mock("@/components/icon-button", () => ({ IconButton: "IconButton" }));
jest.mock("@/components/inline-notice", () => ({ InlineNotice: "Notice" }));
jest.mock("@/components/vault/password-strength-meter", () => ({
    PasswordStrengthMeter: "Strength",
}));
jest.mock("@/components/vault/password-generator", () => ({
    PasswordGeneratorDialog: () => null,
}));
jest.mock("@/components/vault/totp-field", () => ({ TotpField: "TotpField" }));
