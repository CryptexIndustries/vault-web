import { expect, test } from "../fixtures";

test("saves and fills a login on a plain http page", async ({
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
        .fill("e2e-vault-password");
    await vaultPage
        .getByRole("button", { name: "Unlock", exact: true })
        .click();
    await expect(
        vaultPage.getByRole("button", { name: "Browse directories" }),
    ).toBeVisible();

    const site = await context.newPage();
    // *.garage.e2e resolves to loopback, but unlike 127.0.0.1 it isn't a secure
    // context.
    await site.goto("http://login.garage.e2e:4173/login");
    expect(await site.evaluate(() => isSecureContext)).toBe(false);
    // Stay on this page, where the save panel has to work too.
    await site.evaluate(() => {
        document.querySelector("form")!.onsubmit = () => false;
    });
    const username = site.getByLabel("Email");
    const password = site.getByLabel("Password");
    await username.fill("person@example.test");
    await password.fill("http-password");
    await site.getByRole("button", { name: "Sign in" }).click();
    await site
        .frameLocator('iframe[data-cryptex-autofill="save"]')
        .getByRole("button", { name: "Save", exact: true })
        .click();
    await expect(
        site.locator('iframe[data-cryptex-autofill="save"]'),
    ).toHaveCount(0);

    await site.reload();
    await username.click();
    await site.locator('[data-cryptex-autofill="icon"]').click();
    await site
        .frameLocator('iframe[data-cryptex-autofill="menu"]')
        .getByRole("button", { name: /person@example\.test/ })
        .click();
    await expect(username).toHaveValue("person@example.test");
    await expect(password).toHaveValue("http-password");
});
