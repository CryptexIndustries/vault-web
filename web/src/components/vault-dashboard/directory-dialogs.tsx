import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import {
    Check,
    ChevronDown,
    Folder,
    FolderRoot,
    Pencil,
    Plus,
    Search,
    Trash2,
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
                        Directory names must be unique and 1–100 characters.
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

export function DirectoryManagerDialog({
    open,
    onOpenChange,
    directories,
    credentialCounts,
    onDelete,
    onEditDirectory,
    onCreateDirectory,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    directories: Directory[];
    credentialCounts: Record<string, number>;
    onDelete: (directoryID: string) => Promise<void> | void;
    onEditDirectory: (directory: Directory) => void;
    onCreateDirectory: () => void;
}) {
    const [error, setError] = useState("");
    const sortedDirectories = sortDirectories(directories);

    return (
        <Dialog
            open={open}
            onOpenChange={(nextOpen) => {
                if (!nextOpen) setError("");
                onOpenChange(nextOpen);
            }}
        >
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>Manage directories</DialogTitle>
                    <DialogDescription>
                        Rename or delete directories. Root is always available
                        and cannot be changed.
                    </DialogDescription>
                </DialogHeader>
                <div className="flex items-center justify-between rounded-md border p-3">
                    <div className="flex min-w-0 items-center gap-3">
                        <FolderRoot className="h-4 w-4 shrink-0 text-muted-foreground" />
                        <span className="truncate text-sm font-medium">
                            Root
                        </span>
                    </div>
                    <span className="text-xs text-muted-foreground">
                        {credentialCounts.root ?? 0}
                    </span>
                </div>
                <div className="max-h-72 space-y-2 overflow-y-auto">
                    {sortedDirectories.length === 0 ? (
                        <div className="rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground">
                            No directories yet.
                        </div>
                    ) : (
                        sortedDirectories.map((directory) => (
                            <div
                                key={directory.ID}
                                className="flex items-center gap-3 rounded-md border p-3"
                            >
                                <Folder className="h-4 w-4 shrink-0 text-muted-foreground" />
                                <span className="min-w-0 flex-1 truncate text-sm font-medium">
                                    {directory.Name}
                                </span>
                                <span className="text-xs text-muted-foreground">
                                    {credentialCounts[directory.ID] ?? 0}
                                </span>
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    className="h-8 w-8"
                                    aria-label={`Rename ${directory.Name}`}
                                    onClick={() => onEditDirectory(directory)}
                                >
                                    <Pencil className="h-4 w-4" />
                                </Button>
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    className="h-8 w-8 text-destructive hover:bg-destructive/10 hover:text-destructive"
                                    aria-label={`Delete ${directory.Name}`}
                                    onClick={() => {
                                        setError("");
                                        void Promise.resolve(
                                            onDelete(directory.ID),
                                        ).catch((err: unknown) =>
                                            setError(
                                                err instanceof Error
                                                    ? err.message
                                                    : "Failed to delete directory",
                                            ),
                                        );
                                    }}
                                >
                                    <Trash2 className="h-4 w-4" />
                                </Button>
                            </div>
                        ))
                    )}
                </div>
                {error ? (
                    <p className="text-sm text-destructive" role="alert">
                        {error}
                    </p>
                ) : null}
                <DialogFooter>
                    <Button
                        variant="outline"
                        onClick={() => onOpenChange(false)}
                    >
                        Close
                    </Button>
                    <Button
                        onClick={() => {
                            onOpenChange(false);
                            onCreateDirectory();
                        }}
                    >
                        <Plus className="mr-2 h-4 w-4" />
                        New directory
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

const MOVE_ROW_HEIGHT = 40;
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
                    // The on-screen keyboard would cover the list.
                    if (!window.matchMedia("(pointer: coarse)").matches) return;
                    event.preventDefault();
                    (event.currentTarget as HTMLElement).focus();
                }}
            >
                <DialogHeader>
                    <DialogTitle>Move to directory</DialogTitle>
                    <DialogDescription className="line-clamp-2 break-words">
                        Choose a directory for {subject}.
                    </DialogDescription>
                </DialogHeader>
                <MoveToDirectoryList
                    directories={directories}
                    currentDirectoryID={currentDirectoryID}
                    onMove={(directoryID) => {
                        // Keys still arrive while the dialog fades out.
                        if (open) onMove(directoryID);
                    }}
                />
            </DialogContent>
        </Dialog>
    );
}

