import { getDeviceConnectionDisplay } from "./device-status";
import { isCustomSignaling } from "./account-dialog/device-topology";
import { useEffect, useState } from "react";
import Image from "next/image";
import { toast } from "sonner";
import {
    ChevronRight,
    Monitor,
    Server,
    Smartphone,
    Tablet,
    Globe,
    RefreshCw,
    MoreVertical,
    ShieldCheck,
    Plus,
    Dices,
    Settings,
    Lock,
    ArrowRightToLine,
    Link2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import {
    Tooltip,
    TooltipContent,
    TooltipProvider,
    TooltipTrigger,
} from "@/components/ui/tooltip";
import {
    ContextMenu,
    ContextMenuButton,
    ContextMenuContent,
    ContextMenuItem,
    ContextMenuSeparator,
    ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { LinkedDevice } from "@cryptex-industries/vault-core/vault-utils/vault";
import { EncryptedBlob } from "@cryptex-industries/vault-core/proto";
import { cn } from "@/lib/utils";
import {
    type VaultSignalingConfig,
    VaultSignalingConfigDialog,
    type VaultSignalingSaveMessages,
} from "./link";
import {
    SubscriptionCtaPopover,
    type SubscriptionCtaVariant,
} from "./subscription-cta-popover";
import {
    SignalingStatus,
    WebRTCStatus,
} from "@cryptex-industries/vault-core/synchronization-utils";
import { SyncConnectionController } from "@cryptex-industries/vault-core/synchronization";

import { isCloudServicesEnabled } from "@/utils/online-services-api-url";
import { ConnectedAgentsSection } from "@/components/agents/connected-agents-section";

import { BackupSidebarEntry } from "./backup-view";

// TODO: Remove this type
export type DeviceSyncStatus = {
    state: "idle" | "connecting" | "connected" | "syncing" | "synced" | "error";
    label: string;
    error?: string;
    busy?: boolean;
};

export type DeviceConnectionStatus = {
    signalingServerStatus: SignalingStatus;
    webRTCStatus: WebRTCStatus;
    lastSync: Date | null;
};

export type DeviceConfigurationDraft = Pick<
    LinkedDevice,
    | "ID"
    | "Name"
    | "AutoConnect"
    | "AutoSync"
    | "SyncTimeout"
    | "SyncTimeoutPeriod"
>;

interface DeviceSidebarProps {
    vaultName: string;
    vaultDescription?: string;
    devices: LinkedDevice[];
    onEditDevice: (device: LinkedDevice) => void;
    onOpenVaultSettings?: () => void;
    onOpenAccountDialog?: () => void;
    onManageDevices: (localId?: string, section?: "remove") => void;
    onCreateInvitation: () => void;
    onReceiveInvitation: () => void;
    accountButtonLabel?: string;
    accountButtonClassName?: string;
    showSubscriptionCta?: boolean;
    subscriptionCtaVariant?: SubscriptionCtaVariant;
    onOpenPasswordGenerator?: () => void;
    onOpenSecurityReport: () => void;
    onOpenSharedLinks?: () => void;
    onOpenBackup: () => void;
    vaultId?: string;
    vaultBlob?: EncryptedBlob;
    activeView:
        | "credentials"
        | "security-report"
        | "shared-links"
        | "agent"
        | "backups"
        | "vault-settings";
    /** The agent open in the main panel, if any. */
    activeAgentId?: string | null;
    onOpenAgent?: (agentId: string) => void;
    onConnectAgent?: () => void;
    onOpenAgentRelaySettings?: () => void;
    onLockVault?: () => void;
    signalingConfig: VaultSignalingConfig;
    onSaveSignalingConfig: (
        config: VaultSignalingConfig,
        messages: VaultSignalingSaveMessages,
    ) => Promise<void> | void;
    syncConnectionController: SyncConnectionController;
    deviceConnectionStatuses: Record<string, DeviceConnectionStatus>;
    isMobile?: boolean;
    onClose?: () => void;
}

type DeviceIconKey = "desktop" | "mobile" | "tablet" | "browser";

const deviceIcons = {
    desktop: Monitor,
    mobile: Smartphone,
    tablet: Tablet,
    browser: Globe,
};

function inferDeviceType(name: string): DeviceIconKey {
    const normalizedName = name.toLowerCase();
    if (/iphone|android|phone/.test(normalizedName)) return "mobile";
    if (/ipad|tablet/.test(normalizedName)) return "tablet";
    if (/chrome|firefox|safari|edge|browser/.test(normalizedName))
        return "browser";
    return "desktop";
}

function formatLastSync(date: Date): string {
    const now = new Date();
    const diff = now.getTime() - date.getTime();
    const minutes = Math.floor(diff / (1000 * 60));
    const hours = Math.floor(diff / (1000 * 60 * 60));
    const days = Math.floor(diff / (1000 * 60 * 60 * 24));

    if (minutes < 1) return "just now";
    if (minutes < 60) return `${minutes}m ago`;
    if (hours < 24) return `${hours}h ago`;
    return `${days}d ago`;
}

function formatDateTime(date: Date): string {
    return date.toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
    });
}

