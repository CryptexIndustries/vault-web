import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { atom, useAtom } from "jotai";
import { atomWithStorage } from "jotai/utils";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { toast } from "sonner";
import {
    ChevronDown,
    FileKey,
    FolderOpen,
    LayoutList,
    Plus,
    Settings2,
} from "lucide-react";
import type { Directory } from "@cryptex-industries/vault-core/vault-utils/vault";
import { Button } from "@/components/ui/button";
import {
    Popover,
    PopoverContent,
    PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { directoryPinsKey } from "@/utils/consts";
import {
    DirectoryList,
    DirectoryManagerDialog,
    focusDirectorySearch,
} from "./directory-dialogs";

export const SSH_KEYS_FILTER = "ssh-keys";
const all = { ID: "all", Name: "All credentials", icon: LayoutList };
const sshKeys = { ID: SSH_KEYS_FILTER, Name: "SSH keys", icon: FileKey };

// Directory IDs contain creation timestamps. Keep them out of browser preferences.
const pinFingerprint = (id: string) => bytesToHex(sha256(utf8ToBytes(id)));

export function resolveDirectoryFilter(id: string, directories: Directory[]) {
    const available =
        !id ||
        id === "all" ||
        id === SSH_KEYS_FILTER ||
        directories.some(
            (directory) => !directory.Deleted && directory.ID === id,
        );

    // A synced deletion must not leave new credentials in a removed directory.
    return available ? id : "all";
}

export function DirectoryBar({
    vaultIndex,
    directories,
    credentialCounts,
    selectedDirectoryID,
    onSelect,
    onEdit,
    onDelete,
}: {
    vaultIndex: number | undefined;
    directories: Directory[];
    credentialCounts: Record<string, number>;
    selectedDirectoryID: string;
    onSelect: (id: string) => void;
    onEdit: (directory: Directory | null) => void;
    onDelete: (id: string) => void;
}) {
    const trigger = useRef<HTMLButtonElement>(null);
    const [panel, setPanel] = useState<"browse" | "manage" | null>(null);
    const pinsAtom = useMemo(
        () =>
            vaultIndex == null
                ? atom<unknown>([])
                : atomWithStorage<unknown>(
                      directoryPinsKey(vaultIndex),
                      [],
                      undefined,
                      { getOnInit: true },
                  ),
        [vaultIndex],
    );
    const [storedPins, setStoredPins] = useAtom(pinsAtom);
    const fingerprints = useMemo(() => {
        if (!Array.isArray(storedPins)) return [];
        const valid = storedPins
            .slice(0, 2)
            .filter(
                (value): value is string =>
                    typeof value === "string" && /^[a-f0-9]{64}$/.test(value),
            );
        return [...new Set(valid)];
    }, [storedPins]);
    const pins = useMemo(() => {
        if (!fingerprints.length) return [];
        const byFingerprint = new Map(
            directories.map((directory) => [
                pinFingerprint(directory.ID),
                directory,
            ]),
        );
        return fingerprints
            .map((fingerprint) => byFingerprint.get(fingerprint))
            .filter((directory) => directory !== undefined);
    }, [fingerprints, directories]);
    const savePins = useCallback(
        (next: string[]) => {
            try {
                setStoredPins(next);
            } catch {
                toast.error(
                    "Could not save pinned directories in this browser.",
                );
            }
        },
        [setStoredPins],
    );
    const previousPins = useRef<string[] | null>(null);
    useEffect(() => {
        if (vaultIndex == null) return;
        // A new pin can arrive from another tab before its directory does.
        const previous = previousPins.current ?? fingerprints;
        const visible = pins.map(({ ID }) => pinFingerprint(ID));
        previousPins.current = visible;
        const remaining = fingerprints.filter(
            (pin) => !previous.includes(pin) || visible.includes(pin),
        );
        if (remaining.length < fingerprints.length) savePins(remaining);
    }, [vaultIndex, fingerprints, pins, savePins]);

    const pinnedIDs = pins.map(({ ID }) => ID);
    const togglePin = (id: string) => {
        const key = pinFingerprint(id);
        if (fingerprints.includes(key)) {
            savePins(fingerprints.filter((pin) => pin !== key));
        } else if (fingerprints.length < 2) {
            savePins([...fingerprints, key]);
        } else {
            toast.error("Two directories are pinned. Unpin one to make room.");
        }
    };

    const options = [all, sshKeys, { ID: "", Name: "Root" }, ...directories];
    const tabs: { ID: string; Name: string }[] = [
        all,
        ...pins,
        ...directories
            .slice(0, 2)
            .filter((directory) => !pins.includes(directory)),
        sshKeys,
    ].slice(0, 3);
    const current = options.find(({ ID }) => ID === selectedDirectoryID);
    if (current && !tabs.includes(current)) tabs[2] = current;

    const createDirectory = () => {
        setPanel(null);
        onEdit(null);
    };

    return (
        <div
            className="flex h-14 min-w-0 items-center gap-3 [@container(max-width:26rem)]:gap-1.5"
            role="group"
            aria-label="Credential directories"
        >
            <Popover
                open={panel === "browse"}
                onOpenChange={(open) => setPanel(open ? "browse" : null)}
            >
                <PopoverTrigger asChild>
                    <Button
                        ref={trigger}
                        variant="outline"
                        size="sm"
                        aria-label="Browse directories"
                        className="shrink-0 gap-1.5 border-border bg-transparent px-2.5 text-[13px] text-muted-foreground shadow-none hover:text-foreground data-[state=open]:border-primary/50 data-[state=open]:bg-primary/10 data-[state=open]:text-primary [@container(max-width:26rem)]:gap-1 [@container(max-width:26rem)]:px-1.5"
                    >
                        <FolderOpen className="[@container(max-width:21rem)]:hidden" />
                        Directories
                        <ChevronDown className="!size-3.5" />
                    </Button>
                </PopoverTrigger>
                <PopoverContent
                    align="start"
                    aria-label="Browse directories"
                    collisionPadding={8}
                    className="flex max-h-[var(--radix-popover-content-available-height)] w-80 max-w-[calc(100vw-1rem)] flex-col rounded-xl p-0 shadow-xl"
                    onKeyDown={(event) => event.stopPropagation()}
                    onOpenAutoFocus={focusDirectorySearch}
                >
                    <DirectoryList
                        options={options}
                        currentDirectoryID={selectedDirectoryID}
                        browse={{
                            credentialCounts,
                            pinnedIDs,
                            onClose: () => setPanel(null),
                        }}
                        onSelect={(id) => {
                            setPanel(null);
                            onSelect(id);
                        }}
                    />
                    <div className="flex shrink-0 items-center justify-between border-t p-1.5">
                        <Button
                            variant="ghost"
                            size="sm"
                            className="gap-1.5 px-2 text-primary hover:text-primary"
                            onClick={createDirectory}
                        >
                            <Plus />
                            New directory
                        </Button>
                        <Button
                            variant="ghost"
                            size="sm"
                            className="gap-1.5 px-2"
                            onClick={() => setPanel("manage")}
                        >
                            <Settings2 />
                            Manage directories
                        </Button>
                    </div>
                </PopoverContent>
            </Popover>
            {tabs.map(({ ID, Name }) => (
                <Button
                    key={ID}
                    variant="ghost"
                    aria-pressed={selectedDirectoryID === ID}
                    title={Name}
                    className={cn(
                        "h-full min-w-0 gap-1.5 rounded-none border-b-2 border-transparent px-1 text-muted-foreground hover:bg-transparent hover:text-foreground aria-pressed:border-primary aria-pressed:font-semibold aria-pressed:text-primary [@container(max-width:26rem)]:gap-1 [@container(max-width:26rem)]:px-0.5 [@container(max-width:26rem)]:text-[13px]",
                        ID === "all" && "shrink-0",
                    )}
                    onClick={() => onSelect(ID)}
                >
                    <span className="truncate">
                        {ID === "all" ? "All" : Name}
                    </span>
                    <span
                        className={cn(
                            "rounded-md bg-muted px-1.5 py-0.5 text-xs tabular-nums [@container(max-width:21rem)]:hidden",
                            selectedDirectoryID === ID && "bg-primary/15",
                        )}
                    >
                        {credentialCounts[ID || "root"] ?? 0}
                    </span>
                </Button>
            ))}
            <DirectoryManagerDialog
                open={panel === "manage"}
                onOpenChange={(open) => setPanel(open ? "manage" : null)}
                directories={directories}
                credentialCounts={credentialCounts}
                pinnedIDs={pinnedIDs}
                onTogglePin={togglePin}
                onDelete={onDelete}
                onEditDirectory={onEdit}
                onCreateDirectory={createDirectory}
                onBrowse={() => setPanel("browse")}
                trigger={trigger}
            />
        </div>
    );
}
