import type { Page } from "@playwright/test";

import { expect, test } from "../fixtures";

const VAULT_PASSWORD = "e2e-vault-password";

const menuItem = (page: Page, name: string) =>
    page.getByRole("menuitem", { name, exact: true });

test("opens the same credential actions by right-click and from the button", async ({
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

    const popup = await context.newPage();
    await popup.setViewportSize({ width: 720, height: 436 });
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
    await popup
        .getByRole("textbox", { name: "Password", exact: true })
        .fill(VAULT_PASSWORD);
    await popup.getByRole("button", { name: "Unlock", exact: true }).click();

    await popup.getByRole("button", { name: "Browse directories" }).click();
    await popup.getByRole("button", { name: "New directory" }).click();
    await popup.getByLabel("Name", { exact: true }).fill("Work");
    await popup.getByRole("button", { name: "Save", exact: true }).click();
    await expect(popup.getByText("Directory created.")).toBeVisible();

    // The new directory is selected, so the credential starts in it.
    await popup.getByRole("button", { name: "Add credential" }).click();
    await popup.locator("#cred-name").fill("Example");
    await popup.locator("#cred-username").fill("alice");
    await popup.locator("#cred-password").fill("menu-secret-42!");
    await popup.getByLabel("Primary website").fill("https://example.com");
    await popup.getByRole("button", { name: "Create Credential" }).click();

    const row = popup.getByText("Example", { exact: true });
    await row.click({ button: "right" });
    await expect(menuItem(popup, "Copy TOTP code")).toBeHidden();
    await menuItem(popup, "Copy password").press("p");
    await expect(popup.getByText("Password copied")).toBeVisible();

    const button = popup.getByRole("button", {
        name: "Actions for Example",
        exact: true,
    });
    await button.click();
    await menuItem(popup, "Edit").press("h");
    await expect(menuItem(popup, "Edit")).toBeHidden();

    await button.click();
    await menuItem(popup, "Move to directory").click();
    const search = popup.getByRole("combobox", { name: "Search directories" });
    await search.fill("roo");
    await search.press("Enter");
    await expect(popup.getByText("Credential moved.")).toBeVisible();
    await expect(row).toBeHidden();
});
