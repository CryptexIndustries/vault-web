import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
    Search,
    Plus,
    Key,
    Inbox,
    Globe,
    Clock,
    CalendarPlus,
    ChevronDown,
    FolderInput,
    Fingerprint,
    ArrowDownAZ,
    ArrowDownZA,
    FileKey,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Virtuoso, type VirtuosoHandle } from "react-virtuoso";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
    Directory,
    sortDirectories,
    VaultCredential,
} from "@cryptex-industries/vault-core/vault-utils/vault";
import { cn } from "@/lib/utils";
import { ItemType } from "@cryptex-industries/vault-core/proto";
import {
    CredentialSearch,
    nameCollator,
    credentialMatchesSearch,
    parseTags,
} from "@/components/vault-dashboard/credential-search";
import { ContextMenuButton } from "@/components/ui/context-menu";
import { CredentialMenu } from "@/components/vault-dashboard/credential-menu";
import {
    DirectoryEditorDialog,
    MoveToDirectoryDialog,
} from "@/components/vault-dashboard/directory-dialogs";
import { DirectoryBar, SSH_KEYS_FILTER } from "./directory-bar";
import { getSSHKeyInfo } from "@/utils/ssh-key";

interface CredentialsListProps {
    vaultIndex: number | undefined;
    credentials: VaultCredential[];
    selectedId: string | null;
    onSelect: (credential: VaultCredential) => void;
    onAddNew: (type: ItemType) => void;
    onCopyUsername: (credential: VaultCredential) => void;
    onCopyPublicKey: (credential: VaultCredential) => void;
    onCopyPassword: (credential: VaultCredential) => void;
    onCopyTOTP: (credential: VaultCredential) => void;
    onOpenUrl: (url: string) => void;
    onEdit: (credential: VaultCredential) => void;
    onShare: (credential: VaultCredential) => void;
    onDeleteCredential: (credential: VaultCredential) => void;
    onFilteredCredentialsChange?: (credentials: VaultCredential[]) => void;
    searchFocusRequestToken?: number;
    directories: Directory[];
    credentialCounts: Record<string, number>;
    selectedDirectoryID: string;
    onSelectDirectory: (directoryID: string) => void;
    onCreateDirectory: (name: string) => Promise<string | void> | string | void;
    onRenameDirectory: (
        directoryID: string,
        name: string,
    ) => Promise<void> | void;
    onDeleteDirectory: (directoryID: string) => void;
    onMoveCredentials: (
        credentialIDs: string[],
        directoryID: string,
    ) => Promise<void> | void;
}

const MAX_VISIBLE_TAGS = 2;
const SORT_STORAGE_KEY = "cryptex-vault-credentials-sort";
const SORT_OPTIONS = [
    { value: "name-asc", label: "Name A to Z", icon: ArrowDownAZ },
    { value: "name-desc", label: "Name Z to A", icon: ArrowDownZA },
    { value: "modified-desc", label: "Recently updated", icon: Clock },
    { value: "created-desc", label: "Newest created", icon: CalendarPlus },
] as const;
type SortOption = (typeof SORT_OPTIONS)[number];

function compareCredentials(
    a: VaultCredential,
    b: VaultCredential,
    sort: SortOption["value"],
): number {
    if (sort === "name-asc" || sort === "name-desc") {
        const byName = nameCollator.compare(a.Name, b.Name);
        return (
            (sort === "name-desc" ? -byName : byName) ||
            a.ID.localeCompare(b.ID)
        );
    }

    const aDate =
        sort === "modified-desc"
            ? a.DateModifiedTimestamp || a.DateCreatedTimestamp
            : a.DateCreatedTimestamp;
    const bDate =
        sort === "modified-desc"
            ? b.DateModifiedTimestamp || b.DateCreatedTimestamp
            : b.DateCreatedTimestamp;
    return (
        bDate - aDate ||
        nameCollator.compare(a.Name, b.Name) ||
        a.ID.localeCompare(b.ID)
    );
}

