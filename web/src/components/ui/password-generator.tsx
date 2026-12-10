import { wordlist as englishWordlist } from "@scure/bip39/wordlists/english.js";
import { Check, Copy, Minus, Plus, RefreshCw, X } from "lucide-react";
import * as React from "react";
import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { PasswordStrengthMeter } from "@/components/vault-security/password-strength-meter";
import { cn } from "@/lib/utils";
import { copySecretToClipboard } from "@/utils/clipboard";
import { Button } from "./button";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from "./dialog";
import { Input } from "./input";
import { Label } from "./label";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "./select";
import { Switch } from "./switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./tabs";

type PasswordGeneratorFormData = {
    type: "random" | "memorable";
    length: number;
    includeUppercase: boolean;
    includeLowercase: boolean;
    includeNumbers: boolean;
    includeSymbols: boolean;
    wordSeparator: "space" | "dash" | "underscore" | "none";
};

const MIN_LENGTH = 4;
const MAX_LENGTH = 128;

const DEFAULT_OPTIONS: PasswordGeneratorFormData = {
    type: "random",
    length: 16,
    includeUppercase: true,
    includeLowercase: true,
    includeNumbers: true,
    includeSymbols: false,
    wordSeparator: "space",
};

export type GeneratorSettings = {
    type: PasswordGeneratorFormData["type"];
    random: PasswordGeneratorFormData;
    memorable: PasswordGeneratorFormData;
};

const DEFAULT_SETTINGS: GeneratorSettings = {
    type: "random",
    random: DEFAULT_OPTIONS,
    memorable: {
        ...DEFAULT_OPTIONS,
        type: "memorable",
        length: 4,
        includeUppercase: false,
        includeNumbers: false,
    },
};

export type GeneratorSettingsStore = {
    load: () => Promise<GeneratorSettings | undefined>;
    save: (settings: GeneratorSettings) => Promise<void>;
};

const SETTINGS_KEY = "cryptex-password-generator";

const localSettings: GeneratorSettingsStore = {
    load: async () => JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "null"),
    save: async (settings) =>
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)),
};

function generateRandomPassword(data: PasswordGeneratorFormData): string {
    const {
        length,
        includeUppercase,
        includeLowercase,
        includeNumbers,
        includeSymbols,
    } = data;

    let charset = "";
    if (includeLowercase) charset += "abcdefghijklmnopqrstuvwxyz";
    if (includeUppercase) charset += "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
    if (includeNumbers) charset += "0123456789";
    if (includeSymbols) charset += "!@#$%^&*()_+-=[]{}|;:,.<>?";

    if (charset.length === 0) return "";

    let password = "";
    const array = new Uint8Array(length);
    crypto.getRandomValues(array);

    array.forEach((element) => {
        password += charset.charAt(element % charset.length);
    });

    return password;
}

function generateMemorablePassphrase(data: PasswordGeneratorFormData): string {
    const { length, includeUppercase, includeNumbers, wordSeparator } = data;

    const words: string[] = [];
    const wordlist = englishWordlist;

    for (let i = 0; i < length; i++) {
        const randValue = crypto.getRandomValues(new Uint32Array(1))[0];
        if (!randValue) continue;

        const randomIndex = randValue % wordlist.length;
        let word = wordlist[randomIndex];
        if (!word) continue;

        if (includeUppercase && Math.random() > 0.5) {
            word = word.charAt(0).toUpperCase() + word.slice(1);
        }

        if (includeNumbers && Math.random() > 0.7) {
            const randomDigitValue = crypto.getRandomValues(
                new Uint32Array(1),
            )[0];
            if (!randomDigitValue) continue;
            word += (randomDigitValue % 10).toString();
        }

        words.push(word);
    }

    let separator = "";
    switch (wordSeparator) {
        case "space":
            separator = " ";
            break;
        case "dash":
            separator = "-";
            break;
        case "underscore":
            separator = "_";
            break;
        case "none":
            separator = "";
            break;
    }

    return words.join(separator);
}

