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
    const bootstrap = await context.newPage();
    await bootstrap.goto(
        `chrome-extension://${extensionId}/e2e-bootstrap.html`,
    );
    await bootstrap
        .getByRole("button", { name: "Reset and seed vault" })
        .click();
    await expect(bootstrap.getByRole("status")).toContainText("Seeded vault");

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
