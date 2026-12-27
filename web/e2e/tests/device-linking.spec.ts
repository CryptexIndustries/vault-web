/**
 * Links a second browser that has no vault yet through the "Use invitation"
 * tab, over the self-hosted signaling and TURN servers from compose.e2e.yaml,
 * so neither browser needs an Online Services account.
 */
import {
    type Browser,
    expect,
    type Page,
    test,
    type TestInfo,
} from "@playwright/test";

import {
    addLinkingServers,
    createInvitation,
    openServerSettings,
} from "../linking-servers";
import { createVault, finishVaultSetup } from "../vault-helpers";

const credentialName = "Linked example login";

async function linkBrowsers(page: Page, browser: Browser, testInfo: TestInfo) {
    await createVault(page, "Sender vault", "e2e-sender-vault-password-42!");
    await page.getByRole("button", { name: "Add New" }).click();
    const drawer = page.getByRole("dialog", { name: "Add New Credential" });
    await drawer.getByLabel(/^Name/).fill(credentialName);
    await drawer.getByLabel(/^Username \/ Email/).fill("linked@example.com");
    await drawer.getByLabel(/^Password/).fill("linked-secret-42!");
    await drawer.getByRole("button", { name: "Create Credential" }).click();
    await expect(page.getByText(credentialName, { exact: true })).toBeVisible();

    await addLinkingServers(page);
    const words = await createInvitation(
        page,
        testInfo.outputPath("invite.cryxlink"),
    );

    const receiverContext = await browser.newContext();
    const receiver = await receiverContext.newPage();
    await receiver.goto("/app");
    await expect(
        receiver.getByText("Already use Cryptex Vault on another device?"),
    ).toBeVisible();
    await receiver.getByRole("tab", { name: "Use invitation" }).click();
    await receiver
        .getByRole("tabpanel", { name: "Use invitation" })
        .getByRole("button", { name: "Use invitation" })
        .click();

    const receive = receiver.getByRole("dialog", {
        name: "Receive vault data",
    });
    await receive.getByRole("button", { name: /Import file/ }).click();
    await receive
        .locator("input[type=file]")
        .setInputFiles(testInfo.outputPath("invite.cryxlink"));
    await receive.getByRole("button", { name: "Next" }).click();
    await receive.getByPlaceholder("Words shown on sending device").fill(words);
    await receive.getByRole("button", { name: "Receive vault data" }).click();

    await expect(receiver.getByText("Vault received")).toBeVisible({
        timeout: 60_000,
    });
    await expect(
        page.getByRole("dialog", { name: "Device linked" }),
    ).toBeVisible();

    // The received vault exists only in this tab until it's saved.
    await receiver.getByRole("tab", { name: "Create" }).click();
    const leave = receiver.getByRole("alertdialog", {
        name: "Leave without saving this vault?",
    });
    await leave.getByRole("button", { name: "Stay" }).click();
    await expect(receiver.getByText("Vault received")).toBeVisible();

    await expect(
        receiver.getByPlaceholder("Enter your new vault name"),
    ).toHaveValue("Linked vault");
    await receiver
        .getByPlaceholder("Enter your secret key")
        .fill("e2e-receiver-vault-password-42!");
    await receiver.getByRole("button", { name: "Save vault" }).click();
    const recovery = receiver.getByRole("dialog", {
        name: "Save these secrets now",
    });
    await recovery.getByLabel("I have written down the recovery code").check();
    await recovery.getByRole("button", { name: "Continue" }).click();
    await finishVaultSetup(receiver);

    await expect(
        receiver.getByText(credentialName, { exact: true }),
    ).toBeVisible();
    const linked = page.getByRole("dialog", { name: "Device linked" });
    await page.keyboard.press("Escape");
    await expect(linked).toBeHidden();
    return receiver;
}

test("a browser with no vault receives one through Use invitation", async ({
    page,
    browser,
}, testInfo) => {
    const receiver = await linkBrowsers(page, browser, testInfo);
    await receiver.context().close();

    // The sender's new device uses the signaling server, so deleting it warns.
    const settings = await openServerSettings(page);
    await settings.getByRole("tab", { name: "Signaling" }).click();
    await settings
        .getByRole("button", { name: "Delete E2E signaling" })
        .click();
    await expect(settings).toContainText(
        "Used by Second browser. It may stop syncing until you choose another server for it.",
    );
    await settings.getByRole("button", { name: "Keep server" }).click();
    await expect(
        settings.getByRole("button", { name: "Delete E2E signaling" }),
    ).toBeVisible();
});

