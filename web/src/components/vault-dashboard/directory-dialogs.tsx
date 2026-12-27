import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import {
    ArrowLeft,
    Check,
    ChevronDown,
    Folder,
    FolderRoot,
    type LucideIcon,
    Pencil,
    Pin,
    Plus,
    Search,
    Trash2,
    X,
} from "lucide-react";
import { Virtuoso, type VirtuosoHandle } from "react-virtuoso";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
    Directory,
    sortDirectories,
} from "@cryptex-industries/vault-core/vault-utils/vault";
import { cn } from "@/lib/utils";

export function DirectoryEditorDialog({
    open,
    onOpenChange,
    directory,
    onCreate,
    onRename,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    directory: Directory | null;
    onCreate: (name: string) => Promise<string | void> | string | void;
    onRename?: (directoryID: string, name: string) => Promise<void> | void;
}) {
    const [name, setName] = useState("");
    const [error, setError] = useState("");
    const [saving, setSaving] = useState(false);

    useEffect(() => {
        if (!open) return;
        setName(directory?.Name ?? "");
        setError("");
    }, [directory, open]);

    const save = async () => {
        setError("");
        setSaving(true);
        try {
            if (directory) {
                if (!onRename)
                    throw new Error("Directory rename is unavailable");
                await onRename(directory.ID, name);
            } else {
                await onCreate(name);
            }
            onOpenChange(false);
        } catch (err: unknown) {
            setError(
                err instanceof Error ? err.message : "Failed to save directory",
            );
        } finally {
            setSaving(false);
        }
    };

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>
                        {directory ? "Rename directory" : "Create directory"}
                    </DialogTitle>
                    <DialogDescription>
                        Directory names must be unique and 1 to 100 characters
                        long.
                    </DialogDescription>
                </DialogHeader>
                <div className="space-y-2">
                    <Label htmlFor="directory-dialog-name">Name</Label>
                    <Input
                        id="directory-dialog-name"
                        value={name}
                        maxLength={100}
                        autoFocus
                        disabled={saving}
                        onChange={(event) => {
                            setName(event.target.value);
                            setError("");
                        }}
                        onKeyDown={(event) => {
                            if (event.key === "Enter") {
                                event.preventDefault();
                                void save();
                            }
                        }}
                    />
                    {error ? (
                        <p className="text-sm text-destructive" role="alert">
                            {error}
                        </p>
                    ) : null}
                </div>
                <DialogFooter>
                    <Button
                        variant="outline"
                        disabled={saving}
                        onClick={() => onOpenChange(false)}
                    >
                        Cancel
                    </Button>
                    <Button disabled={saving} onClick={() => void save()}>
                        {saving ? "Saving..." : "Save"}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

export function focusDirectorySearch(event: Event) {
    // The on-screen keyboard would cover the list.
    if (!window.matchMedia("(pointer: coarse)").matches) return;
    event.preventDefault();
    (event.currentTarget as HTMLElement).focus();
}

function filterDirectories<T extends { Name: string }>(
    directories: T[],
    query: string,
) {
    const term = query.trim().toLowerCase();
    return term
        ? directories.filter(({ Name }) => Name.toLowerCase().includes(term))
        : directories;
}

function DirectorySearch({
    onClose,
    ...props
}: React.ComponentProps<typeof Input> & { onClose?: () => void }) {
    return (
        <div className="relative shrink-0">
            <Search
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
            />
            <Input
                aria-label="Search directories"
                placeholder="Search directories"
                autoComplete="off"
                spellCheck={false}
                className={cn("pl-9", onClose && "pr-9")}
                {...props}
            />
            {onClose && (
                <Button
                    size="icon"
                    variant="ghost"
                    aria-label="Close"
                    className="absolute right-1 top-1 h-7 w-7 text-muted-foreground"
                    onClick={onClose}
                >
                    <X />
                </Button>
            )}
        </div>
    );
}

export function DirectoryManagerDialog({
    open,
    onOpenChange,
    directories,
    credentialCounts,
    pinnedIDs,
    onTogglePin,
    onDelete,
    onEditDirectory,
    onCreateDirectory,
    onBrowse,
    trigger,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    directories: Directory[];
    credentialCounts: Record<string, number>;
    pinnedIDs: string[];
    onTogglePin: (id: string) => void;
    onDelete: (directoryID: string) => void;
    onEditDirectory: (directory: Directory) => void;
    onCreateDirectory: () => void;
    onBrowse: () => void;
    trigger: React.RefObject<HTMLButtonElement | null>;
}) {
    const [query, setQuery] = useState("");
    const shown = filterDirectories(directories, query);

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent
                className="flex max-h-[calc(100dvh-2rem)] flex-col gap-3 p-5"
                onKeyDown={(event) => event.stopPropagation()}
                onOpenAutoFocus={focusDirectorySearch}
                onCloseAutoFocus={() => {
                    setQuery("");
                    if (document.activeElement === document.body)
                        trigger.current?.focus();
                }}
            >
                <DialogHeader>
                    <DialogTitle>Manage directories</DialogTitle>
                    <DialogDescription>
                        Pin up to two directories as tabs in this browser. Unpin
                        one to make room.
                    </DialogDescription>
                </DialogHeader>
                <DirectorySearch
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                />
                <div className="h-72 min-h-0 overflow-y-auto rounded-md border">
                    {shown.length === 0 ? (
                        <div className="p-6 text-center text-sm text-muted-foreground">
                            {directories.length
                                ? "No directories match."
                                : "No directories yet."}
                        </div>
                    ) : (
                        shown.map((directory) => {
                            const pinned = pinnedIDs.includes(directory.ID);
                            return (
                                <div
                                    key={directory.ID}
                                    className="flex items-center gap-2 border-b p-1.5 pl-3 last:border-0"
                                >
                                    <Folder className="h-4 w-4 shrink-0 text-muted-foreground" />
                                    <span
                                        title={directory.Name}
                                        className="min-w-0 flex-1 truncate text-sm font-medium"
                                    >
                                        {directory.Name}
                                    </span>
                                    <span className="text-xs text-muted-foreground">
                                        {credentialCounts[directory.ID] ?? 0}
                                    </span>
                                    <Button
                                        variant="ghost"
                                        size="icon"
                                        className="h-8 w-8 shrink-0 text-muted-foreground hover:bg-muted hover:text-foreground aria-pressed:bg-primary/10 aria-pressed:text-primary"
                                        aria-label={`Pin ${directory.Name}`}
                                        aria-pressed={pinned}
                                        disabled={
                                            pinnedIDs.length >= 2 && !pinned
                                        }
                                        title={pinned ? "Unpin tab" : "Pin tab"}
                                        onClick={() =>
                                            onTogglePin(directory.ID)
                                        }
                                    >
                                        <Pin />
                                    </Button>
                                    <Button
                                        variant="ghost"
                                        size="icon"
                                        className="h-8 w-8"
                                        aria-label={`Rename ${directory.Name}`}
                                        onClick={() =>
                                            onEditDirectory(directory)
                                        }
                                    >
                                        <Pencil className="h-4 w-4" />
                                    </Button>
                                    <Button
                                        variant="ghost"
                                        size="icon"
                                        className="h-8 w-8 text-destructive hover:bg-destructive/10 hover:text-destructive"
                                        aria-label={`Delete ${directory.Name}`}
                                        onClick={() => onDelete(directory.ID)}
                                    >
                                        <Trash2 className="h-4 w-4" />
                                    </Button>
                                </div>
                            );
                        })
                    )}
                </div>
                <DialogFooter className="flex-row justify-between sm:justify-between">
                    <Button variant="ghost" onClick={onBrowse}>
                        <ArrowLeft />
                        Browse
                    </Button>
                    <Button onClick={onCreateDirectory}>
                        <Plus />
                        New directory
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

const DIRECTORY_ROW_HEIGHT = 40;
// The half row shows that the list scrolls.
const MOVE_VISIBLE_ROWS = 5.5;

export function MoveToDirectoryDialog({
    open,
    onOpenChange,
    subject,
    directories,
    currentDirectoryID,
    onMove,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    /** What is being moved, such as "3 credentials". */
    subject: string;
    /** Sorted. */
    directories: Directory[];
    /** Undefined when the credentials are in different directories. */
    currentDirectoryID: string | undefined;
    onMove: (directoryID: string) => void;
}) {
    const returnFocusRef = useRef<HTMLElement | null>(null);
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent
                className="outline-none"
                // Typing in the dialog must not trigger the page's shortcuts.
                onKeyDown={(event) => event.stopPropagation()}
                onCloseAutoFocus={(event) => {
                    event.preventDefault();
                    returnFocusRef.current?.focus();
                }}
                onOpenAutoFocus={(event) => {
                    returnFocusRef.current =
                        document.activeElement as HTMLElement | null;
                    focusDirectorySearch(event);
                }}
            >
                <DialogHeader>
                    <DialogTitle>Move to directory</DialogTitle>
                    <DialogDescription className="line-clamp-2 break-words">
                        Choose a directory for {subject}.
                    </DialogDescription>
                </DialogHeader>
                <DirectoryList
                    options={[{ ID: "", Name: "Root" }, ...directories]}
                    currentDirectoryID={currentDirectoryID}
                    onSelect={(directoryID) => {
                        // Keys still arrive while the dialog fades out.
                        if (open) onMove(directoryID);
                    }}
                />
            </DialogContent>
        </Dialog>
    );
}

export function DirectoryList({
    options,
    currentDirectoryID,
    onSelect,
    browse,
}: {
    options: { ID: string; Name: string; icon?: LucideIcon }[];
    currentDirectoryID: string | undefined;
    onSelect: (directoryID: string) => void;
    browse?: {
        credentialCounts: Record<string, number>;
        pinnedIDs: string[];
        onClose: () => void;
    };
}) {
    const listID = useId();
    const virtuosoRef = useRef<VirtuosoHandle>(null);
    const [query, setQuery] = useState("");
    // Sync can reorder the list while it's open.
    const [pickedID, setPickedID] = useState<string>();
    const disabledID = browse ? undefined : currentDirectoryID;
    const shown = filterDirectories(options, query);
    // Keep the footer in place as the search narrows.
    const rows = Math.min(options.length, browse ? 7 : MOVE_VISIBLE_ROWS);
    const activeIndex = shown.findIndex(
        ({ ID }) => ID === pickedID && ID !== disabledID,
    );
    const optionID = (index: number) => `${listID}-${index}`;

    const pickNext = (step: 1 | -1, from = activeIndex) => {
        let index = from + step;
        if (shown[index]?.ID === disabledID) index += step;
        const option = shown[index];
        if (!option) return;
        setPickedID(option.ID);
        virtuosoRef.current?.scrollIntoView({ index });
    };

    const selectActive = () => {
        const option = shown[activeIndex];
        if (!option) return;
        if (browse || document.getElementById(optionID(activeIndex))) {
            onSelect(option.ID);
        } else {
            // Show the destination before moving credentials to it.
            virtuosoRef.current?.scrollIntoView({ index: activeIndex });
        }
    };

    const onKeyDown = (event: KeyboardEvent) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "ArrowDown") pickNext(1);
        else if (event.key === "ArrowUp") pickNext(-1);
        else if (browse && !query && event.key === "Home") pickNext(1, -1);
        else if (browse && !query && event.key === "End")
            pickNext(-1, shown.length);
        else if (event.key === "Enter") selectActive();
        else return;
        event.preventDefault();
    };

    return (
        <div
            className={cn("flex min-h-0 flex-col gap-2", browse && "p-2 pb-1")}
        >
            <DirectorySearch
                onClose={browse?.onClose}
                role="combobox"
                aria-autocomplete="list"
                aria-expanded
                aria-controls={listID}
                aria-activedescendant={
                    activeIndex < 0 ? undefined : optionID(activeIndex)
                }
                value={query}
                onChange={(event) => {
                    const { value } = event.target;
                    setQuery(value);
                    setPickedID(
                        value.trim()
                            ? filterDirectories(options, value).find(
                                  ({ ID }) => ID !== disabledID,
                              )?.ID
                            : undefined,
                    );
                    virtuosoRef.current?.scrollToIndex(0);
                }}
                onKeyDown={onKeyDown}
            />
            <div
                className={cn(
                    "min-h-0 overflow-hidden rounded-md",
                    !browse && "border",
                )}
                style={{
                    height: rows * DIRECTORY_ROW_HEIGHT + (browse ? 0 : 2),
                }}
            >
                {shown.length === 0 ? (
                    <p
                        className="p-3 text-sm text-muted-foreground"
                        role="status"
                    >
                        No directories match.
                    </p>
                ) : (
                    <Virtuoso
                        ref={virtuosoRef}
                        id={listID}
                        role="listbox"
                        aria-label="Directories"
                        tabIndex={-1}
                        data={shown}
                        fixedItemHeight={DIRECTORY_ROW_HEIGHT}
                        computeItemKey={(_, { ID }) => ID}
                        itemContent={(index, { ID, Name, icon }) => {
                            const current = ID === currentDirectoryID;
                            const disabled = ID === disabledID;
                            const Icon = icon ?? (ID ? Folder : FolderRoot);
                            return (
                                <div
                                    id={optionID(index)}
                                    role="option"
                                    aria-selected={index === activeIndex}
                                    aria-disabled={disabled}
                                    aria-setsize={shown.length}
                                    aria-posinset={index + 1}
                                    title={Name}
                                    className={cn(
                                        "flex h-10 select-none items-center gap-3 px-3 text-sm",
                                        disabled
                                            ? "opacity-50"
                                            : "cursor-pointer",
                                        index === activeIndex &&
                                            "bg-accent text-accent-foreground",
                                        current &&
                                            browse &&
                                            "rounded-md bg-primary/10 text-primary",
                                    )}
                                    // Keeps focus in the search field.
                                    onMouseDown={(event) =>
                                        event.preventDefault()
                                    }
                                    onMouseMove={() => {
                                        if (!disabled) setPickedID(ID);
                                    }}
                                    onClick={() => {
                                        if (!disabled) onSelect(ID);
                                    }}
                                >
                                    <Icon className="h-4 w-4 shrink-0" />
                                    <span className="min-w-0 flex-1 truncate">
                                        {Name}
                                    </span>
                                    {browse?.pinnedIDs.includes(ID) && (
                                        <Pin
                                            className="h-3.5 w-3.5 shrink-0"
                                            aria-label="Pinned"
                                        />
                                    )}
                                    {browse && (
                                        <span className="text-xs tabular-nums text-muted-foreground">
                                            {browse.credentialCounts[
                                                ID || "root"
                                            ] ?? 0}
                                        </span>
                                    )}
                                    {current ? (
                                        <Check
                                            className="h-4 w-4 shrink-0"
                                            aria-label="Current directory"
                                        />
                                    ) : null}
                                </div>
                            );
                        }}
                    />
                )}
            </div>
        </div>
    );
}

