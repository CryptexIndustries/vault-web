import {
    PasswordGeneratorPanel,
    type PasswordGeneratorPanelProps,
} from "@/components/ui/password-generator";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogTitle,
} from "@/components/ui/dialog";

type PopupPasswordGeneratorDialogProps = {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onPasswordSelect?: PasswordGeneratorPanelProps["onPasswordSelect"];
    settingsStore?: PasswordGeneratorPanelProps["settingsStore"];
};

/** Password generator constrained to the browser-action popup viewport. */
export function PopupPasswordGeneratorDialog({
    open,
    onOpenChange,
    onPasswordSelect,
    settingsStore,
}: PopupPasswordGeneratorDialogProps) {
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="flex max-h-[min(420px,calc(100vh-16px))] w-[calc(100vw-24px)] max-w-[500px] flex-col gap-0 overflow-hidden p-0 [&>button]:hidden">
                <DialogTitle className="sr-only">
                    Password Generator
                </DialogTitle>
                <DialogDescription className="sr-only">
                    Generate a secure password or memorable passphrase
                </DialogDescription>
                {open ? (
                    <PasswordGeneratorPanel
                        compact
                        showSuccessToasts
                        onPasswordSelect={onPasswordSelect}
                        onCancel={() => onOpenChange(false)}
                        settingsStore={settingsStore}
                    />
                ) : null}
            </DialogContent>
        </Dialog>
    );
}