async function edit(page: Page, name: string) {
    await page
        .getByRole("button", { name: `Actions for ${name}`, exact: true })
        .click();
    await page.getByRole("menuitem", { name: /^Edit/ }).click();
    return page.getByRole("dialog", { name: "Edit Credential" });
}

test("a second edit during overwrite requires another review and both logins can be kept", async ({
    page,
    browser,
}, testInfo) => {
    const other = await linkBrowsers(page, browser, testInfo);
    await expect(other.getByTitle("Device connection active")).toBeVisible();
    const draft = await edit(page, credentialName);
    await draft.getByLabel("Notes").fill("My draft");
    const remote = await edit(other, credentialName);
    await remote.getByLabel(/^Name/).fill("Updated login");
    await remote.locator("#password").fill("remote-password");
    await remote.getByRole("button", { name: "Save Changes" }).click();
    await expect(
        page.locator('[aria-label="Actions for Updated login"]'),
    ).toHaveCount(1);

    await draft.getByRole("button", { name: "Save Changes" }).click();
    const review = page.getByRole("alertdialog");
    await expect(review.getByText("Password", { exact: true })).toBeVisible();
    await expect(review).not.toContainText("remote-password");
    await review.getByRole("button", { name: "Overwrite" }).click();
    const confirm = review.getByRole("button", { name: "Overwrite item" });
    await expect(confirm).toBeVisible();

    const next = await edit(other, "Updated login");
    await next.getByLabel(/^Name/).fill("Latest login");
    await next.locator("#username").fill("latest@example.com");
    await next.getByRole("button", { name: "Save Changes" }).click();
    await expect(
        page.locator('[aria-label="Actions for Latest login"]'),
    ).toHaveCount(1);
    await confirm.click();
    await expect(review.getByText("Username", { exact: true })).toBeVisible();
    await review.getByRole("button", { name: "Save as new" }).click();

    const copy = await edit(other, credentialName);
    await expect(copy.getByLabel("Notes")).toHaveValue("My draft");
    await copy.getByRole("button", { name: "Cancel" }).click();
    const original = await edit(other, "Latest login");
    await expect(original.locator("#password")).toHaveValue("remote-password");
    await expect(original.locator("#username")).toHaveValue(
        "latest@example.com",
    );
    await other.context().close();
});

test("keeps the draft and saves the original login in Root after a directory deletion", async ({
    page,
    browser,
}, testInfo) => {
    const other = await linkBrowsers(page, browser, testInfo);
    await expect(other.getByTitle("Device connection active")).toBeVisible();
    const remote = await edit(other, credentialName);
    await remote.getByLabel(/^Name/).fill("Work login");
    await remote.getByRole("button", { name: "New directory" }).click();
    const directory = other.getByRole("dialog", { name: "Create directory" });
    await directory.getByLabel("Name").fill("Work");
    await directory.getByRole("button", { name: "Save" }).click();
    await remote.getByRole("button", { name: "Save Changes" }).click();

    const draft = await edit(page, "Work login");
    await draft.getByLabel(/^Name/).fill("Recovered login");
    await other.getByRole("button", { name: "Browse directories" }).click();
    await other.getByRole("button", { name: "Manage directories" }).click();
    await other.getByRole("button", { name: "Delete Work" }).click();
    await other.getByRole("button", { name: "Delete directory" }).click();
    const picker = draft.getByRole("button", {
        name: "Directory",
        exact: true,
    });
    await expect(picker).toHaveText("Choose a directory");
    await other.keyboard.press("Escape");

    const save = draft.getByRole("button", { name: "Save Changes" });
    await save.click();
    await expect(draft.getByRole("alert")).toContainText("no longer exists");
    await expect(picker).toBeFocused();
    await picker.click();
    await page.getByRole("menuitem", { name: "Root", exact: true }).click();
    await draft.getByLabel("Notes").fill("Edited after choosing Root");
    await save.click();
    await expect(draft).toBeHidden();
    const saved = await edit(other, "Recovered login");
    await expect(saved.getByLabel("Notes")).toHaveValue(
        "Edited after choosing Root",
    );
    await expect(saved.locator("#password")).toHaveValue("linked-secret-42!");
    await expect(
        other.locator('[aria-label="Actions for Work login"]'),
    ).toHaveCount(0);
    await other.context().close();
});