// Separate so typing renders only the list, and closing resets the search.
function MoveToDirectoryList({
    directories,
    currentDirectoryID,
    onMove,
}: {
    directories: Directory[];
    currentDirectoryID: string | undefined;
    onMove: (directoryID: string) => void;
}) {
    const listID = useId();
    const virtuosoRef = useRef<VirtuosoHandle>(null);
    const [query, setQuery] = useState("");
    // An ID, because a sync can shift the rows while the dialog is open.
    const [pickedID, setPickedID] = useState<string>();
    const options = [{ ID: "", Name: "Root" }, ...directories];
    const search = (text: string) =>
        options.filter(({ Name }) =>
            Name.toLowerCase().includes(text.trim().toLowerCase()),
        );
    const shown = search(query);
    // Nothing is picked until the user types, so a stray Enter moves nothing.
    const activeIndex = shown.findIndex(
        ({ ID }) => ID === pickedID && ID !== currentDirectoryID,
    );
    const optionID = (index: number) => `${listID}-${index}`;

    const pickNext = (step: 1 | -1) => {
        let index = activeIndex + step;
        if (shown[index]?.ID === currentDirectoryID) index += step;
        const option = shown[index];
        if (!option) return;
        setPickedID(option.ID);
        virtuosoRef.current?.scrollIntoView({ index });
    };

    const moveToActive = () => {
        const option = shown[activeIndex];
        if (!option) return;
        if (document.getElementById(optionID(activeIndex))) {
            onMove(option.ID);
        } else {
            // Scrolled out of view, so show it before acting on it.
            virtuosoRef.current?.scrollIntoView({ index: activeIndex });
        }
    };

    const onKeyDown = (event: KeyboardEvent) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "ArrowDown") pickNext(1);
        else if (event.key === "ArrowUp") pickNext(-1);
        else if (event.key === "Enter") moveToActive();
        else return;
        event.preventDefault();
    };

    return (
        <div className="space-y-2">
            <div className="relative">
                <Search
                    className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                    aria-hidden="true"
                />
                <Input
                    role="combobox"
                    aria-label="Search directories"
                    aria-autocomplete="list"
                    aria-expanded
                    aria-controls={listID}
                    aria-activedescendant={
                        activeIndex < 0 ? undefined : optionID(activeIndex)
                    }
                    placeholder="Search directories"
                    autoComplete="off"
                    spellCheck={false}
                    className="pl-9"
                    value={query}
                    onChange={(event) => {
                        const { value } = event.target;
                        setQuery(value);
                        setPickedID(
                            value.trim()
                                ? search(value).find(
                                      ({ ID }) => ID !== currentDirectoryID,
                                  )?.ID
                                : undefined,
                        );
                        virtuosoRef.current?.scrollToIndex(0);
                    }}
                    onKeyDown={onKeyDown}
                />
            </div>
            {/* The height ignores the search, so the dialog doesn't jump. */}
            <div
                className="overflow-hidden rounded-md border"
                style={{
                    height:
                        Math.min(options.length, MOVE_VISIBLE_ROWS) *
                            MOVE_ROW_HEIGHT +
                        2,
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
                        fixedItemHeight={MOVE_ROW_HEIGHT}
                        computeItemKey={(_, { ID }) => ID}
                        itemContent={(index, { ID, Name }) => {
                            const current = ID === currentDirectoryID;
                            const Icon = ID ? Folder : FolderRoot;
                            return (
                                <div
                                    id={optionID(index)}
                                    role="option"
                                    aria-selected={index === activeIndex}
                                    aria-disabled={current}
                                    aria-setsize={shown.length}
                                    aria-posinset={index + 1}
                                    title={Name}
                                    className={cn(
                                        "flex h-10 select-none items-center gap-3 px-3 text-sm",
                                        current
                                            ? "opacity-50"
                                            : "cursor-pointer",
                                        index === activeIndex &&
                                            "bg-accent text-accent-foreground",
                                    )}
                                    // Keeps focus in the search field.
                                    onMouseDown={(event) =>
                                        event.preventDefault()
                                    }
                                    onMouseMove={() => {
                                        if (!current) setPickedID(ID);
                                    }}
                                    onClick={() => {
                                        if (!current) onMove(ID);
                                    }}
                                >
                                    <Icon className="h-4 w-4 shrink-0" />
                                    <span className="min-w-0 flex-1 truncate">
                                        {Name}
                                    </span>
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
    directories,
    value,
    onChange,
}: {
    directories: Directory[];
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
    const selectedLabel =
        options.find((option) => option.id === value)?.name ?? "Root";
    const SelectedIcon = value ? Folder : FolderRoot;

    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <button
                    type="button"
                    aria-label="Directory"
                    title={selectedLabel}
                    className={cn(
                        buttonVariants({ variant: "outline" }),
                        "relative h-9 w-full justify-end px-3 font-normal",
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
        </DropdownMenu>
    );
}