function generatePasswordFromForm(data: PasswordGeneratorFormData): string {
    if (data.type === "random") {
        return generateRandomPassword(data);
    }
    return generateMemorablePassphrase(data);
}

function LengthField({
    label,
    length,
    onChange,
    compact,
}: {
    label: string;
    length: number;
    onChange: (length: number) => void;
    compact: boolean;
}) {
    const id = useId();
    const [draft, setDraft] = useState<string>();

    const stepButton = (by: 1 | -1) => (
        <Button
            type="button"
            variant="outline"
            size="icon"
            className={compact ? "size-8" : "size-11 sm:size-9"}
            aria-label={`${by > 0 ? "Increase" : "Decrease"} ${label.toLowerCase()}`}
            disabled={length + by < MIN_LENGTH || length + by > MAX_LENGTH}
            onClick={() => onChange(length + by)}
        >
            {by > 0 ? <Plus /> : <Minus />}
        </Button>
    );

    return (
        <div className="flex items-center gap-1.5">
            <Label htmlFor={id} className={cn("flex-1", compact && "text-xs")}>
                {label}
            </Label>
            {stepButton(-1)}
            <Input
                id={id}
                type="number"
                min={MIN_LENGTH}
                max={MAX_LENGTH}
                value={draft ?? length}
                onChange={({ target: { value } }) => {
                    setDraft(value);
                    const typed = Number(value);
                    if (Number.isInteger(typed) && typed >= MIN_LENGTH) {
                        onChange(Math.min(typed, MAX_LENGTH));
                    }
                }}
                onBlur={() => setDraft(undefined)}
                className={cn(
                    "px-1 text-center tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none",
                    compact ? "h-8 w-12 text-xs" : "h-11 w-16 sm:h-9",
                )}
            />
            {stepButton(1)}
        </div>
    );
}

export type PasswordGeneratorPanelProps = {
    onPasswordSelect?: (password: string) => void;
    onCancel?: () => void;
    showSuccessToasts?: boolean;
    compact?: boolean;
    className?: string;
    /** Remembers the settings here. Leave out for vault passwords. */
    settingsStore?: GeneratorSettingsStore;
};