function VaultEmptyState({ sshKeys }: { sshKeys: boolean }) {
    const Icon = sshKeys ? FileKey : Inbox;
    return (
        <div className="flex min-h-full items-center justify-center p-6">
            <div className="w-full max-w-sm text-center">
                <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-primary/10 text-primary">
                    <Icon className="h-7 w-7" />
                </div>
                <p className="text-lg font-semibold text-foreground">
                    {sshKeys
                        ? "There are no SSH keys yet."
                        : "There are no credentials in this directory."}
                </p>
                <p className="mx-auto mt-2 max-w-xs text-sm leading-6 text-muted-foreground">
                    {sshKeys
                        ? "Open the menu next to + and choose SSH key."
                        : "Select + to add a credential."}
                </p>
            </div>
        </div>
    );
}

function SearchEmptyState() {
    return (
        <div className="flex min-h-full items-center justify-center p-6 text-center">
            <div>
                <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-muted">
                    <Search className="h-6 w-6 text-muted-foreground" />
                </div>
                <p className="text-muted-foreground">No credentials found</p>
                <p className="mt-1 text-sm text-muted-foreground">
                    Try a different search term
                </p>
            </div>
        </div>
    );
}

function formatDate(timestamp: number): string {
    const date = new Date(timestamp);
    const now = new Date();
    const diff = now.getTime() - date.getTime();
    const days = Math.floor(diff / (1000 * 60 * 60 * 24));

    if (days === 0) return "Today";
    if (days === 1) return "Yesterday";
    if (days < 7) return `${days} days ago`;
    if (days < 30) return `${Math.floor(days / 7)} weeks ago`;
    return `${Math.floor(days / 30)} months ago`;
}