function DeviceField({
    id,
    label,
    value,
    onChange,
    type = "text",
    min,
    disabled,
}: {
    id: string;
    label: string;
    value: string;
    onChange?: (value: string) => void;
    type?: "text" | "number";
    min?: number;
    disabled?: boolean;
}) {
    return (
        <div className="space-y-2">
            <Label htmlFor={id}>{label}</Label>
            <Input
                id={id}
                type={type}
                min={min}
                value={value}
                disabled={disabled}
                onChange={(event) => onChange?.(event.target.value)}
            />
        </div>
    );
}

function DeviceToggleRow({
    id,
    label,
    description,
    checked,
    onCheckedChange,
    disabled,
}: {
    id: string;
    label: string;
    description: string;
    checked: boolean;
    onCheckedChange: (checked: boolean) => void;
    disabled?: boolean;
}) {
    return (
        <div className="flex items-center justify-between gap-4 rounded-lg border border-border p-3">
            <div className="space-y-1">
                <Label htmlFor={id}>{label}</Label>
                <p className="text-sm text-muted-foreground">{description}</p>
            </div>
            <Switch
                id={id}
                checked={checked}
                disabled={disabled}
                onCheckedChange={onCheckedChange}
            />
        </div>
    );
}

export function DeviceConfigurationDialog({
    device,
    syncStatus,
    open,
    onOpenChange,
    onSave,
}: {
    device: LinkedDevice | null;
    syncStatus?: DeviceSyncStatus;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onSave: (config: DeviceConfigurationDraft) => Promise<void> | void;
}) {
    const [name, setName] = useState("");
    const [autoConnect, setAutoConnect] = useState(false);
    const [autoSync, setAutoSync] = useState(true);
    const [syncTimeout, setSyncTimeout] = useState(false);
    const [syncTimeoutPeriod, setSyncTimeoutPeriod] = useState("30");
    const [error, setError] = useState<string | null>(null);
    const [isSaving, setIsSaving] = useState(false);

    useEffect(() => {
        if (!device) return;
        setName(device.Name || "Unnamed Device");
        setAutoConnect(device.AutoConnect);
        setAutoSync(device.AutoSync);
        setSyncTimeout(device.SyncTimeout);
        setSyncTimeoutPeriod(String(device.SyncTimeoutPeriod || 30));
        setError(null);
        setIsSaving(false);
    }, [device, open]);

    const handleOpenChange = (nextOpen: boolean) => {
        if (isSaving) return;
        onOpenChange(nextOpen);
    };

    const handleSave = async () => {
        if (!device) return;
        const trimmedName = name.trim();
        const timeoutPeriod = Number(syncTimeoutPeriod);

        if (!trimmedName) {
            setError("Device name is required.");
            return;
        }

        if (
            syncTimeout &&
            (!Number.isFinite(timeoutPeriod) ||
                !Number.isInteger(timeoutPeriod) ||
                timeoutPeriod < 1)
        ) {
            setError("Sync timeout must be a whole number greater than 0.");
            return;
        }

        setError(null);
        setIsSaving(true);

        // Wait for UI to update
        await new Promise((resolve) => setTimeout(resolve, 200));

        try {
            await onSave({
                ID: device.ID,
                Name: trimmedName,
                AutoConnect: autoConnect,
                AutoSync: autoSync,
                SyncTimeout: syncTimeout,
                SyncTimeoutPeriod:
                    Number.isFinite(timeoutPeriod) &&
                    Number.isInteger(timeoutPeriod) &&
                    timeoutPeriod > 0
                        ? timeoutPeriod
                        : device.SyncTimeoutPeriod || 30,
            });
            onOpenChange(false);
        } catch (err) {
            setError(
                err instanceof Error
                    ? err.message
                    : "Failed to save device configuration.",
            );
        } finally {
            setIsSaving(false);
        }
    };

    const statusLabel = syncStatus?.label ?? "Live status unknown";

    return (
        <Dialog open={open} onOpenChange={handleOpenChange}>
            <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
                <DialogHeader>
                    <DialogTitle>Edit device</DialogTitle>
                    <DialogDescription>
                        Update identity and sync preferences for this linked
                        device.
                    </DialogDescription>
                </DialogHeader>

                {device ? (
                    <div className="space-y-5">
                        <div className="flex items-center gap-3 rounded-lg border border-border p-3">
                            <div className="flex h-10 w-10 items-center justify-center rounded-md bg-primary/10 text-primary">
                                {(() => {
                                    const Icon =
                                        deviceIcons[
                                            inferDeviceType(device.Name)
                                        ];
                                    return <Icon className="h-5 w-5" />;
                                })()}
                            </div>
                            <div className="min-w-0 flex-1">
                                <p className="truncate text-sm font-medium">
                                    {device.Name || "Unnamed Device"}
                                </p>
                                <p
                                    className={cn(
                                        "text-xs",
                                        syncStatus?.state === "error"
                                            ? "text-destructive"
                                            : "text-muted-foreground",
                                    )}
                                >
                                    {statusLabel}
                                </p>
                            </div>
                            <Badge
                                variant={
                                    syncStatus?.state === "error"
                                        ? "destructive"
                                        : "secondary"
                                }
                            >
                                {syncStatus?.state === "error"
                                    ? "Error"
                                    : "Linked"}
                            </Badge>
                        </div>

                        <section className="space-y-3">
                            <div>
                                <h3 className="text-sm font-medium">
                                    Identity
                                </h3>
                                <p className="text-sm text-muted-foreground">
                                    Name shown in linked device lists and sync
                                    messages.
                                </p>
                            </div>
                            <DeviceField
                                id={`device-name-${device.ID}`}
                                label="Display name"
                                value={name}
                                onChange={setName}
                                disabled={isSaving}
                            />
                        </section>

                        <section className="space-y-3">
                            <div>
                                <h3 className="text-sm font-medium">Sync</h3>
                                <p className="text-sm text-muted-foreground">
                                    Control how this device connects during
                                    sync.
                                </p>
                            </div>
                            <DeviceToggleRow
                                id={`device-auto-connect-${device.ID}`}
                                label="Connect automatically"
                                description="Connect automatically when both devices are reachable."
                                checked={autoConnect}
                                disabled={isSaving}
                                onCheckedChange={setAutoConnect}
                            />
                            <DeviceToggleRow
                                id={`device-auto-sync-${device.ID}`}
                                label="Sync automatically"
                                description="Sync when you connect and whenever either vault changes."
                                checked={autoSync}
                                disabled={isSaving}
                                onCheckedChange={setAutoSync}
                            />
                            <DeviceToggleRow
                                id={`device-sync-timeout-${device.ID}`}
                                label="Disconnect after inactivity"
                                description="Close stale sync connections after the timeout period."
                                checked={syncTimeout}
                                disabled={isSaving}
                                onCheckedChange={setSyncTimeout}
                            />
                            <DeviceField
                                id={`device-sync-timeout-period-${device.ID}`}
                                label="Timeout seconds"
                                type="number"
                                min={1}
                                value={syncTimeoutPeriod}
                                onChange={setSyncTimeoutPeriod}
                                disabled={isSaving || !syncTimeout}
                            />
                        </section>

                        <Separator />

                        <section className="grid gap-3 text-sm sm:grid-cols-2">
                            <div>
                                <p className="text-muted-foreground">
                                    Device ID
                                </p>
                                <p className="truncate font-mono text-xs">
                                    {device.ID}
                                </p>
                            </div>
                            <div>
                                <p className="text-muted-foreground">Sync ID</p>
                                <p className="truncate font-mono text-xs">
                                    {device.SyncID || "Not set"}
                                </p>
                            </div>
                            <div>
                                <p className="text-muted-foreground">Linked</p>
                                <p>
                                    {formatDateTime(
                                        new Date(device.LinkedAtTimestamp),
                                    )}
                                </p>
                            </div>
                            <div>
                                <p className="text-muted-foreground">
                                    Last sync
                                </p>
                                <p>
                                    {device.LastSync
                                        ? formatDateTime(
                                              new Date(device.LastSync),
                                          )
                                        : "Never synced"}
                                </p>
                            </div>
                        </section>

                        {error ? (
                            <p
                                className="text-sm text-destructive"
                                role="alert"
                            >
                                {error}
                            </p>
                        ) : null}
                    </div>
                ) : null}

                <DialogFooter>
                    <Button
                        type="button"
                        variant="outline"
                        disabled={isSaving}
                        onClick={() => handleOpenChange(false)}
                    >
                        Cancel
                    </Button>
                    <Button
                        type="button"
                        disabled={isSaving || !device}
                        onClick={() => {
                            void handleSave();
                        }}
                    >
                        {isSaving ? "Saving..." : "Save changes"}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

function DeviceItem({
    device,
    syncConnectionController,
    connectionStatus,
    syncing,
    onEditDevice,
    onRemoveDevice,
    onViewDetails,
}: {
    device: LinkedDevice;
    syncConnectionController: SyncConnectionController;
    connectionStatus: DeviceConnectionStatus;
    syncing: boolean;
    onEditDevice: () => void;
    onRemoveDevice: () => void;
    onViewDetails: () => void;
}) {
    const Icon = deviceIcons[inferDeviceType(device.Name)];
    const { signalingServerStatus, webRTCStatus, lastSync } = connectionStatus;

    const lastSyncTime = lastSync && formatLastSync(lastSync);
    const connectionDisplay = getDeviceConnectionDisplay({
        webRTCStatus,
        signalingServerStatus,
        lastSyncLabel: lastSyncTime ? `synced ${lastSyncTime}` : "never synced",
    });
    const isConnecting =
        webRTCStatus === WebRTCStatus.Connecting ||
        signalingServerStatus === SignalingStatus.Connecting;
    const canSync = webRTCStatus === WebRTCStatus.Connected;

    return (
        <ContextMenu>
            <ContextMenuTrigger asChild>
                <div
                    key={device.ID}
                    className="hover:bg-sidebar-accent group grid cursor-pointer select-none grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 rounded-lg px-3 py-2.5 transition-colors"
                >
                    <div className="relative">
                        <div
                            className={cn(
                                "flex h-8 w-8 items-center justify-center rounded-md",
                                connectionDisplay.tone === "connected"
                                    ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
                                    : connectionDisplay.tone === "connecting"
                                      ? "bg-amber-500/10 text-amber-600 dark:text-amber-400"
                                      : connectionDisplay.tone === "error"
                                        ? "bg-destructive/10 text-destructive"
                                        : "bg-muted text-muted-foreground",
                            )}
                        >
                            <Icon className="h-4 w-4" />
                        </div>
                        {isCustomSignaling(device) && (
                            <span
                                title="Uses custom signaling"
                                className="bg-sidebar absolute -right-1 -top-1 rounded-sm p-0.5"
                            >
                                <Server
                                    className="h-3 w-3 text-muted-foreground"
                                    aria-label="Uses custom signaling"
                                />
                            </span>
                        )}
                        <div
                            className={cn(
                                "border-sidebar absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2",
                                connectionDisplay.tone === "connected"
                                    ? "bg-emerald-500"
                                    : connectionDisplay.tone === "connecting"
                                      ? "bg-amber-500"
                                      : connectionDisplay.tone === "error"
                                        ? "bg-destructive"
                                        : "bg-muted-foreground",
                            )}
                        />
                    </div>

                    <div className="min-w-0 flex-1">
                        <button
                            type="button"
                            onClick={onViewDetails}
                            className="block max-w-full text-left"
                        >
                            <p
                                className="truncate text-sm font-medium text-foreground"
                                title={device.Name || "Unnamed Device"}
                            >
                                {device.Name || "Unnamed Device"}
                            </p>
                        </button>
                        <p
                            className={cn(
                                "text-xs",
                                connectionDisplay.tone === "error"
                                    ? "text-destructive"
                                    : connectionDisplay.tone === "connecting"
                                      ? "text-amber-600 dark:text-amber-400"
                                      : "text-muted-foreground",
                            )}
                            title={connectionDisplay.title}
                        >
                            {syncing ? (
                                "Syncing…"
                            ) : canSync && lastSyncTime ? (
                                <>
                                    <span className="sr-only">Connected. </span>
                                    Synced {lastSyncTime}
                                </>
                            ) : (
                                connectionDisplay.label
                            )}
                        </p>
                    </div>

                    <ContextMenuButton
                        icon={MoreVertical}
                        className="h-6 w-6 justify-self-end opacity-70 transition-opacity hover:opacity-100 focus-visible:opacity-100"
                        aria-label={`Actions for ${device.Name || "device"}`}
                    />
                </div>
            </ContextMenuTrigger>
            <ContextMenuContent
                className="w-48"
                onCloseAutoFocus={(e) => e.preventDefault()}
            >
                {/* Connect to device */}
                {webRTCStatus !== WebRTCStatus.Connected ? (
                    <ContextMenuItem
                        shortcut="c"
                        onClick={() => {
                            syncConnectionController.connectDevice(device.ID);
                        }}
                        disabled={isConnecting}
                    >
                        <ArrowRightToLine />
                        Connect
                    </ContextMenuItem>
                ) : null}

                <ContextMenuItem
                    shortcut="s"
                    disabled={!canSync || isConnecting || syncing}
                    onClick={() => {
                        syncConnectionController.transmitSyncHello(device.ID);
                    }}
                >
                    <RefreshCw
                        className={isConnecting ? "animate-spin" : undefined}
                    />
                    Sync now
                </ContextMenuItem>
                <ContextMenuItem shortcut="v" onSelect={onViewDetails}>
                    View details
                </ContextMenuItem>
                <ContextMenuItem shortcut="e" onSelect={onEditDevice}>
                    Edit name and sync settings
                </ContextMenuItem>
                <ContextMenuSeparator />
                <ContextMenuItem
                    shortcut="d"
                    className="text-destructive"
                    onSelect={onRemoveDevice}
                >
                    Remove device…
                </ContextMenuItem>
            </ContextMenuContent>
        </ContextMenu>
    );
}

export function DeviceSidebar({
    vaultName,
    vaultDescription,
    devices,
    onEditDevice,
    onOpenVaultSettings,
    onOpenAccountDialog,
    onManageDevices,
    onCreateInvitation,
    onReceiveInvitation,
    accountButtonLabel = "Account",
    accountButtonClassName,
    showSubscriptionCta = false,
    subscriptionCtaVariant = "signup",
    onOpenPasswordGenerator,
    onOpenSecurityReport,
    onOpenSharedLinks,
    onOpenBackup,
    vaultId,
    vaultBlob,
    activeView,
    activeAgentId = null,
    onOpenAgent,
    onConnectAgent,
    onOpenAgentRelaySettings,
    onLockVault,
    signalingConfig,
    onSaveSignalingConfig,
    syncConnectionController,
    deviceConnectionStatuses,
    isMobile,
    onClose,
}: DeviceSidebarProps) {
    const [signalingConfigOpen, setSignalingConfigOpen] = useState(false);
    const [syncingID, setSyncingID] = useState<string | null>(null);
    const connected = devices.filter(
        (device) =>
            deviceConnectionStatuses[device.ID]?.webRTCStatus ===
            WebRTCStatus.Connected,
    );
    const canSyncAll = connected.length > 0 && syncingID === null;
    const syncAll = async () => {
        try {
            const results = await syncConnectionController.syncConnected(
                connected.map((device) => device.ID),
                {
                    all: true,
                    progress: (id, status) => {
                        if (status === "Syncing") setSyncingID(id);
                    },
                },
            );
            if (!results.size) return;
            const missed = connected
                .filter((device) => !results.get(device.ID))
                .map((device) => device.Name || "Unnamed Device");
            if (missed.length) {
                toast.error(
                    `Could not confirm sync with ${missed.join(", ")}.`,
                );
            } else {
                toast.success("Synced all connected devices.");
            }
        } finally {
            setSyncingID(null);
        }
    };

    const cloudServicesEnabled = isCloudServicesEnabled();

    const handleSidebarAction = (action?: () => void) => {
        if (!action) return;
        action();
        onClose?.();
    };

    const handleAccountAction = () => {
        handleSidebarAction(onOpenAccountDialog);
    };

    return (
        <aside
            className={cn(
                "bg-sidebar flex h-svh flex-col",
                !isMobile && "border-border border-r w-64",
            )}
        >
            {/* Header */}
            <div className="border-sidebar-border border-b p-4">
                <div className="flex items-center gap-3">
                    <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-primary/20 bg-primary/10">
                        <Image
                            src="/images/cryptex-vault-logo.svg"
                            alt=""
                            aria-hidden="true"
                            width={20}
                            height={20}
                            className="h-5 w-5"
                        />
                    </div>
                    <div>
                        <h1 className="text-sm font-semibold text-foreground">
                            {vaultName}
                        </h1>
                        {vaultDescription ? (
                            <p
                                className="line-clamp-2 text-xs text-muted-foreground"
                                title={vaultDescription}
                            >
                                {vaultDescription}
                            </p>
                        ) : null}
                    </div>
                </div>
            </div>

            <div className="border-sidebar-border border-b p-2">
                <Button
                    variant="ghost"
                    className={cn(
                        "hover:bg-sidebar-accent/70 h-9 w-full justify-start gap-2 rounded-md text-xs text-muted-foreground transition-all hover:text-foreground",
                        activeView === "security-report" &&
                            "bg-sidebar-accent text-foreground",
                    )}
                    onClick={() => handleSidebarAction(onOpenSecurityReport)}
                    aria-current={
                        activeView === "security-report" ? "page" : undefined
                    }
                >
                    <ShieldCheck className="h-3.5 w-3.5" />
                    Security Report
                </Button>
                {onOpenSharedLinks ? (
                    <Button
                        variant="ghost"
                        className={cn(
                            "hover:bg-sidebar-accent/70 h-9 w-full justify-start gap-2 rounded-md text-xs text-muted-foreground transition-all hover:text-foreground",
                            activeView === "shared-links" &&
                                "bg-sidebar-accent text-foreground",
                        )}
                        onClick={() => handleSidebarAction(onOpenSharedLinks)}
                        aria-current={
                            activeView === "shared-links" ? "page" : undefined
                        }
                    >
                        <Link2 className="h-3.5 w-3.5" />
                        Shared Links
                    </Button>
                ) : null}
                <BackupSidebarEntry
                    vaultId={vaultId}
                    vaultBlob={vaultBlob}
                    active={activeView === "backups"}
                    onOpen={() => handleSidebarAction(onOpenBackup)}
                />
            </div>

            {/* Devices section */}
            <div className="flex flex-1 flex-col overflow-hidden">
                <div className="flex items-center justify-between pb-1 pl-4 pr-2.5 pt-3 md:pr-3.5">
                    <TooltipProvider delayDuration={250}>
                        <Tooltip>
                            <TooltipTrigger asChild>
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    className="-ml-1 h-9 gap-0.5 px-1 uppercase tracking-wider text-muted-foreground hover:text-foreground md:h-7 [&_svg]:size-3.5"
                                    aria-label="Manage linked devices"
                                    onClick={() =>
                                        handleSidebarAction(onManageDevices)
                                    }
                                >
                                    Linked Devices
                                    <ChevronRight className="-translate-y-[0.125em]" />
                                </Button>
                            </TooltipTrigger>
                            <TooltipContent>Manage devices</TooltipContent>
                        </Tooltip>
                        <div className="flex items-center">
                            {devices.length > 0 && (
                                <Tooltip>
                                    <TooltipTrigger asChild>
                                        <Button
                                            variant="ghost"
                                            size="icon"
                                            className="h-9 w-9 aria-disabled:cursor-not-allowed aria-disabled:opacity-50 aria-disabled:hover:bg-transparent md:h-7 md:w-7"
                                            aria-label="Sync all"
                                            aria-disabled={!canSyncAll}
                                            aria-busy={syncingID !== null}
                                            onClick={
                                                canSyncAll ? syncAll : undefined
                                            }
                                        >
                                            <RefreshCw
                                                className={cn(
                                                    syncingID &&
                                                        "motion-safe:animate-spin",
                                                )}
                                            />
                                        </Button>
                                    </TooltipTrigger>
                                    <TooltipContent>
                                        {connected.length
                                            ? "Sync all connected devices"
                                            : "No devices connected"}
                                    </TooltipContent>
                                </Tooltip>
                            )}
                            <Tooltip>
                                <TooltipTrigger asChild>
                                    <Button
                                        variant="ghost"
                                        size="icon"
                                        className="h-9 w-9 md:h-7 md:w-7"
                                        onClick={() =>
                                            setSignalingConfigOpen(true)
                                        }
                                        aria-label="Configure vault signaling"
                                    >
                                        <Settings className="h-3.5 w-3.5" />
                                    </Button>
                                </TooltipTrigger>
                                <TooltipContent>
                                    Configure linking
                                </TooltipContent>
                            </Tooltip>
                            <DropdownMenu>
                                <Tooltip>
                                    <TooltipTrigger asChild>
                                        <DropdownMenuTrigger asChild>
                                            <Button
                                                variant="ghost"
                                                size="icon"
                                                className="h-9 w-9 md:h-7 md:w-7"
                                                aria-label="Link new device"
                                            >
                                                <Plus className="h-3.5 w-3.5" />
                                            </Button>
                                        </DropdownMenuTrigger>
                                    </TooltipTrigger>
                                    <TooltipContent>
                                        Link new device
                                    </TooltipContent>
                                </Tooltip>
                                <DropdownMenuContent
                                    align="end"
                                    className="w-80 max-w-[calc(100vw-2rem)]"
                                    // Avoid focus moving back to the trigger while we open a Dialog; fights Radix focus/scroll-lock.
                                    onCloseAutoFocus={(e) => e.preventDefault()}
                                >
                                    <DropdownMenuItem
                                        onSelect={onCreateInvitation}
                                        className="flex-col items-start gap-0.5 py-2"
                                    >
                                        <span>Create invitation</span>
                                        <span className="text-xs leading-relaxed text-muted-foreground">
                                            Show a QR code or save an invitation
                                            file.
                                        </span>
                                    </DropdownMenuItem>
                                    <DropdownMenuItem
                                        onSelect={onReceiveInvitation}
                                        className="flex-col items-start gap-0.5 py-2"
                                    >
                                        <span>Use invitation</span>
                                        <span className="text-xs leading-relaxed text-muted-foreground">
                                            Scan a QR code or open an invitation
                                            file.
                                        </span>
                                    </DropdownMenuItem>
                                </DropdownMenuContent>
                            </DropdownMenu>
                        </div>
                    </TooltipProvider>
                </div>

                <ScrollArea className="flex-1 px-2">
                    <div className="space-y-1 pb-4">
                        {devices.map((device) => {
                            const connectionStatus = deviceConnectionStatuses[
                                device.ID
                            ] ?? {
                                signalingServerStatus:
                                    syncConnectionController.getSignalingStatus(
                                        device.SignalingServerID,
                                    ),
                                webRTCStatus:
                                    syncConnectionController.getWebRTCStatus(
                                        device.ID,
                                    ),
                                lastSync: device.LastSync
                                    ? new Date(device.LastSync)
                                    : null,
                            };

                            return (
                                <DeviceItem
                                    key={device.ID}
                                    device={device}
                                    syncConnectionController={
                                        syncConnectionController
                                    }
                                    connectionStatus={connectionStatus}
                                    syncing={syncingID === device.ID}
                                    onEditDevice={() =>
                                        handleSidebarAction(() =>
                                            onEditDevice(device),
                                        )
                                    }
                                    onRemoveDevice={() =>
                                        handleSidebarAction(() =>
                                            onManageDevices(
                                                device.ID,
                                                "remove",
                                            ),
                                        )
                                    }
                                    onViewDetails={() =>
                                        handleSidebarAction(() =>
                                            onManageDevices(device.ID),
                                        )
                                    }
                                />
                            );
                        })}
                    </div>
                    {onOpenAgent &&
                    onConnectAgent &&
                    onOpenAgentRelaySettings ? (
                        <ConnectedAgentsSection
                            activeAgentId={
                                activeView === "agent" ? activeAgentId : null
                            }
                            onOpenAgent={(agentId) =>
                                handleSidebarAction(() => onOpenAgent(agentId))
                            }
                            onConnectAgent={() =>
                                handleSidebarAction(onConnectAgent)
                            }
                            onOpenRelaySettings={() =>
                                handleSidebarAction(onOpenAgentRelaySettings)
                            }
                        />
                    ) : null}
                </ScrollArea>
            </div>

            <div className="border-sidebar-border border-t p-2">
                {cloudServicesEnabled && (
                    <SubscriptionCtaPopover
                        enabled={showSubscriptionCta}
                        variant={subscriptionCtaVariant}
                        isMobile={isMobile}
                        buttonLabel={accountButtonLabel}
                        buttonClassName={accountButtonClassName}
                        onAccountAction={handleAccountAction}
                    />
                )}
                <Button
                    variant="ghost"
                    className="hover:bg-sidebar-accent/70 h-9 w-full justify-start gap-2 rounded-md text-xs text-muted-foreground transition-all hover:text-foreground"
                    onClick={() => handleSidebarAction(onOpenPasswordGenerator)}
                >
                    <Dices className="h-3.5 w-3.5" />
                    Password Generator
                </Button>
                <Button
                    variant="ghost"
                    className={cn(
                        "hover:bg-sidebar-accent/70 h-9 w-full justify-start gap-2 rounded-md text-xs text-muted-foreground transition-all hover:text-foreground",
                        activeView === "vault-settings" &&
                            "bg-sidebar-accent text-foreground",
                    )}
                    onClick={() => handleSidebarAction(onOpenVaultSettings)}
                    aria-current={
                        activeView === "vault-settings" ? "page" : undefined
                    }
                >
                    <Settings className="h-3.5 w-3.5" />
                    Vault Settings
                </Button>
                <Button
                    variant="ghost"
                    className="hover:bg-sidebar-accent/70 h-9 w-full justify-start gap-2 rounded-md text-xs text-muted-foreground transition-all hover:text-destructive"
                    onClick={() => handleSidebarAction(onLockVault)}
                >
                    <Lock className="h-3.5 w-3.5" />
                    Lock Vault
                </Button>
            </div>
            <VaultSignalingConfigDialog
                open={signalingConfigOpen}
                onOpenChange={setSignalingConfigOpen}
                stunServers={signalingConfig.stunServers}
                turnServers={signalingConfig.turnServers}
                signalingServers={signalingConfig.signalingServers}
                devices={devices}
                onSave={onSaveSignalingConfig}
            />
        </aside>
    );
}
