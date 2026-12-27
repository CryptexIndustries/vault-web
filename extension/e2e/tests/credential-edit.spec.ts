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

test("overwriting a restored draft requires reviewing any further changes", async ({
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

    const save = popup.getByRole("button", { name: "Save Changes" });
    const review = popup.getByRole("alertdialog", {
        name: "This item changed",
    });
    await notes.fill("Keep these notes");
    await save.click();
    await expect(review).toBeVisible();

    await popup.reload();
    await expect(review).toContainText("Password");
    await expect(review).not.toContainText("Notes");
    await review.getByRole("button", { name: "Cancel" }).click();
    await expect(notes).toHaveValue("Keep these notes");

    await notes.fill("Notes after reopening");
    await expect.poll(savedNotes).toBe("Notes after reopening");

    await save.click();
    const overwrite = review.getByRole("button", { name: "Overwrite" });
    const confirm = popup.getByRole("button", { name: "Overwrite item" });
    await overwrite.click();
    await expect(confirm).toBeVisible();
    await editLogin(tab);
    await tab.locator("#cred-username").fill("changed again");
    await tab.getByRole("button", { name: "Save Changes" }).click();
    await expect(tab.locator("#cred-password")).toBeHidden();
    await tab.close();

    await confirm.click();
    await expect(review).toContainText("Username");
    await overwrite.click();
    await confirm.click();
    await expect(notes).toBeHidden();
    await popup.reload();
    await editLogin(popup);
    await expect(popup.locator("#cred-password")).toHaveValue("old-password");
    await expect(notes).toHaveValue("Notes after reopening");
});

test("a draft survives deletion in another tab and can be saved as a new item", async ({
    context,
    extensionId,
}) => {
    const { base, popup, notes, savedNotes } = await openLoginEditor(
        context,
        extensionId,
    );
    const tab = await context.newPage();
    await tab.goto(`${base}/popup.html?view=tab`);
    await tab
        .getByRole("button", { name: "Actions for Example", exact: true })
        .click();
    await tab.getByRole("menuitem", { name: "Delete" }).click();
    await tab.getByRole("button", { name: "Remove credential" }).click();
    await expect(tab.getByText("Credential removed.")).toBeVisible();
    await tab.close();

    const name = popup.locator("#cred-name");
    await name.fill("");
    await notes.fill("Recover these notes");
    await expect.poll(savedNotes).toBe("Recover these notes");
    await popup.reload();
    const review = popup.getByRole("alertdialog", {
        name: "This item was deleted",
    });
    await expect(review).toBeVisible();
    await expect(review.getByRole("button", { name: "Overwrite" })).toHaveCount(
        0,
    );
    await review.getByRole("button", { name: "Save as new" }).click();
    await expect(review).toBeHidden();
    await popup.reload();
    await expect(name).toHaveValue("");
    await expect(review).toBeHidden();
    await name.fill("Example");
    await popup.getByRole("button", { name: "Save Changes" }).click();
    await expect(notes).toBeHidden();
    await popup.reload();
    await editLogin(popup);
    await expect(notes).toHaveValue("Recover these notes");
    await expect(popup.locator("#cred-password")).toHaveValue("old-password");
});
