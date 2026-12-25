import type { BrowserContext, Page } from "@playwright/test";
import { expect, test } from "../fixtures";

async function editLogin(page: Page) {
    await page
        .getByRole("button", { name: "Actions for Example", exact: true })
        .click();
    await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
}

async function openLoginEditor(context: BrowserContext, extensionId: string) {
    const base = `chrome-extension://${extensionId}`;
    const bootstrap = await context.newPage();
    await bootstrap.goto(`${base}/e2e-bootstrap.html`);
    await bootstrap
        .getByRole("button", { name: "Reset and seed vault" })
        .click();
    await expect(bootstrap.getByRole("status")).toContainText("Seeded vault");

    const popup = await context.newPage();
    await popup.setViewportSize({ width: 720, height: 436 });
    await popup.goto(`${base}/popup.html`);
    await popup
        .getByRole("textbox", { name: "Password", exact: true })
        .fill("e2e-vault-password");
    await popup.getByRole("button", { name: "Unlock", exact: true }).click();
    await popup.getByRole("button", { name: "Add credential" }).click();
    await popup.locator("#cred-name").fill("Example");
    await popup.locator("#cred-password").fill("old-password");
    await popup.getByRole("button", { name: "Create Credential" }).click();
    await editLogin(popup);
    await expect(popup.locator("#cred-password")).toHaveValue("old-password");

    const notes = popup.locator("#cred-notes");
    const savedNotes = () =>
        popup.evaluate(async () => {
            const { DRAFT_SAVE } =
                await chrome.storage.session.get("DRAFT_SAVE");
            return DRAFT_SAVE?.[0]?.form.Notes;
        });
    return { base, popup, notes, savedNotes };
}

test("undoing every edit clears the autosaved draft and keeps the editor open", async ({
    context,
    extensionId,
}) => {
    const { notes, savedNotes } = await openLoginEditor(context, extensionId);
    await notes.fill("Temporary edit");
    await expect.poll(savedNotes).toBe("Temporary edit");
    await notes.fill("");
    await expect.poll(savedNotes).toBeUndefined();
    await expect(notes).toBeVisible();
});

test("a conflicting edit stays available to copy after reopening the popup", async ({
    context,
    extensionId,
}) => {
    const { base, popup, notes, savedNotes } = await openLoginEditor(
        context,
        extensionId,
    );
    const tab = await context.newPage();
    await tab.goto(`${base}/popup.html?view=tab`);
    await editLogin(tab);
    await expect(tab.locator("#cred-password")).toHaveValue("old-password");
    await tab.locator("#cred-password").fill("new-password");
    await tab.getByRole("button", { name: "Save Changes" }).click();
    await expect(tab.locator("#cred-password")).toBeHidden();
    await tab.close();

    const save = popup.getByRole("button", { name: "Save Changes" });
    const warning = popup.getByRole("alert");
    await notes.fill("Keep these notes");
    await save.click();
    await expect(warning).toContainText("This item changed");
    await expect(notes).toHaveValue("Keep these notes");
    await expect(save).toBeDisabled();

    await popup.reload();
    await expect(warning).toContainText("This item changed");
    await expect(notes).toHaveValue("Keep these notes");
    await expect(save).toBeDisabled();

    await notes.fill("Temporary edit");
    await expect.poll(savedNotes).toBe("Temporary edit");
    await notes.fill("Keep these notes");
    await expect.poll(savedNotes).toBe("Keep these notes");

    await popup.getByRole("button", { name: "Cancel", exact: true }).click();
    await popup.getByRole("button", { name: "Discard changes" }).click();
    await editLogin(popup);
    await expect(popup.locator("#cred-password")).toHaveValue("new-password");
    await expect(notes).toHaveValue("");
    await expect(save).toBeEnabled();
});
