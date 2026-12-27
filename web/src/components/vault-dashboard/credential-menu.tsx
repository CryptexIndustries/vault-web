import type { ReactNode } from "react";
import {
    Copy,
    Edit2,
    FolderInput,
    Globe,
    Key,
    Link2,
    Shield,
    Trash2,
} from "lucide-react";

import {
    ContextMenu,
    ContextMenuContent,
    ContextMenuItem,
    ContextMenuSeparator,
    ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { normalizeCredentialUrl } from "@/utils/credential-url";

/**
 * The actions for one credential, opened by right-clicking the row in
 * `children` or by a ContextMenuButton inside it. Actions left out are hidden.
 */
export function CredentialMenu({
    children,
    url,
    onCopyUsername,
    onCopyPassword,
    onCopyTOTP,
    onCopyPublicKey,
    onOpenUrl,
    onEdit,
    onMove,
    onShare,
    onDelete,
}: {
    children: ReactNode;
    url: string;
    onCopyUsername?: () => void;
    onCopyPassword?: () => void;
    onCopyTOTP?: () => void;
    onCopyPublicKey?: () => void;
    onOpenUrl: (url: string) => void;
    onEdit: () => void;
    onMove?: () => void;
    onShare?: () => void;
    onDelete: () => void;
}) {
    const openUrl = normalizeCredentialUrl(url)
        ? () => onOpenUrl(url)
        : undefined;
    const quickActions = (
        [
            ["Copy username", "u", Copy, onCopyUsername],
            ["Copy password", "p", Key, onCopyPassword],
            ["Copy TOTP code", "t", Shield, onCopyTOTP],
            ["Copy public key", "c", Copy, onCopyPublicKey],
            ["Open website", "o", Globe, openUrl],
        ] as const
    ).filter(([, , , onSelect]) => onSelect);
    return (
        <ContextMenu>
            <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
            <ContextMenuContent className="w-52">
                {quickActions.map(([label, shortcut, Icon, onSelect]) => (
                    <ContextMenuItem
                        key={label}
                        shortcut={shortcut}
                        onSelect={onSelect}
                    >
                        <Icon />
                        {label}
                    </ContextMenuItem>
                ))}
                {quickActions.length > 0 ? <ContextMenuSeparator /> : null}
                <ContextMenuItem shortcut="e" onSelect={onEdit}>
                    <Edit2 />
                    Edit
                </ContextMenuItem>
                {onMove ? (
                    <ContextMenuItem shortcut="m" onSelect={onMove}>
                        <FolderInput />
                        Move to directory
                    </ContextMenuItem>
                ) : null}
                {onShare ? (
                    <ContextMenuItem shortcut="s" onSelect={onShare}>
                        <Link2 />
                        Share once
                    </ContextMenuItem>
                ) : null}
                <ContextMenuSeparator />
                <ContextMenuItem
                    shortcut="d"
                    className="text-destructive"
                    onSelect={onDelete}
                >
                    <Trash2 />
                    Delete
                </ContextMenuItem>
            </ContextMenuContent>
        </ContextMenu>
    );
}