export function CredentialsList({
    vaultIndex,
    credentials,
    selectedId,
    onSelect,
    onAddNew,
    onCopyUsername,
    onCopyPublicKey,
    onCopyPassword,
    onCopyTOTP,
    onOpenUrl,
    onEdit,
    onShare,
    onDeleteCredential,
    onFilteredCredentialsChange,
    searchFocusRequestToken = 0,
    directories,
    credentialCounts,
    selectedDirectoryID,
    onSelectDirectory,
    onCreateDirectory,
    onRenameDirectory,
    onDeleteDirectory,
    onMoveCredentials,
}: CredentialsListProps) {
    const [searchQuery, setSearchQuery] = useState("");
    const [currentSort, setCurrentSort] = useState<SortOption>(SORT_OPTIONS[0]);
    const [selectedIDs, setSelectedIDs] = useState<Set<string>>(new Set());
    const [directoryEditorOpen, setDirectoryEditorOpen] = useState(false);
    const [editingDirectory, setEditingDirectory] = useState<Directory | null>(
        null,
    );
    const [moveDialogOpen, setMoveDialogOpen] = useState(false);
    const [moveTarget, setMoveTarget] = useState({
        ids: new Set<string>(),
        subject: "",
    });
    const moveSources = new Set(
        credentials
            .filter(({ ID }) => moveTarget.ids.has(ID))
            .map(({ DirectoryID }) => DirectoryID),
    );
    const virtuosoRef = useRef<VirtuosoHandle | null>(null);

    const filteredCredentials = useMemo(
        () =>
            credentials
                .filter((credential) =>
                    credentialMatchesSearch(credential, searchQuery),
                )
                .sort((a, b) => compareCredentials(a, b, currentSort.value)),
        [credentials, searchQuery, currentSort],
    );

    const hasSelection = selectedIDs.size > 0;

    useEffect(() => {
        try {
            const saved = window.localStorage.getItem(SORT_STORAGE_KEY);
            const option = SORT_OPTIONS.find(({ value }) => value === saved);
            if (option) setCurrentSort(option);
        } catch {
            // Browser storage may be unavailable.
        }
    }, []);

    const changeSort = (sort: SortOption) => {
        setCurrentSort(sort);
        try {
            window.localStorage.setItem(SORT_STORAGE_KEY, sort.value);
        } catch {
            // Sorting still works for this session if storage is unavailable.
        }
    };

    useEffect(() => {
        onFilteredCredentialsChange?.(filteredCredentials);
    }, [filteredCredentials, onFilteredCredentialsChange]);

    useEffect(() => {
        if (!selectedId) return;
        const selectedIndex = filteredCredentials.findIndex(
            (credential) => credential.ID === selectedId,
        );
        if (selectedIndex < 0) return;

        virtuosoRef.current?.scrollToIndex({
            index: selectedIndex,
            align: "center",
            behavior: "smooth",
        });
    }, [filteredCredentials, selectedId]);

    useEffect(() => {
        setSelectedIDs(new Set());
    }, [selectedDirectoryID]);

    useEffect(() => {
        setSelectedIDs((previous) => {
            if (!previous.size) return previous;
            const remaining = new Set<string>();
            for (const { ID } of credentials) {
                if (previous.has(ID)) remaining.add(ID);
            }
            return remaining.size === previous.size ? previous : remaining;
        });
    }, [credentials]);

    const toggleCredentialChecked = (credentialID: string) => {
        setSelectedIDs((previous) => {
            const next = new Set(previous);
            if (next.has(credentialID)) {
                next.delete(credentialID);
            } else {
                next.add(credentialID);
            }
            return next;
        });
    };

    useEffect(() => {
        if (!selectedId) return;

        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key !== " " && event.key !== "l") return;
            if (
                event.defaultPrevented ||
                event.ctrlKey ||
                event.metaKey ||
                event.altKey
            ) {
                return;
            }
            if (!(event.target instanceof HTMLElement)) return;
            if (
                event.target.closest(
                    'input, textarea, select, [contenteditable="true"], [role="textbox"], [role="menu"], [role="option"], [role="dialog"], [role="alertdialog"]',
                )
            ) {
                return;
            }

            if (event.key === "l") {
                const index = filteredCredentials.findIndex(
                    (credential) => credential.ID === selectedId,
                );
                if (index < 0 || event.repeat) return;
                event.preventDefault();
                const menuButton = document.querySelector<HTMLElement>(
                    `[data-credential-id="${CSS.escape(selectedId)}"] [aria-haspopup="menu"]`,
                );
                if (menuButton) menuButton.click();
                else virtuosoRef.current?.scrollIntoView({ index });
                return;
            }

            if (event.target.closest("button")) return;
            event.preventDefault();
            setSelectedIDs((previous) => {
                const next = new Set(previous);
                if (next.has(selectedId)) {
                    next.delete(selectedId);
                } else {
                    next.add(selectedId);
                }
                return next;
            });
        };

        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [filteredCredentials, selectedId]);

    const sortedDirectories = useMemo(
        () => sortDirectories(directories),
        [directories],
    );
    const openMoveDialog = (ids: Set<string>) => {
        const name =
            ids.size === 1 && credentials.find(({ ID }) => ids.has(ID))?.Name;
        setMoveTarget({
            ids,
            subject: name
                ? `"${name}"`
                : `${ids.size} credential${ids.size === 1 ? "" : "s"}`,
        });
        setMoveDialogOpen(true);
    };

    const moveCredentials = async (directoryID: string) => {
        setMoveDialogOpen(false);
        const { ids } = moveTarget;
        try {
            await onMoveCredentials([...ids], directoryID);
            setSelectedIDs(
                (previous) =>
                    new Set([...previous].filter((id) => !ids.has(id))),
            );
        } catch {
            toast.error(
                `Could not move the credential${ids.size === 1 ? "" : "s"}.`,
            );
        }
    };

    const openDirectoryEditor = (directory: Directory | null) => {
        setEditingDirectory(directory);
        setDirectoryEditorOpen(true);
    };

    return (
        <div className="flex min-w-0 flex-1 flex-col bg-background">
            <div className="border-b border-border bg-gradient-to-t from-muted/30 to-transparent px-3 pt-3 [container-type:inline-size]">
                <div className="flex items-center gap-2">
                    <CredentialSearch
                        className={
                            hasSelection
                                ? "[&_[role=listbox]]:mt-14"
                                : undefined
                        }
                        value={searchQuery}
                        onChange={setSearchQuery}
                        focusRequestToken={searchFocusRequestToken}
                        resultCount={filteredCredentials.length}
                    />
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <Button
                                variant="outline"
                                size="icon"
                                className="h-10 w-10 shrink-0 rounded-lg text-muted-foreground"
                                aria-label={`Sort credentials: ${currentSort.label}`}
                                title={`Sort by ${currentSort.label}`}
                            >
                                <currentSort.icon />
                            </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                            <DropdownMenuRadioGroup value={currentSort.value}>
                                {SORT_OPTIONS.map((option) => (
                                    <DropdownMenuRadioItem
                                        key={option.value}
                                        value={option.value}
                                        onSelect={() => changeSort(option)}
                                    >
                                        {option.label}
                                    </DropdownMenuRadioItem>
                                ))}
                            </DropdownMenuRadioGroup>
                        </DropdownMenuContent>
                    </DropdownMenu>
                    <div className="inline-flex shrink-0">
                        <Button
                            onClick={() => onAddNew(ItemType.Credentials)}
                            className="h-10 gap-1.5 rounded-l-lg rounded-r-none px-3 [@container(max-width:30rem)]:px-2"
                            size="sm"
                            aria-label="Add New"
                        >
                            <Plus />
                            <span className="[@container(max-width:20rem)]:hidden">
                                Add
                                <span className="[@container(max-width:30rem)]:hidden">
                                    {" "}
                                    New
                                </span>
                            </span>
                        </Button>
                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <Button
                                    size="sm"
                                    className="h-10 rounded-l-none rounded-r-lg border-l border-primary-foreground/25 px-2"
                                    aria-label="Choose item type"
                                >
                                    <ChevronDown />
                                </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent
                                align="end"
                                className="w-44"
                                onCloseAutoFocus={(event) =>
                                    event.preventDefault()
                                }
                            >
                                <DropdownMenuItem
                                    onSelect={() =>
                                        onAddNew(ItemType.Credentials)
                                    }
                                >
                                    <Globe />
                                    Login
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                    onSelect={() => onAddNew(ItemType.SSHKey)}
                                >
                                    <FileKey />
                                    SSH key
                                </DropdownMenuItem>
                            </DropdownMenuContent>
                        </DropdownMenu>
                    </div>
                </div>
                {hasSelection ? (
                    <div className="flex h-14 items-center gap-1">
                        <span
                            role="status"
                            className="mr-1 truncate text-sm font-semibold tabular-nums text-primary [@container(max-width:24rem)]:text-xs"
                        >
                            {selectedIDs.size} selected
                        </span>
                        <Button
                            variant="ghost"
                            size="sm"
                            className="px-2"
                            disabled={!filteredCredentials.length}
                            onClick={() =>
                                setSelectedIDs(
                                    new Set(
                                        filteredCredentials.map(({ ID }) => ID),
                                    ),
                                )
                            }
                        >
                            Select All
                        </Button>
                        <Button
                            variant="ghost"
                            size="sm"
                            className="px-2"
                            onClick={() => setSelectedIDs(new Set())}
                        >
                            Deselect All
                        </Button>
                        <Button
                            variant="secondary"
                            size="sm"
                            className="ml-auto bg-muted px-2"
                            title="Move to directory"
                            onClick={() => openMoveDialog(selectedIDs)}
                        >
                            <FolderInput />
                            <span className="[@container(max-width:21rem)]:sr-only">
                                Move
                                <span className="[@container(max-width:28rem)]:sr-only">
                                    {" "}
                                    to directory
                                </span>
                            </span>
                        </Button>
                    </div>
                ) : (
                    <DirectoryBar
                        vaultIndex={vaultIndex}
                        directories={sortedDirectories}
                        credentialCounts={credentialCounts}
                        selectedDirectoryID={selectedDirectoryID}
                        onSelect={onSelectDirectory}
                        onEdit={openDirectoryEditor}
                        onDelete={onDeleteDirectory}
                    />
                )}
            </div>

            {/* Credentials list */}
            <div className="min-h-0 flex-1">
                {credentials.length === 0 ? (
                    <VaultEmptyState
                        sshKeys={selectedDirectoryID === SSH_KEYS_FILTER}
                    />
                ) : filteredCredentials.length === 0 ? (
                    <SearchEmptyState />
                ) : (
                    <Virtuoso
                        ref={virtuosoRef}
                        style={{ height: "100%" }}
                        className="min-w-0"
                        data={filteredCredentials}
                        computeItemKey={(_index, credential) => credential.ID}
                        itemContent={(_index, credential) => {
                            const checked = selectedIDs.has(credential.ID);
                            const tags = parseTags(credential.Tags);
                            const visibleTags = tags.slice(0, MAX_VISIBLE_TAGS);
                            const hiddenTagCount = Math.max(
                                tags.length - MAX_VISIBLE_TAGS,
                                0,
                            );
                            const isSSHKey =
                                credential.Type === ItemType.SSHKey;
                            const sshKeyInfo = isSSHKey
                                ? getSSHKeyInfo(credential.SSHKey)
                                : null;
                            return (
                                <div className="px-1 first:pt-3 sm:px-2 sm:first:pt-2">
                                    <CredentialMenu
                                        url={credential.URL}
                                        onCopyUsername={
                                            credential.Username
                                                ? () =>
                                                      onCopyUsername(credential)
                                                : undefined
                                        }
                                        onCopyPassword={
                                            credential.Password
                                                ? () =>
                                                      onCopyPassword(credential)
                                                : undefined
                                        }
                                        onCopyTOTP={
                                            credential.TOTP
                                                ? () => onCopyTOTP(credential)
                                                : undefined
                                        }
                                        onCopyPublicKey={
                                            credential.SSHKey
                                                ? () =>
                                                      onCopyPublicKey(
                                                          credential,
                                                      )
                                                : undefined
                                        }
                                        onOpenUrl={onOpenUrl}
                                        onEdit={() => onEdit(credential)}
                                        onMove={
                                            sortedDirectories.length > 0
                                                ? () =>
                                                      openMoveDialog(
                                                          new Set([
                                                              credential.ID,
                                                          ]),
                                                      )
                                                : undefined
                                        }
                                        onShare={
                                            credential.Type === ItemType.Passkey
                                                ? undefined
                                                : () => onShare(credential)
                                        }
                                        onDelete={() =>
                                            onDeleteCredential(credential)
                                        }
                                    >
                                        <div
                                            role="button"
                                            tabIndex={0}
                                            data-credential-id={credential.ID}
                                            onClick={() => onSelect(credential)}
                                            onKeyDown={(e) => {
                                                if (e.key === "Enter") {
                                                    e.preventDefault();
                                                    onSelect(credential);
                                                } else if (e.key === " ") {
                                                    e.preventDefault();
                                                    e.stopPropagation();
                                                    toggleCredentialChecked(
                                                        credential.ID,
                                                    );
                                                }
                                            }}
                                            className={cn(
                                                "w-full min-w-0 cursor-pointer select-none text-left transition-all",
                                                "hover:border-primary/50 data-[state=open]:border-primary/50 flex items-start gap-2 rounded-lg border p-2.5 sm:items-center sm:gap-4 sm:p-3",
                                                checked
                                                    ? "bg-primary/5 border-primary/40"
                                                    : "bg-card border-border",
                                                selectedId === credential.ID &&
                                                    "bg-primary/5 border-primary",
                                            )}
                                        >
                                            <Checkbox
                                                checked={checked}
                                                aria-label={`Select ${credential.Name}`}
                                                onClick={(event) =>
                                                    event.stopPropagation()
                                                }
                                                onCheckedChange={(checked) => {
                                                    setSelectedIDs(
                                                        (previous) => {
                                                            const next =
                                                                new Set(
                                                                    previous,
                                                                );
                                                            if (checked) {
                                                                next.add(
                                                                    credential.ID,
                                                                );
                                                            } else {
                                                                next.delete(
                                                                    credential.ID,
                                                                );
                                                            }
                                                            return next;
                                                        },
                                                    );
                                                }}
                                            />
                                            {/* Favicon */}
                                            <div className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg bg-muted sm:h-10 sm:w-10">
                                                {credential.Type ===
                                                ItemType.Passkey ? (
                                                    <Fingerprint className="h-4 w-4 text-primary sm:h-5 sm:w-5" />
                                                ) : isSSHKey ? (
                                                    <FileKey className="h-4 w-4 text-primary sm:h-5 sm:w-5" />
                                                ) : (
                                                    <Globe className="h-4 w-4 text-muted-foreground sm:h-5 sm:w-5" />
                                                )}
                                            </div>

                                            {/* Content */}
                                            <div className="min-w-0 flex-1">
                                                <div className="mb-1 flex min-w-0 items-center gap-2">
                                                    <span className="block min-w-0 truncate text-sm font-medium text-foreground sm:text-base">
                                                        {credential.Name}
                                                    </span>
                                                    {credential.TOTP && (
                                                        <Badge
                                                            variant="outline"
                                                            className="h-5 flex-shrink-0 border-primary/20 bg-primary/10 px-1.5 py-0 text-xs text-primary"
                                                        >
                                                            <Key className="mr-1 h-3 w-3" />
                                                            <span className="hidden sm:inline">
                                                                2FA
                                                            </span>
                                                        </Badge>
                                                    )}
                                                    {credential.Passkey && (
                                                        <Badge
                                                            variant="outline"
                                                            className="h-5 flex-shrink-0 border-primary/20 bg-primary/10 px-1.5 py-0 text-xs text-primary"
                                                        >
                                                            <Fingerprint className="mr-1 h-3 w-3" />
                                                            Passkey
                                                        </Badge>
                                                    )}
                                                </div>
                                                {isSSHKey ? (
                                                    <p className="flex min-w-0 gap-2 text-xs text-muted-foreground sm:text-sm">
                                                        <span className="shrink-0">
                                                            {sshKeyInfo?.label ??
                                                                "SSH key"}
                                                        </span>
                                                        {credential.SSHKey
                                                            ?.Comment && (
                                                            <span className="min-w-0 truncate font-mono opacity-75">
                                                                {
                                                                    credential
                                                                        .SSHKey
                                                                        .Comment
                                                                }
                                                            </span>
                                                        )}
                                                    </p>
                                                ) : (
                                                    <p className="truncate text-xs text-muted-foreground sm:text-sm">
                                                        {credential.Type ===
                                                        ItemType.Passkey
                                                            ? credential.Passkey
                                                                  ?.UserDisplayName ||
                                                              credential.Passkey
                                                                  ?.UserName ||
                                                              credential.URL
                                                            : credential.Username}
                                                    </p>
                                                )}
                                                <div className="mt-2 flex flex-wrap items-center gap-1.5 md:hidden">
                                                    {visibleTags.map((tag) => (
                                                        <Badge
                                                            key={tag}
                                                            variant="outline"
                                                            className="max-w-[110px] border-border/70 bg-muted/60 text-xs text-muted-foreground"
                                                        >
                                                            <span className="truncate">
                                                                {tag}
                                                            </span>
                                                        </Badge>
                                                    ))}
                                                    {hiddenTagCount > 0 && (
                                                        <Badge
                                                            variant="secondary"
                                                            className="text-xs"
                                                        >
                                                            +{hiddenTagCount}
                                                        </Badge>
                                                    )}
                                                </div>
                                                <div className="mt-1 flex items-center gap-1 text-xs text-muted-foreground sm:hidden">
                                                    <Clock className="h-3 w-3" />
                                                    {formatDate(
                                                        credential.DateModifiedTimestamp ||
                                                            credential.DateCreatedTimestamp,
                                                    )}
                                                </div>
                                            </div>

                                            {/* List view extras */}
                                            <div className="hidden flex-shrink-0 flex-wrap items-center gap-1.5 md:flex">
                                                {visibleTags.map((tag) => (
                                                    <Badge
                                                        key={tag}
                                                        variant="outline"
                                                        className="max-w-[120px] border-border/70 bg-muted/60 text-xs text-muted-foreground"
                                                    >
                                                        <span className="truncate">
                                                            {tag}
                                                        </span>
                                                    </Badge>
                                                ))}
                                                {hiddenTagCount > 0 && (
                                                    <Badge
                                                        variant="secondary"
                                                        className="text-xs"
                                                    >
                                                        +{hiddenTagCount}
                                                    </Badge>
                                                )}
                                            </div>
                                            <div className="hidden flex-shrink-0 items-center gap-1 text-xs text-muted-foreground sm:flex">
                                                <Clock className="h-3 w-3" />
                                                {formatDate(
                                                    credential.DateModifiedTimestamp ||
                                                        credential.DateCreatedTimestamp,
                                                )}
                                            </div>
                                            <ContextMenuButton
                                                className="mt-0.5 h-8 w-8 flex-shrink-0 sm:mt-0 sm:h-9 sm:w-9"
                                                aria-label={`Actions for ${credential.Name}`}
                                            />
                                        </div>
                                    </CredentialMenu>
                                </div>
                            );
                        }}
                    />
                )}
            </div>

            <DirectoryEditorDialog
                open={directoryEditorOpen}
                onOpenChange={setDirectoryEditorOpen}
                directory={editingDirectory}
                onCreate={onCreateDirectory}
                onRename={onRenameDirectory}
            />
            <MoveToDirectoryDialog
                open={moveDialogOpen}
                onOpenChange={setMoveDialogOpen}
                subject={moveTarget.subject}
                directories={sortedDirectories}
                currentDirectoryID={
                    moveSources.size === 1 ? [...moveSources][0] : undefined
                }
                onMove={(directoryID) => void moveCredentials(directoryID)}
            />
        </div>
    );
}
