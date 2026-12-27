// Drafts survive closing the popup. Saving or discarding removes one draft.
// Locking the vault or closing the browser clears them all.
import {
    credentialConflictReview,
    credentialEditConflict,
    credentialsForDisplay,
    CredentialDraftFormSchema,
    type CredentialRevision,
    isValidCredentialDirectory,
} from "@cryptex-industries/vault-core/vault-utils/vault";
import type * as VaultUtilTypes from "@cryptex-industries/vault-core/proto";
import type {
    CredentialDraft,
    CredentialDraftMode,
    CredentialDraftSSHKeySource,
    SaveCredentialDraftRequest,
} from "../types/sw-messaging";

const DRAFT_STORAGE_KEY = "DRAFT_SAVE";
const OriginalFieldsSchema = CredentialDraftFormSchema.partial().optional();

const isDraftMode = (mode: unknown): mode is CredentialDraftMode =>
    mode === "create" || mode === "edit" || mode === "copy";

const isSSHKeySource = (
    value: unknown,
): value is CredentialDraftSSHKeySource | undefined =>
    value === undefined || value === "import";

function isCredentialRevision(value: unknown): value is CredentialRevision {
    if (!value || typeof value !== "object") return false;
    const revision = value as Partial<CredentialRevision>;
    return (
        typeof revision.ID === "string" &&
        revision.ID.length > 0 &&
        typeof revision.Version === "number" &&
        typeof revision.Hash === "string"
    );
}

export function isCredentialDraft(value: unknown): value is CredentialDraft {
    if (typeof value !== "object" || value === null) return false;

    const candidate = value as Record<string, unknown>;
    if (
        typeof candidate.vaultDbIndex !== "number" ||
        !isDraftMode(candidate.mode) ||
        (candidate.mode === "create"
            ? candidate.openedRevision !== null
            : !isCredentialRevision(candidate.openedRevision)) ||
        typeof candidate.draftId !== "string" ||
        !candidate.draftId ||
        !isSSHKeySource(candidate.sshKeySource)
    ) {
        return false;
    }

    const form = candidate.form;
    if (typeof form !== "object" || form === null) return false;

    const draftForm = form as Record<string, unknown>;
    return (
        (typeof draftForm.ID === "string" || draftForm.ID === null) &&
        typeof draftForm.Name === "string" &&
        typeof draftForm.Password === "string"
    );
}

async function readDrafts(): Promise<CredentialDraft[]> {
    const data = await chrome.storage.session.get(DRAFT_STORAGE_KEY);
    const raw: unknown = data[DRAFT_STORAGE_KEY];
    if (raw === undefined) return [];
    if (Array.isArray(raw) && raw.every(isCredentialDraft)) return raw;
    await chrome.storage.session.remove(DRAFT_STORAGE_KEY);
    return [];
}

async function writeDrafts(drafts: CredentialDraft[]) {
    if (drafts.length === 0) {
        await chrome.storage.session.remove(DRAFT_STORAGE_KEY);
    } else {
        await chrome.storage.session.set({ [DRAFT_STORAGE_KEY]: drafts });
    }
}

export async function getCredentialDraft(
    vault: VaultUtilTypes.Vault,
    vaultDbIndex: number,
) {
    const drafts = await readDrafts();
    const available = drafts.filter(
        (draft) => draft.vaultDbIndex === vaultDbIndex,
    );
    if (available.length !== drafts.length) await writeDrafts(available);
    const latest = available[0];
    if (!latest) return null;
    if (!isValidCredentialDirectory(vault, latest.form.DirectoryID)) {
        return { ...latest, conflict: null, directoryMissing: true };
    }

    const opened = latest.openedRevision;
    if (!opened || latest.mode === "copy") return { ...latest, conflict: null };
    const current = credentialsForDisplay(vault).find(
        (item) => item.ID === opened.ID,
    );
    const conflict = credentialEditConflict(current, opened)
        ? credentialConflictReview(
              { ...latest.form, ...latest.original },
              current,
          )
        : null;
    return { ...latest, conflict };
}

// Two editors can start from the same draft. Replace only the copy each one read.
export async function setCredentialDraft(
    draft: CredentialDraft,
    previousId: string | null,
) {
    const drafts = await readDrafts();
    await writeDrafts([
        draft,
        ...drafts.filter(
            (item) =>
                item.draftId !== previousId &&
                item.vaultDbIndex === draft.vaultDbIndex,
        ),
    ]);
}

export async function clearCredentialDraft(draftId: string | null) {
    if (!draftId) return;
    const drafts = await readDrafts();
    const remaining = drafts.filter((item) => item.draftId !== draftId);
    if (remaining.length !== drafts.length) await writeDrafts(remaining);
}

export function validateSaveCredentialDraftRequest(
    payload: unknown,
):
    | { ok: true; request: SaveCredentialDraftRequest }
    | { ok: false; error: string } {
    if (typeof payload !== "object" || payload === null) {
        return { ok: false, error: "INVALID_DRAFT_PAYLOAD" };
    }

    const candidate = payload as Record<string, unknown>;
    if (!isDraftMode(candidate.mode)) {
        return { ok: false, error: "INVALID_DRAFT_MODE" };
    }
    if (!isSSHKeySource(candidate.sshKeySource)) {
        return { ok: false, error: "INVALID_DRAFT_SSH_KEY_SOURCE" };
    }
    let openedRevision = null;
    if (candidate.mode !== "create") {
        if (!isCredentialRevision(candidate.openedRevision)) {
            return { ok: false, error: "DRAFT_REVISION_REQUIRED" };
        }
        const { ID, Version, Hash } = candidate.openedRevision;
        openedRevision = { ID, Version, Hash };
    }
    const parsed = CredentialDraftFormSchema.safeParse(candidate.form);
    const original = OriginalFieldsSchema.safeParse(candidate.original);
    if (!parsed.success || !original.success) {
        return { ok: false, error: "INVALID_DRAFT_FORM" };
    }

    const form = parsed.data;
    return {
        ok: true,
        request: {
            mode: candidate.mode,
            openedRevision,
            original: original.data,
            form: {
                ...form,
                ID: openedRevision?.ID ?? null,
                Tags: form.Tags ?? "",
                // Keep unfinished fields so the user can complete them later.
                CustomFields: form.CustomFields.filter(
                    (field) => field.Name.trim() || field.Value.trim(),
                ),
            },
            ...(candidate.sshKeySource
                ? { sshKeySource: candidate.sshKeySource }
                : {}),
        },
    };
}
