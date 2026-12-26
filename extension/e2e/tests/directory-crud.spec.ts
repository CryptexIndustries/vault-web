import type { BrowserContext, Page } from "@playwright/test";
import {
    type SessionVault,
    UNLOCKED_VAULT_KEY,
} from "../../src/types/sw-messaging";
import { expect, test } from "../fixtures";

const VAULT_PASSWORD = "e2e-vault-password";

test("keeps a renamed directory pinned and checks its contents before deletion", async ({
    context,
    extensionId,
}) => {
    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${extensionId}/e2e-bootstrap.html`);
    await popup.getByRole("button", { name: "Reset and seed vault" }).click();
    await expect(popup.getByRole("status")).toContainText("Seeded vault");

    const vaultPage = await context.newPage();
    await vaultPage.goto(
        `chrome-extension://${extensionId}/popup.html?view=tab`,
    );
    await vaultPage
        .getByRole("textbox", { name: "Password", exact: true })
        .fill(VAULT_PASSWORD);
    await vaultPage
        .getByRole("button", { name: "Unlock", exact: true })
        .click();
    const browse = vaultPage.getByRole("button", {
        name: "Browse directories",
    });
    await expect(browse).toBeVisible();
    await expect(
        vaultPage.getByRole("listbox", { name: "Search fields" }),
    ).toBeHidden();

    // Reuse the setup tab so Firefox keeps the directory list in the foreground.
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
    await expect(
        popup.getByRole("button", { name: "Browse directories" }),
    ).toBeVisible();

    await browse.click();
    await vaultPage.getByRole("button", { name: "New directory" }).click();
    await expect(
        vaultPage.getByRole("heading", { name: "Create directory" }),
    ).toBeVisible();
    await vaultPage.getByLabel("Name", { exact: true }).fill("Work");
    await vaultPage.getByRole("button", { name: "Save", exact: true }).click();
    await expect(vaultPage.getByText("Directory created.")).toBeVisible();

    await browse.click();
    await expect(vaultPage.getByRole("option", { name: /Work/ })).toBeVisible();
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
    const remove = vaultPage.getByRole("button", { name: "Delete Personal" });
    const confirm = vaultPage.getByRole("button", { name: "Delete directory" });
    await remove.click();
    await expect(
        vaultPage.getByText(
            "Delete “Personal” and 0 credentials? This permanently deletes every credential in the directory.",
        ),
    ).toBeVisible();

    await popup.getByRole("button", { name: "Add credential" }).click();
    await popup.locator("#cred-name").fill("Example");
    await popup.locator("#cred-username").fill("alice");
    await popup.locator("#cred-password").fill("sample-password-42!");
    await popup.getByLabel("Primary website").fill("https://example.com");
    await popup.getByRole("button", { name: "Create Credential" }).click();
    await popup.getByText("Example", { exact: true }).click();
    const detail = popup
        .getByRole("main")
        .getByText("Example", { exact: true });
    await expect(detail).toBeVisible();

    await confirm.click();
    await expect(
        vaultPage.getByText(/The directory contents changed/),
    ).toBeVisible();
    await remove.click();
    await expect(
        vaultPage.getByText(/Delete “Personal” and 1 credential/),
    ).toBeVisible();
    await confirm.click();
    await expect(
        vaultPage.getByText("Directory and credentials deleted."),
    ).toBeVisible();
    await expect(vaultPage.getByText("No directories yet.")).toBeVisible();
    await expect(detail).toBeHidden();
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

const savedVault = (page: Page) =>
    page.evaluate(async (key) => {
        const stored = await chrome.storage.session.get(key);
        const { Credentials, Directories } = stored[key] as SessionVault;
        return { Credentials, Directories };
    }, UNLOCKED_VAULT_KEY);

for (const scenario of ["creation", "editing", "a concurrent move"]) {
    test(`keeps the draft if another tab deletes the directory during ${scenario}`, async ({
        context,
        extensionId,
    }) => {
        const formTab = await openVault(context, extensionId);
        const editing = scenario !== "creation";
        const moved = scenario === "a concurrent move";
        if (editing) await createDirectory(formTab, "Personal");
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
            await expect(actionsFor(formTab, "Example")).toBeVisible();
        }

        const other = await context.newPage();
        if (editing) {
            await actionsFor(formTab, "Example").click();
            await formTab
                .getByRole("menuitem", { name: "Edit", exact: true })
                .click();
        }

        await other.goto(formTab.url());
        const browse = other.getByRole("button", {
            name: "Browse directories",
        });
        await expect(browse).toBeVisible();
        await nameInput.fill("Draft");
        await password.fill("unsaved password");

        if (scenario === "editing") {
            await picker.click();
            await formTab
                .getByRole("menuitem", { name: "Personal", exact: true })
                .click();
        } else if (moved) {
            await actionsFor(other, "Example").click();
            await other
                .getByRole("menuitem", { name: "Move to directory" })
                .click();
            await other
                .getByRole("option", { name: "Personal", exact: true })
                .click();
            await expect(other.getByText("Credential moved.")).toBeVisible();
        }
        await browse.click();
        await other.getByRole("button", { name: "Manage directories" }).click();
        const removed = scenario === "editing" ? "Personal" : "Work";
        await other.getByRole("button", { name: `Delete ${removed}` }).click();
        await other.getByRole("button", { name: "Delete directory" }).click();
        await expect(
            other.getByText("Directory and credentials deleted."),
        ).toBeVisible();

        await other.close();
        const before = await savedVault(formTab);
        const submit = editing
            ? formTab.getByRole("button", { name: "Save Changes" })
            : create;
        await submit.click();
        await expect(formTab.getByRole("alert")).toContainText(
            moved ? "This item changed" : "directory no longer exists",
        );
        await expect(password).toHaveValue("unsaved password");
        expect(await savedVault(formTab)).toEqual(before);

        await expect(picker).toHaveAttribute("title", "Choose a directory");
        if (moved) await expect(submit).toBeDisabled();
        await formTab.reload();
        await expect(password).toHaveValue("unsaved password");
        if (moved) {
            await picker.click();
            await formTab
                .getByRole("menuitem", { name: "Root", exact: true })
                .click();
            await expect(formTab.getByRole("alert")).toContainText(
                "This item changed",
            );
            await expect(submit).toBeDisabled();
            return;
        }
        const destination = editing ? "Work" : "Root";
        await picker.click();
        await formTab
            .getByRole("menuitem", { name: destination, exact: true })
            .click();
        await submit.click();
        await expect(actionsFor(formTab, "Draft")).toBeVisible();
        const { Credentials, Directories } = await savedVault(formTab);
        let directoryID = "";
        if (editing) {
            directoryID = before.Credentials[0].DirectoryID;
            expect(Directories.find((d) => d.ID === directoryID)).toMatchObject(
                { Name: destination, Deleted: false },
            );
        }
        expect(Credentials).toMatchObject([
            {
                DirectoryID: directoryID,
                Name: "Draft",
                Password: "unsaved password",
                Deleted: false,
            },
        ]);
    });
}
