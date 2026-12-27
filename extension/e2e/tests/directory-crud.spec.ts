import type { BrowserContext, Page } from "@playwright/test";
import {
    type SessionVault,
    UNLOCKED_VAULT_KEY,
} from "../../src/types/sw-messaging";
import { expect, test } from "../fixtures";

const VAULT_PASSWORD = "e2e-vault-password";

test("keeps a renamed directory pinned and preserves a login added during deletion", async ({
    context,
    extensionId,
}) => {
    // Open the popup tab first so Firefox keeps the directory list in front.
    const popup = await context.newPage();
    const vaultPage = await openVault(context, extensionId);
    const browse = vaultPage.getByRole("button", {
        name: "Browse directories",
    });
    await expect(browse).toBeVisible();
    await expect(
        vaultPage.getByRole("listbox", { name: "Search fields" }),
    ).toBeHidden();

    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
    await expect(
        popup.getByRole("button", { name: "Browse directories" }),
    ).toBeVisible();

    await createDirectory(vaultPage, "Work");
    await browse.click();
    await vaultPage.getByRole("button", { name: "Manage directories" }).click();
    const pin = vaultPage.getByRole("button", { name: "Pin Work" });
    await pin.click();
    await expect(pin).toHaveAttribute("aria-pressed", "true");
    await popup.getByRole("button", { name: /^Work/ }).click();
    await vaultPage.getByRole("button", { name: "Rename Work" }).click();
    await expect(
        vaultPage.getByRole("heading", { name: "Rename directory" }),
    ).toBeVisible();
    await vaultPage.getByLabel("Name", { exact: true }).fill("Personal");
    await vaultPage.getByRole("button", { name: "Save", exact: true }).click();
    await expect(vaultPage.getByText("Directory renamed.")).toBeVisible();

    await expect(
        vaultPage.getByRole("button", { name: "Pin Personal" }),
    ).toHaveAttribute("aria-pressed", "true");
    const confirm = vaultPage.getByRole("button", { name: "Delete directory" });
    await vaultPage.getByRole("button", { name: "Delete Personal" }).click();
    await expect(confirm).toBeVisible();

    await popup.getByRole("button", { name: "Add credential" }).click();
    await popup.locator("#cred-name").fill("Example");
    await popup.locator("#cred-password").fill("sample-password-42!");
    await popup.getByRole("button", { name: "Create Credential" }).click();
    await popup.getByText("Example", { exact: true }).click();
    const detail = popup.getByRole("main");
    await expect(detail.getByText("Directory: Personal")).toBeVisible();

    await confirm.click();
    await expect(vaultPage.getByText("No directories yet.")).toBeVisible();
    await expect(detail.getByText("Directory: Root")).toBeVisible();
    await expect(detail.getByText("Example", { exact: true })).toBeVisible();
});

test("creates and selects a directory from the credential form", async ({
    context,
    extensionId,
}) => {
    const vaultPage = await openVault(context, extensionId);
    await vaultPage.getByRole("button", { name: "Add credential" }).click();
    const credentialDialog = vaultPage.getByRole("dialog", {
        name: "Add New Credential",
    });
    await credentialDialog
        .getByRole("button", { name: "New directory" })
        .click();

    const directoryDialog = vaultPage.getByRole("dialog", {
        name: "Create directory",
    });
    await directoryDialog.getByLabel("Name", { exact: true }).fill("Clients");
    await directoryDialog
        .getByRole("button", { name: "Save", exact: true })
        .click();

    await expect(vaultPage.getByText("Directory created.")).toBeVisible();
    await expect(
        credentialDialog.getByRole("button", {
            name: "Directory",
            exact: true,
        }),
    ).toHaveAttribute("title", "Clients");
});

async function openVault(context: BrowserContext, extensionId: string) {
    const vaultPage = await context.newPage();
    await vaultPage.goto(
        `chrome-extension://${extensionId}/e2e-bootstrap.html`,
    );
    await vaultPage
        .getByRole("button", { name: "Reset and seed vault" })
        .click();
    await expect(vaultPage.getByRole("status")).toContainText("Seeded vault");

    await vaultPage.goto(
        `chrome-extension://${extensionId}/popup.html?view=tab`,
    );
    await vaultPage
        .getByRole("textbox", { name: "Password", exact: true })
        .fill(VAULT_PASSWORD);
    await vaultPage
        .getByRole("button", { name: "Unlock", exact: true })
        .click();
    return vaultPage;
}

async function createDirectory(vaultPage: Page, name: string) {
    await vaultPage.getByRole("button", { name: "Browse directories" }).click();
    await vaultPage.getByRole("button", { name: "New directory" }).click();
    await vaultPage.getByLabel("Name", { exact: true }).fill(name);
    await vaultPage.getByRole("button", { name: "Save", exact: true }).click();
    await expect(vaultPage.getByRole("button", { name })).toHaveAttribute(
        "aria-pressed",
        "true",
    );
}

const savedCredentials = (page: Page) =>
    page.evaluate(async (key) => {
        const stored = await chrome.storage.session.get(key);
        return (stored[key] as SessionVault).Credentials;
    }, UNLOCKED_VAULT_KEY);

