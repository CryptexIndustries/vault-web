import { useState, useEffect, useRef } from "react";
import {
    Globe,
    User,
    Key,
    Link,
    Clock,
    Shield,
    Copy,
    Eye,
    EyeOff,
    ExternalLink,
    Edit2,
    Trash2,
    FileText,
    Plus,
    Fingerprint,
    Check,
    Link2,
    KeyRound,
    FileKey,
    Hash,
    Download,
    AlertTriangle,
    MessageSquare,
    Loader2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import {
    Tooltip,
    TooltipContent,
    TooltipProvider,
    TooltipTrigger,
} from "@/components/ui/tooltip";
import {
    VaultCredential,
    calculateTOTP,
} from "@cryptex-industries/vault-core/vault-utils/vault";
import {
    CustomFieldType,
    ItemType,
    type SSHKeyData,
} from "@cryptex-industries/vault-core/proto";
import {
    isWeakSSHKey,
    sshKeyFileName,
    sshPublicKeyLine,
    WEAK_RSA_BITS,
} from "@cryptex-industries/vault-core/vault-utils/ssh-key-info";
import { cn } from "@/lib/utils";
import { CredentialConstants } from "@/utils/consts";
import { normalizeCredentialUrl } from "@/utils/credential-url";
import { copySecretToClipboard, copyToClipboard } from "@/utils/clipboard";
import { PasswordStrengthMeter } from "@/components/vault-security/password-strength-meter";
import { SSHKeyDownloadDialog } from "@/components/vault-dashboard/ssh-key-download-dialog";
import { toast } from "sonner";
import {
    downloadTextFile,
    getSSHKeyInfo,
    runSSHKeyTaskInWorker,
} from "@/utils/ssh-key";

interface CredentialDetailProps {
    credential: VaultCredential | null;
    onEdit: (credential: VaultCredential) => void;
    isMobile?: boolean;
    onOpenUrl: (url: string) => void;
    onDeleteCredential: (credential: VaultCredential) => void;
    /** Opens the one-time share dialog. Hidden when not provided. */
    onShare?: (credential: VaultCredential) => void;
    directoryName: string;
}

function parseTags(tags?: string): string[] {
    if (!tags) return [];
    return tags
        .split(CredentialConstants.TAG_SEPARATOR)
        .map((tag) => tag.trim())
        .filter(Boolean);
}

const MAX_VISIBLE_TAGS = 3;

function CopyableField({
    label,
    value,
    icon: Icon,
    isPassword = false,
    showStrengthMeter = false,
    onOpenUrl = null,
    isCopied,
    onCopy,
}: {
    label: string;
    value: string;
    icon: React.ElementType;
    isPassword?: boolean;
    showStrengthMeter?: boolean;
    onOpenUrl?: (() => void) | null;
    isCopied: boolean;
    onCopy: () => void;
}) {
    const [showPassword, setShowPassword] = useState(false);

    return (
        <div className="group min-w-0">
            <div className="mb-1.5 flex items-center justify-between">
                <span className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                    {label}
                </span>
            </div>
            <div className="flex min-w-0 items-center gap-2 overflow-hidden rounded-lg border border-border bg-muted/50 p-3 transition-colors group-hover:border-primary/30">
                <Icon className="h-4 w-4 flex-shrink-0 text-muted-foreground" />
                <span
                    className={cn(
                        "block min-w-0 flex-1 overflow-hidden break-all font-mono text-sm text-foreground",
                        isPassword && !showPassword && "tracking-[0.25em]",
                    )}
                >
                    {isPassword && !showPassword ? "••••••••••••" : value}
                </span>
                <div className="flex shrink-0 items-center gap-1">
                    {isPassword && (
                        <TooltipProvider>
                            <Tooltip>
                                <TooltipTrigger asChild>
                                    <Button
                                        variant="ghost"
                                        size="icon"
                                        onClick={() =>
                                            setShowPassword(!showPassword)
                                        }
                                        className="h-7 w-7"
                                        aria-label={`${showPassword ? "Hide" : "Show"} ${label.toLowerCase()}`}
                                    >
                                        {showPassword ? (
                                            <EyeOff className="h-3.5 w-3.5" />
                                        ) : (
                                            <Eye className="h-3.5 w-3.5" />
                                        )}
                                    </Button>
                                </TooltipTrigger>
                                <TooltipContent>
                                    {showPassword ? "Hide" : "Show"}
                                </TooltipContent>
                            </Tooltip>
                        </TooltipProvider>
                    )}
                    {onOpenUrl && (
                        <TooltipProvider>
                            <Tooltip>
                                <TooltipTrigger asChild>
                                    <Button
                                        variant="ghost"
                                        size="icon"
                                        aria-label="Open website"
                                        onClick={onOpenUrl}
                                        className="h-7 w-7"
                                    >
                                        <ExternalLink className="h-3.5 w-3.5" />
                                    </Button>
                                </TooltipTrigger>
                                <TooltipContent>Open website</TooltipContent>
                            </Tooltip>
                        </TooltipProvider>
                    )}
                    <TooltipProvider>
                        <Tooltip>
                            <TooltipTrigger asChild>
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    onClick={onCopy}
                                    className={cn(
                                        "h-7 w-7",
                                        isCopied && "text-primary",
                                    )}
                                    aria-label={`Copy ${label.toLowerCase()}`}
                                >
                                    <Copy className="h-3.5 w-3.5" />
                                </Button>
                            </TooltipTrigger>
                            <TooltipContent>
                                {isCopied ? "Copied!" : "Copy"}
                            </TooltipContent>
                        </Tooltip>
                    </TooltipProvider>
                </div>
            </div>
            {showStrengthMeter && value.length > 0 ? (
                <PasswordStrengthMeter
                    password={value}
                    showSuggestions={false}
                    className="mt-2"
                />
            ) : null}
        </div>
    );
}

function TOTPField({ credential }: { credential: VaultCredential }) {
    const [timeLeft, setTimeLeft] = useState(30);
    const [period, setPeriod] = useState(30);
    const [totpCode, setTotpCode] = useState("------");
    const [isCopied, setIsCopied] = useState(false);

    useEffect(() => {
        const update = () => {
            if (!credential.TOTP?.Secret) {
                setTotpCode("------");
                return;
            }

            try {
                const { code, timeRemaining, period } = calculateTOTP(
                    credential.TOTP,
                );
                setTotpCode(code);
                setTimeLeft(timeRemaining);
                setPeriod(period);
            } catch {
                setTotpCode("------");
            }
        };

        update();
        const interval = setInterval(() => {
            update();
        }, 1000);
        return () => clearInterval(interval);
    }, [credential]);

    const handleCopy = () => {
        if (!credential.TOTP || totpCode === "------") return;
        const { code } = calculateTOTP(credential.TOTP);
        void copySecretToClipboard(code).then((copied) => {
            if (!copied) return;
            setIsCopied(true);
            setTimeout(() => setIsCopied(false), 2000);
        });
    };

    const progress = Math.max(0, Math.min(1, timeLeft / period));

    return (
        <div className="group">
            <div className="mb-1.5 flex items-center justify-between">
                <span className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                    Two-Factor Code
                </span>
                <div className="flex items-center gap-1.5">
                    <div
                        className={cn(
                            "h-1.5 w-1.5 rounded-full",
                            timeLeft > 10
                                ? "bg-primary"
                                : "bg-destructive animate-pulse",
                        )}
                    />
                    <span
                        className={cn(
                            "font-mono text-xs",
                            timeLeft > 10
                                ? "text-muted-foreground"
                                : "text-destructive",
                        )}
                    >
                        {timeLeft}s
                    </span>
                </div>
            </div>
            <div className="flex items-center gap-2 overflow-hidden rounded-lg border border-primary/20 bg-primary/5 p-3">
                <Shield className="h-4 w-4 flex-shrink-0 text-primary" />
                <span className="min-w-0 flex-1 overflow-hidden font-mono text-lg font-semibold tracking-[0.25em] text-primary">
                    {totpCode.slice(0, 3)} {totpCode.slice(3)}
                </span>
                <div className="flex items-center gap-2">
                    <div className="relative h-8 w-8">
                        <svg className="h-8 w-8 -rotate-90" viewBox="0 0 32 32">
                            <circle
                                cx="16"
                                cy="16"
                                r="14"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="2"
                                className="text-muted"
                            />
                            <circle
                                cx="16"
                                cy="16"
                                r="14"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="2"
                                strokeDasharray={`${progress * 88} 88`}
                                className={
                                    timeLeft > 10
                                        ? "text-primary"
                                        : "text-destructive"
                                }
                            />
                        </svg>
                    </div>
                    <TooltipProvider>
                        <Tooltip>
                            <TooltipTrigger asChild>
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    onClick={handleCopy}
                                    aria-label="Copy authenticator code"
                                    className={cn(
                                        "h-7 w-7",
                                        isCopied && "text-primary",
                                    )}
                                >
                                    <Copy className="h-3.5 w-3.5" />
                                </Button>
                            </TooltipTrigger>
                            <TooltipContent>
                                {isCopied ? "Copied!" : "Copy code"}
                            </TooltipContent>
                        </Tooltip>
                    </TooltipProvider>
                </div>
            </div>
        </div>
    );
}

function PasskeyDetails({
    credential,
    copiedField,
    onCopy,
    onOpenUrl,
}: {
    credential: VaultCredential & {
        Passkey: NonNullable<VaultCredential["Passkey"]>;
    };
    copiedField: string | null;
    onCopy: (field: string, value: string) => void;
    onOpenUrl: () => void;
}) {
    return (
        <div className="space-y-4 rounded-lg border border-primary/20 bg-primary/5 p-4">
            <div className="flex min-w-0 items-start gap-3">
                <Fingerprint className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
                <div className="min-w-0">
                    <p className="text-sm font-medium">Passwordless sign-in</p>
                    <p className="mt-1 break-all text-xs leading-relaxed text-muted-foreground">
                        Cryptex Vault will offer this passkey when{" "}
                        {credential.Passkey.RPID} requests it.
                    </p>
                </div>
            </div>
            <CopyableField
                label="Passkey account"
                value={
                    credential.Passkey.UserDisplayName ||
                    credential.Passkey.UserName
                }
                icon={User}
                isCopied={copiedField === "passkey-account"}
                onCopy={() =>
                    onCopy("passkey-account", credential.Passkey.UserName)
                }
            />
            <CopyableField
                label="Relying party"
                value={credential.Passkey.RPID}
                icon={Link}
                isCopied={copiedField === "rp-id"}
                onCopy={() => onCopy("rp-id", credential.Passkey.RPID)}
                onOpenUrl={onOpenUrl}
            />
            <div className="flex items-center justify-between rounded-lg border border-border bg-muted/50 p-3 text-sm">
                <span className="text-muted-foreground">Credential</span>
                <span className="font-mono text-xs">
                    •••• {credential.Passkey.CredentialID.slice(-8)}
                </span>
            </div>
        </div>
    );
}

function FieldLabel({ children }: { children: React.ReactNode }) {
    return (
        <div className="mb-1.5 flex items-center justify-between">
            <span className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                {children}
            </span>
        </div>
    );
}

function IconAction({
    label,
    tooltip,
    onClick,
    active = false,
    disabled = false,
    children,
}: {
    label: string;
    tooltip: string;
    onClick: () => void;
    active?: boolean;
    disabled?: boolean;
    children: React.ReactNode;
}) {
    return (
        <TooltipProvider>
            <Tooltip>
                <TooltipTrigger asChild>
                    <Button
                        variant="ghost"
                        size="icon"
                        onClick={onClick}
                        disabled={disabled}
                        className={cn("h-7 w-7", active && "text-primary")}
                        aria-label={label}
                    >
                        {children}
                    </Button>
                </TooltipTrigger>
                <TooltipContent>{tooltip}</TooltipContent>
            </Tooltip>
        </TooltipProvider>
    );
}

/** The private key, hidden until revealed like a password. */
function SSHPrivateKeyField({
    sshKey,
    isCopied,
    onCopy,
}: {
    sshKey: SSHKeyData;
    isCopied: boolean;
    onCopy: (value: string) => void;
}) {
    const [revealed, setRevealed] = useState<string | null>(null);
    const [loading, setLoading] = useState<"reveal" | "copy" | null>(null);
    const abortRef = useRef<AbortController | null>(null);

    useEffect(() => () => abortRef.current?.abort(), []);

    // Reveal and copy use the OpenSSH file with the current comment.
    const exportKey = async (action: "reveal" | "copy") => {
        abortRef.current?.abort();
        const controller = new AbortController();
        abortRef.current = controller;
        setLoading(action);
        const result = await runSSHKeyTaskInWorker(
            { kind: "export", data: sshKey },
            { signal: controller.signal },
        );
        if (controller.signal.aborted) return null;
        abortRef.current = null;
        setLoading(null);
        if (result.ok && result.kind === "export") return result.text;
        toast.error(
            result.ok ? "The private key could not be loaded." : result.message,
        );
        return null;
    };

    const toggleReveal = async () => {
        if (revealed !== null) {
            setRevealed(null);
            return;
        }
        const text = await exportKey("reveal");
        if (text !== null) setRevealed(text);
    };

    const copy = async () => {
        const text = revealed ?? (await exportKey("copy"));
        if (text !== null) onCopy(text);
    };

    return (
        <div className="group min-w-0">
            <FieldLabel>Private key</FieldLabel>
            <div className="flex min-w-0 items-start gap-2 overflow-hidden rounded-lg border border-border bg-muted/50 p-3 transition-colors group-hover:border-primary/30">
                <Key className="mt-1.5 h-4 w-4 flex-shrink-0 text-muted-foreground" />
                {revealed === null ? (
                    <span className="mt-1 block min-w-0 flex-1 font-mono text-sm tracking-[0.25em] text-foreground">
                        ••••••••••••
                    </span>
                ) : (
                    <pre
                        className="max-h-48 min-w-0 flex-1 overflow-auto whitespace-pre font-mono text-xs leading-relaxed text-foreground"
                        aria-label="Private key"
                    >
                        {revealed}
                    </pre>
                )}
                <div className="flex shrink-0 items-center gap-1">
                    <IconAction
                        label={`${revealed === null ? "Show" : "Hide"} private key`}
                        tooltip={revealed === null ? "Show" : "Hide"}
                        onClick={() => void toggleReveal()}
                        disabled={loading !== null}
                    >
                        {loading === "reveal" ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : revealed === null ? (
                            <Eye className="h-3.5 w-3.5" />
                        ) : (
                            <EyeOff className="h-3.5 w-3.5" />
                        )}
                    </IconAction>
                    <IconAction
                        label="Copy private key"
                        tooltip={isCopied ? "Copied!" : "Copy"}
                        active={isCopied}
                        onClick={() => void copy()}
                        disabled={loading !== null}
                    >
                        {loading === "copy" ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                            <Copy className="h-3.5 w-3.5" />
                        )}
                    </IconAction>
                </div>
            </div>
        </div>
    );
}

