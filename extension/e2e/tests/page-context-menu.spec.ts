import type { BrowserContext, Locator, Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { FirefoxContext } from "../firefox/browser";

/**
 * Right-clicks the field and picks our item. Playwright can't reach Chromium's
 * native menu, so there this sends the worker the click event itself.
 */
async function generateFromMenu(context: BrowserContext, field: Locator) {
    await field.click({ button: "right" });
    if ((context as unknown) instanceof FirefoxContext) {
        await (context as unknown as FirefoxContext).chooseContextMenuItem(
            "Generate password with Cryptex Vault",
        );
        return;
    }
    const worker =
        context.serviceWorkers()[0] ??
        (await context.waitForEvent("serviceworker"));
    // The extension adds the item right after it installs.
    await expect(() =>
        worker.evaluate(() =>
            chrome.contextMenus.update("generate-password", { enabled: true }),
        ),
    ).toPass();
    await worker.evaluate(async () => {
        const [tab] = await chrome.tabs.query({ active: true });
        (chrome.contextMenus.onClicked as any).dispatch(
            { menuItemId: "generate-password", frameId: 0 },
            tab,
        );
    });
}

const useGenerated = (page: Page) =>
    page
        .frameLocator('iframe[data-cryptex-autofill="generator"]')
        .getByRole("button", { name: "Use" })
        .click();

test("generates a password from the right-click menu", async ({ context }) => {
    const site = await context.newPage();
    await site.goto("http://127.0.0.1:4173/login");
    await site.evaluate(() => {
        const label = document.createElement("label");
        label.textContent = "Nickname";
        label.append(document.createElement("input"));
        document.body.append(label);
    });
    const username = site.getByLabel("Email");
    const password = site.getByLabel("Password");
    const nickname = site.getByLabel("Nickname");

    // From the username, the generator fills the form's password field.
    await generateFromMenu(context, username);
    await useGenerated(site);
    await expect(password).not.toHaveValue("");
    await expect(username).toHaveValue("");

    // Autofill doesn't detect this field, so only it gets the password.
    const before = await password.evaluate((el: HTMLInputElement) => el.value);
    await generateFromMenu(context, nickname);
    await useGenerated(site);
    await expect(nickname).not.toHaveValue("");
    await expect(password).toHaveValue(before);
});