export const PasswordGeneratorPanel: React.FC<PasswordGeneratorPanelProps> = ({
    onPasswordSelect,
    onCancel,
    showSuccessToasts = false,
    compact = false,
    className,
    settingsStore,
}) => {
    const [settings, setSettings] = useState(DEFAULT_SETTINGS);
    const options = settings[settings.type];
    const [password, setPassword] = useState(() =>
        generatePasswordFromForm(options),
    );
    const [scoredPassword, setScoredPassword] = useState("");
    const [copied, setCopied] = useState(false);
    const copiedTimer = useRef<number | undefined>(undefined);

    useEffect(() => {
        settingsStore
            ?.load()
            .then((saved) => {
                if (!saved) return;
                setPassword(generatePasswordFromForm(saved[saved.type]));
                setSettings(saved);
            })
            // Storage may be unavailable.
            .catch(() => {});
    }, [settingsStore]);

    // Scoring is slow, so wait until the changes stop.
    useEffect(() => {
        const timer = window.setTimeout(() => setScoredPassword(password), 200);
        return () => window.clearTimeout(timer);
    }, [password]);

    const updateSettings = (next: GeneratorSettings) => {
        const generated = generatePasswordFromForm(next[next.type]);
        setSettings(next);
        setPassword(generated);
        if (generated) settingsStore?.save(next).catch(() => {});
    };
    const updateOptions = (changes: Partial<PasswordGeneratorFormData>) =>
        updateSettings({
            ...settings,
            [settings.type]: { ...options, ...changes },
        });

    const copyToClipboard = async () => {
        if (
            await copySecretToClipboard(password, {
                showSuccessToast: showSuccessToasts,
            })
        ) {
            setCopied(true);
            window.clearTimeout(copiedTimer.current);
            copiedTimer.current = window.setTimeout(
                () => setCopied(false),
                2000,
            );
        }
    };

    const rowClassName = cn(
        "flex items-center justify-between gap-2",
        compact ? "h-8 text-xs" : "h-11 sm:h-9",
    );
    const iconButtonClassName = compact ? "size-8" : "size-11 sm:size-9";
    // Two lines high, with the first one level with the icon buttons.
    const outputClassName = compact
        ? "h-[2.875rem] pt-1.5 text-sm"
        : "h-[3.625rem] pt-2.5 text-base sm:h-[3.375rem] sm:pt-1.5";

    const switchRow = (
        key:
            | "includeUppercase"
            | "includeLowercase"
            | "includeNumbers"
            | "includeSymbols",
        label: string,
    ) => (
        <Label className={cn(rowClassName, "cursor-pointer")}>
            {label}
            <Switch
                checked={options[key]}
                onCheckedChange={(checked) => updateOptions({ [key]: checked })}
            />
        </Label>
    );

    const optionsClassName = cn(
        "mt-0 grid grid-cols-2 data-[state=inactive]:hidden",
        compact ? "gap-x-5" : "gap-x-6 sm:gap-x-10",
    );

    return (
        <div
            className={cn(
                compact
                    ? "flex h-full max-h-full flex-col overflow-hidden"
                    : "space-y-4",
                className,
            )}
        >
            {compact ? (
                <header className="flex shrink-0 items-center justify-between border-b py-1 pl-3 pr-1.5">
                    <h1 className="text-sm font-semibold">
                        Password Generator
                    </h1>
                    {onCancel ? (
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="size-7"
                            onClick={onCancel}
                            aria-label="Close generator"
                        >
                            <X />
                        </Button>
                    ) : null}
                </header>
            ) : (
                <DialogHeader>
                    <DialogTitle>Password Generator</DialogTitle>
                    <DialogDescription className="sr-only">
                        Generate a secure password or memorable passphrase
                    </DialogDescription>
                </DialogHeader>
            )}
            <div
                className={
                    compact
                        ? "min-h-0 flex-1 space-y-2 overflow-y-auto p-3"
                        : "space-y-4"
                }
            >
                <div
                    className={cn(
                        "rounded-lg border bg-secondary/50",
                        compact ? "p-2" : "p-3",
                    )}
                >
                    <div className="flex items-start">
                        {password ? (
                            <textarea
                                readOnly
                                value={password}
                                aria-label="Generated password"
                                onClick={(event) =>
                                    event.currentTarget.select()
                                }
                                className={cn(
                                    "min-w-0 flex-1 resize-none rounded-sm bg-transparent font-mono [scrollbar-width:thin] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                                    options.type === "random" && "break-all",
                                    outputClassName,
                                )}
                            />
                        ) : (
                            <p
                                role="alert"
                                className={cn(
                                    "flex-1 text-muted-foreground",
                                    outputClassName,
                                )}
                            >
                                Select at least one character type
                            </p>
                        )}
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className={iconButtonClassName}
                            onClick={() =>
                                setPassword(generatePasswordFromForm(options))
                            }
                            disabled={!password}
                            aria-label="Regenerate password"
                            title="Regenerate password"
                        >
                            <RefreshCw />
                        </Button>
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className={iconButtonClassName}
                            onClick={() => void copyToClipboard()}
                            disabled={!password}
                            aria-label="Copy password"
                            title="Copy password"
                        >
                            {copied ? <Check /> : <Copy />}
                        </Button>
                    </div>
                    <div className={cn("h-4", compact ? "mt-2" : "mt-3")}>
                        <PasswordStrengthMeter
                            password={
                                scoredPassword === password ? password : ""
                            }
                            showSuggestions={false}
                            showWeakWarning={false}
                        />
                    </div>
                </div>

                <Tabs
                    value={options.type}
                    onValueChange={(type) =>
                        updateSettings({
                            ...settings,
                            type: type as GeneratorSettings["type"],
                        })
                    }
                    className={compact ? "space-y-2" : "space-y-3"}
                >
                    <TabsList
                        className={cn(
                            "grid w-full grid-cols-2",
                            compact ? "h-8" : "h-11 sm:h-9",
                        )}
                    >
                        <TabsTrigger
                            value="random"
                            className={cn("h-full", compact && "text-xs")}
                        >
                            Random
                        </TabsTrigger>
                        <TabsTrigger
                            value="memorable"
                            className={cn("h-full", compact && "text-xs")}
                        >
                            Memorable
                        </TabsTrigger>
                    </TabsList>

                    <LengthField
                        label={
                            options.type === "random" ? "Length" : "Word count"
                        }
                        length={options.length}
                        onChange={(length) => updateOptions({ length })}
                        compact={compact}
                    />

                    <TabsContent
                        value="random"
                        tabIndex={-1}
                        className={optionsClassName}
                    >
                        {switchRow("includeLowercase", "Lowercase")}
                        {switchRow("includeUppercase", "Uppercase")}
                        {switchRow("includeNumbers", "Numbers")}
                        {switchRow("includeSymbols", "Symbols")}
                    </TabsContent>
                    <TabsContent
                        value="memorable"
                        tabIndex={-1}
                        className={optionsClassName}
                    >
                        {switchRow("includeUppercase", "Capitalize")}
                        {switchRow("includeNumbers", "Add digits")}
                        <Label className={cn(rowClassName, "col-span-2")}>
                            Word separator
                            <Select
                                value={options.wordSeparator}
                                onValueChange={(wordSeparator) =>
                                    updateOptions({
                                        wordSeparator:
                                            wordSeparator as PasswordGeneratorFormData["wordSeparator"],
                                    })
                                }
                            >
                                <SelectTrigger
                                    className={cn(
                                        "h-full w-36",
                                        compact && "text-xs",
                                    )}
                                >
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="space">Space</SelectItem>
                                    <SelectItem value="dash">
                                        Dash (-)
                                    </SelectItem>
                                    <SelectItem value="underscore">
                                        Underscore (_)
                                    </SelectItem>
                                    <SelectItem value="none">None</SelectItem>
                                </SelectContent>
                            </Select>
                        </Label>
                    </TabsContent>
                </Tabs>
            </div>
            {onPasswordSelect ? (
                <div
                    className={cn(
                        "flex shrink-0 gap-2",
                        compact ? "border-t px-3 py-2" : "sm:justify-end",
                    )}
                >
                    {onCancel && !compact ? (
                        <Button
                            type="button"
                            variant="outline"
                            className="h-11 flex-1 sm:h-9 sm:flex-none"
                            onClick={onCancel}
                        >
                            Cancel
                        </Button>
                    ) : null}
                    <Button
                        type="button"
                        className={cn(
                            "flex-1",
                            compact
                                ? "h-8 text-xs"
                                : "h-11 sm:h-9 sm:flex-none",
                        )}
                        onClick={() => {
                            onPasswordSelect(password);
                            onCancel?.();
                            if (showSuccessToasts) {
                                toast.success(
                                    "Password generated and applied!",
                                );
                            }
                        }}
                        disabled={!password}
                    >
                        Use password
                    </Button>
                </div>
            ) : null}
        </div>
    );
};

export const PasswordGeneratorDialog: React.FC<{
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onPasswordSelect?: (password: string) => void;
    /** Keeps the settings in this browser. Leave out for vault passwords. */
    remember?: boolean;
}> = ({ open, onOpenChange, onPasswordSelect, remember }) => {
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent
                className="max-h-[100dvh] overflow-y-auto sm:max-w-[500px]"
                // Keeps the focus ring off the password until it's tabbed to.
                onOpenAutoFocus={(event) => {
                    event.preventDefault();
                    (event.currentTarget as HTMLElement).focus();
                }}
            >
                {open ? (
                    <PasswordGeneratorPanel
                        showSuccessToasts
                        onPasswordSelect={onPasswordSelect}
                        onCancel={() => onOpenChange(false)}
                        settingsStore={remember ? localSettings : undefined}
                    />
                ) : null}
            </DialogContent>
        </Dialog>
    );
};