function SSHKeyDetails({
    credential,
    sshKey,
    copiedField,
    onCopy,
}: {
    credential: VaultCredential;
    sshKey: SSHKeyData;
    copiedField: string | null;
    onCopy: (field: string, value: string, secret?: boolean) => void;
}) {
    const [isDownloadOpen, setIsDownloadOpen] = useState(false);
    const info = getSSHKeyInfo(sshKey);
    const publicKeyLine = sshPublicKeyLine(sshKey);
    const fileName = sshKeyFileName(credential.Name);

    return (
        <>
            <SSHPrivateKeyField
                key={credential.ID}
                sshKey={sshKey}
                isCopied={copiedField === "ssh-private-key"}
                onCopy={(value) => onCopy("ssh-private-key", value, true)}
            />

            <Button
                variant="outline"
                className="w-full gap-2"
                onClick={() => setIsDownloadOpen(true)}
            >
                <Download className="h-4 w-4" />
                Save private key
            </Button>

            <div className="group min-w-0">
                <FieldLabel>Public key</FieldLabel>
                <div className="flex min-w-0 items-start gap-2 overflow-hidden rounded-lg border border-border bg-muted/50 p-3 transition-colors group-hover:border-primary/30">
                    <KeyRound className="mt-1.5 h-4 w-4 flex-shrink-0 text-muted-foreground" />
                    <p
                        className="mt-1 line-clamp-4 min-w-0 flex-1 break-all font-mono text-xs leading-relaxed text-foreground"
                        title={publicKeyLine}
                    >
                        {publicKeyLine}
                    </p>
                    <div className="flex shrink-0 items-center gap-1">
                        <IconAction
                            label="Save public key"
                            tooltip={`Save ${fileName}.pub`}
                            onClick={() =>
                                downloadTextFile(
                                    `${fileName}.pub`,
                                    `${publicKeyLine}\n`,
                                )
                            }
                        >
                            <Download className="h-3.5 w-3.5" />
                        </IconAction>
                        <IconAction
                            label="Copy public key"
                            tooltip={
                                copiedField === "ssh-public-key"
                                    ? "Copied!"
                                    : "Copy"
                            }
                            active={copiedField === "ssh-public-key"}
                            onClick={() =>
                                onCopy("ssh-public-key", publicKeyLine)
                            }
                        >
                            <Copy className="h-3.5 w-3.5" />
                        </IconAction>
                    </div>
                </div>
            </div>

            {info ? (
                <CopyableField
                    label="Fingerprint"
                    value={info.fingerprint}
                    icon={Hash}
                    isCopied={copiedField === "ssh-fingerprint"}
                    onCopy={() => onCopy("ssh-fingerprint", info.fingerprint)}
                />
            ) : null}

            <div className="min-w-0">
                <FieldLabel>Type</FieldLabel>
                <div className="flex min-w-0 items-center gap-2 rounded-lg border border-border bg-muted/50 p-3 text-sm">
                    <KeyRound className="h-4 w-4 flex-shrink-0 text-muted-foreground" />
                    <span className="text-foreground">
                        {info?.label ?? "Unreadable key"}
                    </span>
                </div>
                {info && isWeakSSHKey(info) ? (
                    <div
                        className="mt-2 flex gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs"
                        role="alert"
                    >
                        <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                        <p className="text-foreground">
                            RSA keys under {WEAK_RSA_BITS} bits are weak.
                            Replace this key with a new Ed25519 key.
                        </p>
                    </div>
                ) : null}
            </div>

            {sshKey.Comment ? (
                <CopyableField
                    label="Comment"
                    value={sshKey.Comment}
                    icon={MessageSquare}
                    isCopied={copiedField === "ssh-comment"}
                    onCopy={() => onCopy("ssh-comment", sshKey.Comment)}
                />
            ) : null}

            <SSHKeyDownloadDialog
                open={isDownloadOpen}
                onOpenChange={setIsDownloadOpen}
                name={credential.Name}
                sshKey={sshKey}
            />
        </>
    );
}