test("keeps a login edited in another tab during directory deletion", async ({
    context,
    extensionId,
}) => {
    const vault = await openVault(context, extensionId);
    await createDirectory(vault, "Work");
    await vault.getByRole("button", { name: "Add credential" }).click();
    await vault.locator("#cred-name").fill("Example");
    await vault.locator("#cred-password").fill("original");
    await vault.getByRole("button", { name: "Create Credential" }).click();
    await vault.getByRole("button", { name: "Browse directories" }).click();
    await vault.getByRole("button", { name: "Manage directories" }).click();
    await vault.getByRole("button", { name: "Delete Work" }).click();
    const confirm = vault.getByRole("button", { name: "Delete directory" });
    await expect(confirm).toBeVisible();

    const other = await context.newPage();
    await other.goto(vault.url());
    const actions = other.getByRole("button", {
        name: "Actions for Example",
        exact: true,
    });
    const edit = other.getByRole("menuitem", { name: "Edit", exact: true });
    await actions.click();
    await edit.click();
    await other.locator("#cred-password").fill("updated");
    await other.getByRole("button", { name: "Save Changes" }).click();
    await expect(other.locator("#cred-password")).toBeHidden();

    const before = await savedCredentials(other);
    await confirm.click();
    await expect(vault.getByText("No directories yet.")).toBeVisible();
    expect(await savedCredentials(vault)).toEqual(before);

    await expect(other.getByRole("button", { name: /^Work/ })).toBeHidden();
    await other.reload();
    await other.getByRole("button", { name: "Browse directories" }).click();
    await other.getByRole("option", { name: /Root/ }).click();
    await actions.click();
    await edit.click();
    await expect(other.locator("#cred-password")).toHaveValue("updated");
    await expect(
        other.getByRole("button", { name: "Directory", exact: true }),
    ).toHaveAttribute("title", "Root");
});

for (const scenario of [
    "creation",
    "editing",
    "a concurrent move",
    "conflict review",
]) {
    test(`keeps the draft if another tab deletes the directory during ${scenario}`, async ({
        context,
        extensionId,
    }) => {
        const formTab = await openVault(context, extensionId);
        const editing = scenario !== "creation";
        const reviewing = scenario === "conflict review";
        const moved = scenario === "a concurrent move" || reviewing;
        if (moved) await createDirectory(formTab, "Personal");
        await createDirectory(formTab, "Work");
        const create = formTab.getByRole("button", {
            name: "Create Credential",
        });
        const nameInput = formTab.locator("#cred-name");
        const password = formTab.locator("#cred-password");
        const picker = formTab.getByRole("button", {
            name: "Directory",
            exact: true,
        });
        const actionsFor = (page: Page, name: string) =>
            page.getByRole("button", {
                name: `Actions for ${name}`,
                exact: true,
            });

        await formTab.getByRole("button", { name: "Add credential" }).click();
        if (editing) {
            await nameInput.fill("Example");
            await password.fill("original");
            await create.click();
            await actionsFor(formTab, "Example").click();
            await formTab
                .getByRole("menuitem", { name: "Edit", exact: true })
                .click();
            await expect(nameInput).toHaveValue("Example");
        }

        const other = await context.newPage();
        await other.goto(formTab.url());
        const browse = other.getByRole("button", {
            name: "Browse directories",
        });
        await expect(browse).toBeVisible();
        await nameInput.fill("Draft");
        await password.fill("unsaved password");
        const submit = editing
            ? formTab.getByRole("button", { name: "Save Changes" })
            : create;
        const conflict = formTab.getByRole("alertdialog", {
            name: "This item changed",
        });
        const saveCopy = conflict.getByRole("button", { name: "Save as new" });

        if (moved) {
            await actionsFor(other, "Example").click();
            await other
                .getByRole("menuitem", { name: "Move to directory" })
                .click();
            await other
                .getByRole("option", { name: "Personal", exact: true })
                .click();
            await expect(other.getByText("Credential moved.")).toBeVisible();
            if (reviewing) {
                await submit.click();
                await expect(conflict).toBeVisible();
            }
        }
        await browse.click();
        await other.getByRole("button", { name: "Manage directories" }).click();
        await other.getByRole("button", { name: "Delete Work" }).click();
        await other.getByRole("button", { name: "Delete directory" }).click();
        await expect(other.getByText("Directory deleted.")).toBeVisible();

        await other.close();
        const before = await savedCredentials(formTab);
        await (reviewing ? saveCopy : submit).click();
        await expect(formTab.getByRole("alert")).toContainText(
            "directory no longer exists",
        );
        await expect(picker).toHaveAttribute("title", "Choose a directory");
        await formTab.reload();
        await expect(password).toHaveValue("unsaved password");
        await expect(formTab.getByRole("alert")).toContainText(
            "directory no longer exists",
        );
        await expect(conflict).toBeHidden();
        if (!editing) {
            await nameInput.fill("");
            await submit.click();
            await expect(nameInput).toBeFocused();
            await expect(picker).toHaveAttribute("aria-invalid", "true");
            await nameInput.fill("Draft");
        }
        await picker.click();
        await formTab
            .getByRole("menuitem", { name: "Root", exact: true })
            .click();
        await expect(picker).toHaveAttribute("aria-invalid", "false");
        expect(await savedCredentials(formTab)).toEqual(before);
        await submit.click();
        if (moved && !reviewing) await saveCopy.click();
        await expect(actionsFor(formTab, "Draft")).toBeVisible();
        expect(await savedCredentials(formTab)).toMatchObject([
            ...(moved ? before : []),
            {
                DirectoryID: "",
                Name: "Draft",
                Password: "unsaved password",
                Deleted: false,
            },
        ]);
    });
}