export function DirectoryPicker({
    ref,
    directories,
    missingDirectoryID,
    value,
    onChange,
}: {
    ref?: React.Ref<HTMLButtonElement>;
    directories: Directory[];
    missingDirectoryID: string | null;
    value: string;
    onChange: (directoryID: string) => void;
}) {
    const options = [
        { id: "", name: "Root", icon: FolderRoot },
        ...sortDirectories(directories).map((directory) => ({
            id: directory.ID,
            name: directory.Name,
            icon: Folder,
        })),
    ];
    const selectedOption = options.find((option) => option.id === value);
    const selectedLabel = selectedOption?.name ?? "Choose a directory";
    const invalid = !selectedOption && missingDirectoryID === value;
    const SelectedIcon = value ? Folder : FolderRoot;

    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <button
                    ref={ref}
                    type="button"
                    aria-label="Directory"
                    aria-invalid={invalid}
                    title={selectedLabel}
                    className={cn(
                        buttonVariants({ variant: "outline" }),
                        "relative h-9 w-full justify-end px-3 font-normal",
                        invalid && "border-destructive",
                    )}
                >
                    <span className="absolute inset-y-0 left-3 right-9 flex items-center gap-2 overflow-hidden">
                        <SelectedIcon className="h-4 w-4 shrink-0 text-muted-foreground" />
                        <span className="truncate">{selectedLabel}</span>
                    </span>
                    <ChevronDown className="h-4 w-4 shrink-0 opacity-50" />
                </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
                align="start"
                className="w-[var(--radix-dropdown-menu-trigger-width)]"
                onCloseAutoFocus={(event) => event.preventDefault()}
            >
                {options.map((option) => {
                    const selected = option.id === value;
                    const Icon = option.icon;
                    return (
                        <DropdownMenuItem
                            key={option.id || "root"}
                            className={cn(selected && "bg-accent")}
                            title={option.name}
                            onSelect={() => onChange(option.id)}
                        >
                            <Icon className="h-4 w-4 shrink-0" />
                            <span className="min-w-0 flex-1 truncate">
                                {option.name}
                            </span>
                            {selected ? (
                                <Check className="h-4 w-4 shrink-0" />
                            ) : null}
                        </DropdownMenuItem>
                    );
                })}
            </DropdownMenuContent>
            {invalid && (
                <p className="text-xs text-destructive" role="alert">
                    This directory no longer exists. Choose another directory or
                    Root.
                </p>
            )}
        </DropdownMenu>
    );
}
