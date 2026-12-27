import * as React from "react";
import * as ContextMenuPrimitive from "@radix-ui/react-context-menu";
import { MoreHorizontal } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

// Not modal, so right-clicking another row moves the menu there in one step.
const ContextMenu = (
    props: React.ComponentPropsWithoutRef<typeof ContextMenuPrimitive.Root>,
) => <ContextMenuPrimitive.Root modal={false} {...props} />;

const ContextMenuTrigger = (
    props: React.ComponentPropsWithoutRef<typeof ContextMenuPrimitive.Trigger>,
) => {
    const press = React.useRef({ x: 0, y: 0, menuWasOpen: false });
    const isOpen = (element: HTMLElement) => element.dataset.state === "open";
    // Without this, releasing a long press clicks the row and closes the menu.
    const ignoreLongPressRelease = (
        event: React.SyntheticEvent<HTMLElement>,
    ) => {
        if (isOpen(event.currentTarget) && !press.current.menuWasOpen) {
            event.preventDefault();
            event.stopPropagation();
        }
    };
    return (
        <ContextMenuPrimitive.Trigger
            {...props}
            onPointerDownCapture={(event) => {
                press.current = {
                    x: event.clientX,
                    y: event.clientY,
                    menuWasOpen: isOpen(event.currentTarget),
                };
            }}
            // Radix ends a long press on any movement. Allow a shaky finger.
            onPointerMove={(event) => {
                const { x, y } = press.current;
                if (Math.hypot(event.clientX - x, event.clientY - y) <= 10) {
                    event.preventDefault();
                }
            }}
            onTouchEnd={ignoreLongPressRelease}
            onClickCapture={ignoreLongPressRelease}
            // A press on ContextMenuButton has just closed the open menu. The
            // detail is 0 when the click came from the keyboard.
            onContextMenu={(event) => {
                if (
                    press.current.menuWasOpen &&
                    !event.isTrusted &&
                    event.detail > 0
                ) {
                    event.preventDefault();
                }
            }}
        />
    );
};

/** A "..." button that opens the context menu of the row it sits in. */
const ContextMenuButton = ({
    icon: Icon = MoreHorizontal,
    ...props
}: {
    "aria-label": string;
    className: string;
    disabled?: boolean;
    icon?: React.ElementType;
}) => (
    <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-haspopup="menu"
        onClick={(event) => {
            event.stopPropagation();
            const { left, bottom } =
                event.currentTarget.getBoundingClientRect();
            event.currentTarget.dispatchEvent(
                new MouseEvent("contextmenu", {
                    bubbles: true,
                    cancelable: true,
                    clientX: left,
                    clientY: bottom,
                    detail: event.detail,
                }),
            );
        }}
        onKeyDown={(event) => {
            // Enter and Space belong to the button, not to the row's shortcuts.
            if (event.key === "Enter" || event.key === " ") {
                event.stopPropagation();
            } else if (event.key === "ArrowDown") {
                event.preventDefault();
                event.currentTarget.click();
            }
        }}
        {...props}
    >
        <Icon className="h-4 w-4" />
    </Button>
);

const VIM_KEYS: Record<string, string> = {
    j: "ArrowDown",
    k: "ArrowUp",
    h: "Escape",
};

const ContextMenuContent = ({
    className,
    ...props
}: React.ComponentPropsWithoutRef<typeof ContextMenuPrimitive.Content>) => (
    <ContextMenuPrimitive.Portal>
        <ContextMenuPrimitive.Content
            className={cn(
                "z-50 min-w-[8rem] overflow-y-auto overflow-x-hidden rounded-md border bg-popover p-1 text-popover-foreground shadow-md max-h-[var(--radix-context-menu-content-available-height)] data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 origin-[--radix-context-menu-content-transform-origin]",
                className,
            )}
            // Keys still arrive while the menu fades out.
            onKeyDownCapture={(event) => {
                if (event.currentTarget.dataset.state !== "open") {
                    event.preventDefault();
                    event.stopPropagation();
                }
            }}
            onKeyDown={(event) => {
                // Typing in the menu must not trigger the page's shortcuts.
                event.stopPropagation();
                if (event.ctrlKey || event.metaKey || event.altKey) return;
                const letter = event.key.toLowerCase();
                const vimKey = VIM_KEYS[letter];
                if (vimKey) {
                    event.preventDefault();
                    event.target.dispatchEvent(
                        new KeyboardEvent("keydown", {
                            key: vimKey,
                            bubbles: true,
                            cancelable: true,
                        }),
                    );
                    return;
                }
                const item = event.currentTarget.querySelector<HTMLElement>(
                    `[aria-keyshortcuts="${CSS.escape(letter)}"]:not([data-disabled])`,
                );
                if (!item || event.repeat) return;
                event.preventDefault();
                item.click();
            }}
            {...props}
        />
    </ContextMenuPrimitive.Portal>
);

const ContextMenuItem = ({
    className,
    children,
    shortcut,
    ...props
}: React.ComponentPropsWithoutRef<typeof ContextMenuPrimitive.Item> & {
    /** The letter that picks this item while the menu is open. Not h, j or k. */
    shortcut: string;
}) => (
    <ContextMenuPrimitive.Item
        className={cn(
            "relative flex cursor-default select-none items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-none transition-colors focus:bg-accent focus:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&>svg]:size-4 [&>svg]:shrink-0",
            className,
        )}
        aria-keyshortcuts={shortcut}
        {...props}
    >
        {children}
        <kbd
            aria-hidden="true"
            className="ml-auto pl-4 font-mono text-xs opacity-80 [@media(pointer:coarse)]:hidden"
        >
            {shortcut}
        </kbd>
    </ContextMenuPrimitive.Item>
);

const ContextMenuSeparator = () => (
    <ContextMenuPrimitive.Separator className="-mx-1 my-1 h-px bg-muted" />
);

export {
    ContextMenu,
    ContextMenuTrigger,
    ContextMenuButton,
    ContextMenuContent,
    ContextMenuItem,
    ContextMenuSeparator,
};
