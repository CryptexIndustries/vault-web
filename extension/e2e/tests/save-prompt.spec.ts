import type { Page } from "@playwright/test";
import { expect, test } from "../fixtures";

const VAULT_PASSWORD = "e2e-vault-password";

const SAVE_PANEL = 'iframe[data-cryptex-autofill="save"]';

async function signIn(page: Page, email: string) {
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(`password of ${email}`);
    await page.getByRole("button", { name: "Sign in" }).click();
}

test("a login's save prompt stays in its own tab", async ({
    context,
    extensionId,
    baseURL,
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
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
    await popup
        .getByRole("textbox", { name: "Password", exact: true })
        .fill(VAULT_PASSWORD);
    await popup.getByRole("button", { name: "Unlock", exact: true }).click();
    await expect(
        popup.getByRole("button", { name: "Vault actions" }),
    ).toBeVisible();

    // The prompt follows the first tab's login to the host it redirects to.
    const first = await context.newPage();
    await first.goto(`${baseURL}/login`);
    await signIn(first, "first@example.test");
    await expect(
        first.frameLocator(SAVE_PANEL).getByLabel("Username"),
    ).toHaveValue("first@example.test");

    // Longer than a new page looks for a pending prompt.
    const second = await context.newPage();
    await second.goto(`${baseURL}/login`);
    await second.waitForTimeout(2000);
    await expect(second.locator(SAVE_PANEL)).toHaveCount(0);

    // Two pending logins don't replace each other.
    await signIn(second, "second@example.test");
    await expect(
        second.frameLocator(SAVE_PANEL).getByLabel("Username"),
    ).toHaveValue("second@example.test");
    await first.goto(baseURL!);
    await expect(
        first.frameLocator(SAVE_PANEL).getByLabel("Username"),
    ).toHaveValue("first@example.test");

    // Dismissing one keeps the other, and the popup still offers that one
    // after its tab closes.
    await first
        .frameLocator(SAVE_PANEL)
        .getByRole("button", { name: "Dismiss" })
        .click();
    await expect(first.locator(SAVE_PANEL)).toHaveCount(0);
    await second.close();
    await popup.reload();
    await expect(popup.getByLabel("Username")).toHaveValue(
        "second@example.test",
    );
    await popup.getByRole("button", { name: "Dismiss" }).click();
    await expect(
        popup.getByRole("button", { name: "Vault actions" }),
    ).toBeVisible();
    await popup.reload();
    await expect(
        popup.getByRole("button", { name: "Vault actions" }),
    ).toBeVisible();
});
