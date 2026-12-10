import { useCallback, useEffect, useState } from "react";
import {
    Cloud,
    DatabaseBackup,
    Link2,
    RadioTower,
    SquareTerminal,
    User,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import {
    Popover,
    PopoverAnchor,
    PopoverArrow,
    PopoverContent,
} from "@/components/ui/popover";

export type SubscriptionCtaVariant = "signup" | "signin" | "upgrade";

const SUBSCRIPTION_CTA_STORAGE_KEY =
    "cryptex.sidebar.subscriptionCtaDismissedAt";
const SUBSCRIPTION_CTA_COOLDOWN_MS = 14 * 24 * 60 * 60 * 1000;
const SUBSCRIPTION_CTA_DELAY_MS = 800;

const DEFAULT_ACCOUNT_BUTTON_CLASS_NAME =
    "hover:bg-sidebar-accent/70 h-9 w-full justify-start gap-2 rounded-md text-xs text-muted-foreground transition-all hover:text-foreground";

const CTA_COPY: Record<
    SubscriptionCtaVariant,
    { title: string; description: string; action: string }
> = {
    signup: {
        title: "Optional Online Services",
        description:
            "Create an account to subscribe. Your local vault works without one.",
        action: "Sign up",
    },
    signin: {
        title: "Optional Online Services",
        description: "Sign in to manage your subscription and its services.",
        action: "Sign in",
    },
    upgrade: {
        title: "Online Services",
        description:
            "Subscribe to add these services. Both devices must still be online to synchronize.",
        action: "Upgrade",
    },
};

const CTA_BENEFITS = [
    { icon: RadioTower, label: "Managed sync infrastructure" },
    { icon: DatabaseBackup, label: "Managed encrypted backups" },
    { icon: Link2, label: "One-time share links" },
    { icon: SquareTerminal, label: "Hosted SSH agent relay" },
];

interface SubscriptionCtaPopoverProps {
    enabled: boolean;
    variant: SubscriptionCtaVariant;
    isMobile?: boolean;
    buttonLabel: string;
    buttonClassName?: string;
    onAccountAction: () => void;
}

function getStorageKey(variant: SubscriptionCtaVariant): string {
    return `${SUBSCRIPTION_CTA_STORAGE_KEY}.${variant}`;
}

function hasActiveSubscriptionCtaCooldown(
    variant: SubscriptionCtaVariant,
): boolean {
    try {
        const dismissedAt = Number(
            window.localStorage.getItem(getStorageKey(variant)),
        );
        return (
            Number.isFinite(dismissedAt) &&
            Date.now() - dismissedAt < SUBSCRIPTION_CTA_COOLDOWN_MS
        );
    } catch {
        return false;
    }
}

function rememberSubscriptionCtaDismissal(variant: SubscriptionCtaVariant) {
    try {
        window.localStorage.setItem(getStorageKey(variant), String(Date.now()));
    } catch {
        // Local storage can be unavailable in private browsing or locked-down contexts.
    }
}

export function SubscriptionCtaPopover({
    enabled,
    variant,
    isMobile,
    buttonLabel,
    buttonClassName,
    onAccountAction,
}: SubscriptionCtaPopoverProps) {
    const [open, setOpen] = useState(false);
    const [isDesktopSidebarVisible, setIsDesktopSidebarVisible] =
        useState(false);

    const copy = CTA_COPY[variant];
    const canShowCta = enabled && (isMobile || isDesktopSidebarVisible);

    useEffect(() => {
        if (isMobile) {
            setIsDesktopSidebarVisible(false);
            return;
        }

        const mediaQuery = window.matchMedia("(min-width: 1024px)");
        const updateVisibility = () => {
            setIsDesktopSidebarVisible(mediaQuery.matches);
        };

        updateVisibility();
        mediaQuery.addEventListener("change", updateVisibility);

        return () => {
            mediaQuery.removeEventListener("change", updateVisibility);
        };
    }, [isMobile]);

    useEffect(() => {
        setOpen(false);
    }, [variant]);

    useEffect(() => {
        if (!canShowCta) {
            setOpen(false);
            return;
        }

        if (hasActiveSubscriptionCtaCooldown(variant)) return;

        const timeoutId = window.setTimeout(() => {
            setOpen(true);
        }, SUBSCRIPTION_CTA_DELAY_MS);

        return () => {
            window.clearTimeout(timeoutId);
        };
    }, [canShowCta, variant]);

    const dismiss = useCallback(() => {
        setOpen(false);
        rememberSubscriptionCtaDismissal(variant);
    }, [variant]);

    const handleOpenChange = useCallback(
        (nextOpen: boolean) => {
            if (nextOpen) {
                if (!canShowCta) return;
                setOpen(true);
                return;
            }

            dismiss();
        },
        [canShowCta, dismiss],
    );

    const handleAccountAction = useCallback(() => {
        if (enabled) dismiss();
        onAccountAction();
    }, [dismiss, enabled, onAccountAction]);

    return (
        <Popover open={open} onOpenChange={handleOpenChange}>
            <PopoverAnchor asChild>
                <Button
                    variant="ghost"
                    className={
                        buttonClassName ?? DEFAULT_ACCOUNT_BUTTON_CLASS_NAME
                    }
                    onClick={handleAccountAction}
                >
                    <User className="h-3.5 w-3.5" />
                    {buttonLabel}
                </Button>
            </PopoverAnchor>
            <PopoverContent
                side={isMobile ? "top" : "right"}
                align={isMobile ? "center" : "start"}
                sideOffset={isMobile ? 0 : 8}
                collisionPadding={16}
                className="w-64 rounded-lg border-primary/30 bg-secondary shadow-2xl shadow-black/50 lg:w-72"
                onOpenAutoFocus={(event) => event.preventDefault()}
            >
                <div className="space-y-4">
                    <div className="flex gap-3">
                        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-primary/20 bg-primary/10 text-primary">
                            <Cloud className="h-5 w-5" />
                        </span>
                        <div>
                            <p className="text-sm font-semibold">
                                {copy.title}
                            </p>
                            <p className="mt-1 text-xs leading-5 text-muted-foreground">
                                {copy.description}
                            </p>
                        </div>
                    </div>
                    <ul className="space-y-2.5 border-t border-primary/20 pt-4">
                        {CTA_BENEFITS.map(({ icon: Icon, label }) => (
                            <li
                                key={label}
                                className="flex items-center gap-2.5 text-xs"
                            >
                                <Icon className="h-4 w-4 text-primary" />
                                {label}
                            </li>
                        ))}
                    </ul>
                    <div className="flex items-center gap-2">
                        <Button
                            type="button"
                            size="sm"
                            className="flex-1"
                            onClick={handleAccountAction}
                        >
                            {copy.action}
                        </Button>
                        <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="text-muted-foreground hover:bg-muted"
                            onClick={dismiss}
                        >
                            Not now
                        </Button>
                    </div>
                </div>
                <PopoverArrow asChild>
                    <div className="h-3 w-3 -translate-y-1/2 rotate-45 border-b border-r border-primary/30 bg-secondary" />
                </PopoverArrow>
            </PopoverContent>
        </Popover>
    );
}