export function CredentialDetail({
    credential,
    onEdit,
    isMobile,
    onOpenUrl,
    onDeleteCredential,
    onShare,
    directoryName,
}: CredentialDetailProps) {
    const [copiedField, setCopiedField] = useState<string | null>(null);
    const allTags = parseTags(credential?.Tags);
    const visibleTags = allTags.slice(0, MAX_VISIBLE_TAGS);
    const hiddenTags = allTags.slice(MAX_VISIBLE_TAGS);
    const hiddenTagCount = Math.max(allTags.length - MAX_VISIBLE_TAGS, 0);
    const isPasskeyOnly = credential?.Type === ItemType.Passkey;
    const hasPasskey = Boolean(credential?.Passkey);
    const isSSHKey = credential?.Type === ItemType.SSHKey;

    // Secrets keep the reminder to clear the clipboard; other values don't.
    const handleCopy = (field: string, value: string, secret = false) => {
        const copy = secret ? copySecretToClipboard : copyToClipboard;
        void copy(value).then((copied) => {
            if (!copied) return;
            setCopiedField(field);
            setTimeout(() => setCopiedField(null), 2000);
        });
    };

    if (!credential) {
        return (
            <div className="flex h-svh w-96 items-center justify-center border-l border-border bg-card">
                <div className="p-8 text-center">
                    <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-muted">
                        <Key className="h-8 w-8 text-muted-foreground" />
                    </div>
                    <p className="font-medium text-foreground">
                        Select a credential
                    </p>
                    <p className="mt-1 text-sm text-muted-foreground">
                        Choose an item from the list to view its details
                    </p>
                </div>
            </div>
        );
    }

    return (
        <div
            className={cn(
                "bg-card flex flex-col",
                isMobile
                    ? "h-full w-full"
                    : "border-border h-svh w-96 border-l",
            )}
        >
            {/* Header */}
            <div className="border-b border-border p-4">
                <div className="mb-4 flex min-w-0 items-start justify-between">
                    <div className="flex min-w-0 items-center gap-3">
                        <div className="hidden h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-muted sm:flex">
                            {isPasskeyOnly ? (
                                <Fingerprint className="h-6 w-6 text-primary" />
                            ) : isSSHKey ? (
                                <FileKey className="h-6 w-6 text-primary" />
                            ) : (
                                <Globe className="h-6 w-6 text-muted-foreground" />
                            )}
                        </div>
                        <div className="min-w-0">
                            <h3 className="line-clamp-2 break-all font-semibold text-foreground">
                                {credential.Name}
                            </h3>
                            <p className="mt-0.5 truncate text-xs text-muted-foreground">
                                Directory: {directoryName}
                            </p>
                            {hasPasskey && (
                                <Badge className="mt-1.5 gap-1 bg-primary/10 text-primary hover:bg-primary/10">
                                    <Fingerprint className="h-3 w-3" />
                                    Passkey
                                </Badge>
                            )}
                            {isSSHKey && (
                                <Badge className="mt-1.5 gap-1 bg-primary/10 text-primary hover:bg-primary/10">
                                    <FileKey className="h-3 w-3" />
                                    SSH key
                                </Badge>
                            )}
                            <div className="mt-1 flex flex-wrap gap-1.5">
                                {visibleTags.map((tag) => (
                                    <Badge
                                        key={tag}
                                        variant="secondary"
                                        className="max-w-[120px] truncate text-[11px]"
                                    >
                                        {tag}
                                    </Badge>
                                ))}
                                {hiddenTagCount > 0 && (
                                    <TooltipProvider>
                                        <Tooltip>
                                            <TooltipTrigger asChild>
                                                <Badge
                                                    variant="secondary"
                                                    className="cursor-default text-[11px]"
                                                >
                                                    +{hiddenTagCount}
                                                </Badge>
                                            </TooltipTrigger>
                                            <TooltipContent className="max-w-[220px]">
                                                <div className="flex flex-wrap gap-1">
                                                    {hiddenTags.map((tag) => (
                                                        <span
                                                            key={tag}
                                                            className="rounded bg-secondary px-1.5 py-0.5 text-[11px] text-secondary-foreground"
                                                        >
                                                            {tag}
                                                        </span>
                                                    ))}
                                                </div>
                                            </TooltipContent>
                                        </Tooltip>
                                    </TooltipProvider>
                                )}
                            </div>
                        </div>
                    </div>
                </div>

                <div className="flex items-center gap-2">
                    <Button
                        onClick={() => onEdit(credential)}
                        className="flex-1 gap-2"
                    >
                        <Edit2 className="h-4 w-4" />
                        {isPasskeyOnly || isSSHKey ? "Edit details" : "Edit"}
                    </Button>
                    {/* {credential.URL && (
                        <TooltipProvider>
                            <Tooltip>
                                <TooltipTrigger asChild>
                                    <Button
                                        variant="outline"
                                        size="icon"
                                        asChild
                                    >
                                        <a
                                            href={credential.URL}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                        >
                                            <ExternalLink className="h-4 w-4" />
                                        </a>
                                    </Button>
                                </TooltipTrigger>
                                <TooltipContent>Open website</TooltipContent>
                            </Tooltip>
                        </TooltipProvider>
                    )} */}
                    {onShare && !isPasskeyOnly ? (
                        <TooltipProvider>
                            <Tooltip>
                                <TooltipTrigger asChild>
                                    <Button
                                        variant="outline"
                                        size="icon"
                                        aria-label="Share once"
                                        onClick={() => onShare(credential)}
                                    >
                                        <Link2 className="h-4 w-4" />
                                    </Button>
                                </TooltipTrigger>
                                <TooltipContent>Share once</TooltipContent>
                            </Tooltip>
                        </TooltipProvider>
                    ) : null}
                    <TooltipProvider>
                        <Tooltip>
                            <TooltipTrigger asChild>
                                <Button
                                    variant="outline"
                                    size="icon"
                                    aria-label="Delete credential"
                                    onClick={() =>
                                        onDeleteCredential(credential)
                                    }
                                >
                                    <Trash2 className="h-4 w-4 text-destructive" />
                                </Button>
                            </TooltipTrigger>
                            <TooltipContent>Delete credential</TooltipContent>
                        </Tooltip>
                    </TooltipProvider>
                </div>
            </div>

            {/* Content */}
            <ScrollArea className="min-h-0 flex-1">
                <div className="w-0 min-w-full space-y-4 p-4">
                    {/* Core fields */}
                    {isSSHKey ? (
                        credential.SSHKey ? (
                            <SSHKeyDetails
                                credential={credential}
                                sshKey={credential.SSHKey}
                                copiedField={copiedField}
                                onCopy={handleCopy}
                            />
                        ) : (
                            <p className="text-sm text-muted-foreground">
                                This SSH key's data is missing.
                            </p>
                        )
                    ) : isPasskeyOnly && credential.Passkey ? (
                        <PasskeyDetails
                            credential={
                                credential as VaultCredential & {
                                    Passkey: NonNullable<
                                        VaultCredential["Passkey"]
                                    >;
                                }
                            }
                            copiedField={copiedField}
                            onCopy={handleCopy}
                            onOpenUrl={() => onOpenUrl(credential.URL)}
                        />
                    ) : (
                        <>
                            <CopyableField
                                label="Username"
                                value={credential.Username}
                                icon={User}
                                isCopied={copiedField === "username"}
                                onCopy={() =>
                                    handleCopy("username", credential.Username)
                                }
                            />

                            <CopyableField
                                label="Password"
                                value={credential.Password}
                                icon={Key}
                                isPassword
                                showStrengthMeter
                                isCopied={copiedField === "password"}
                                onCopy={() =>
                                    handleCopy(
                                        "password",
                                        credential.Password,
                                        true,
                                    )
                                }
                            />

                            {credential.URL && (
                                <CopyableField
                                    label="Website"
                                    value={credential.URL}
                                    icon={Link}
                                    isCopied={copiedField === "url"}
                                    onCopy={() =>
                                        handleCopy("url", credential.URL)
                                    }
                                    onOpenUrl={() => onOpenUrl(credential.URL)}
                                />
                            )}

                            {credential.AdditionalURLs.map((rule, index) => (
                                <CopyableField
                                    key={`${rule.URL}:${index}`}
                                    label={`Website ${index + 2}`}
                                    value={rule.URL}
                                    icon={Link}
                                    isCopied={copiedField === `url-${index}`}
                                    onCopy={() =>
                                        handleCopy(`url-${index}`, rule.URL)
                                    }
                                    onOpenUrl={
                                        normalizeCredentialUrl(rule.URL)
                                            ? () => onOpenUrl(rule.URL)
                                            : null
                                    }
                                />
                            ))}

                            {credential.TOTP && (
                                <TOTPField credential={credential} />
                            )}
                        </>
                    )}

                    {!isPasskeyOnly && credential.Passkey && (
                        <PasskeyDetails
                            credential={
                                credential as VaultCredential & {
                                    Passkey: NonNullable<
                                        VaultCredential["Passkey"]
                                    >;
                                }
                            }
                            copiedField={copiedField}
                            onCopy={handleCopy}
                            onOpenUrl={() => onOpenUrl(credential.URL)}
                        />
                    )}

                    {/* Description */}
                    {credential.Notes && (
                        <div>
                            <span className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-muted-foreground">
                                Notes
                            </span>
                            <div className="overflow-hidden rounded-lg border border-border bg-muted/50 p-3">
                                <p className="break-all text-sm text-foreground">
                                    {credential.Notes}
                                </p>
                            </div>
                        </div>
                    )}

                    {/* Custom fields */}
                    {credential.CustomFields.length > 0 && (
                        <>
                            <Separator className="my-4" />
                            <div className="mb-3 flex items-center justify-between">
                                <span className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                                    Custom Fields
                                </span>
                                <Badge variant="secondary" className="text-xs">
                                    {credential.CustomFields.length}
                                </Badge>
                            </div>
                            <div className="space-y-4">
                                {credential.CustomFields.map((field) => (
                                    <CopyableField
                                        key={field.ID}
                                        label={field.Name}
                                        value={
                                            field.Type ===
                                            CustomFieldType.Boolean
                                                ? field.Value === "true"
                                                    ? "Yes"
                                                    : "No"
                                                : field.Value
                                        }
                                        icon={
                                            field.Type ===
                                            CustomFieldType.MaskedText
                                                ? Key
                                                : field.Type ===
                                                    CustomFieldType.Boolean
                                                  ? Check
                                                  : FileText
                                        }
                                        isPassword={
                                            field.Type ===
                                            CustomFieldType.MaskedText
                                        }
                                        isCopied={copiedField === field.ID}
                                        onCopy={() =>
                                            handleCopy(
                                                field.ID,
                                                field.Value,
                                                field.Type ===
                                                    CustomFieldType.MaskedText,
                                            )
                                        }
                                    />
                                ))}
                            </div>
                        </>
                    )}

                    {/* Metadata */}
                    <Separator className="my-4" />
                    <div className="space-y-3">
                        <div className="flex items-center justify-between text-sm">
                            <span className="flex items-center gap-2 text-muted-foreground">
                                <Clock className="h-4 w-4" />
                                Last modified
                            </span>
                            <span className="text-foreground">
                                {new Date(
                                    credential.DateModifiedTimestamp ||
                                        credential.DateCreatedTimestamp,
                                ).toLocaleDateString("en-US", {
                                    month: "short",
                                    day: "numeric",
                                    year: "numeric",
                                })}
                            </span>
                        </div>
                        <div className="flex items-center justify-between text-sm">
                            <span className="flex items-center gap-2 text-muted-foreground">
                                <Plus className="h-4 w-4" />
                                Created
                            </span>
                            <span className="text-foreground">
                                {new Date(
                                    credential.DateCreatedTimestamp,
                                ).toLocaleDateString("en-US", {
                                    month: "short",
                                    day: "numeric",
                                    year: "numeric",
                                })}
                            </span>
                        </div>
                    </div>
                </div>
            </ScrollArea>
        </div>
    );
}
