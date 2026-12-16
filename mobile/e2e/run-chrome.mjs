// Chrome can omit web content from Android's accessibility tree.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { chromium, expect } from "@playwright/test";
import { run } from "./ios-simulator.mjs";

const serial = process.env.MAESTRO_DEVICE;
if (!serial || serial === process.env.CRYPTEX_E2E_PROTECTED_DEVICE)
    throw new Error("Select a dedicated Android test device.");

const adb = (...args) =>
    execFileSync("adb", ["-s", serial, ...args], { encoding: "utf8" }).trim();
const path = "/" + randomUUID();

async function chromeStep(step) {
    const live =
        step === "live registration" || step === "submit live registration";
    const port = adb(
        "forward",
        "tcp:0",
        "localabstract:chrome_devtools_remote",
    );
    let browser, page;
    try {
        // launchApp restarts Chrome. Retry the connection, never the action.
        await expect(async () => {
            if (!browser?.isConnected())
                browser = await chromium.connectOverCDP(
                    `http://127.0.0.1:${port}`,
                    {
                        noDefaults: true,
                        timeout: 5000,
                    },
                );
            for (const tab of browser.contexts()[0].pages()) {
                const matches = live
                    ? tab.url() ===
                      "https://autofill.me/form/registration-simple"
                    : tab.url().startsWith("http://localhost:43110/");
                if (!matches) continue;
                if (
                    await tab.evaluate(
                        () => document.visibilityState === "visible",
                    )
                ) {
                    page = tab;
                    return;
                }
            }
            throw new Error("No test page is visible in Chrome.");
        }).toPass({ timeout: 15000 });
        page.setDefaultTimeout(5000);
        await perform(page, step);
    } finally {
        await browser?.close();
        adb("forward", "--remove", `tcp:${port}`);
    }
}

async function perform(page, step) {
    const text = (value) =>
        expect(page.getByText(value, { exact: true })).toBeVisible();
    const button = (name) =>
        page.getByRole("button", { name, exact: true }).click();
    const field = (name) => page.getByLabel(name, { exact: true });
    const status = (value) =>
        expect(page.getByRole("status")).toHaveText(value);
    switch (step) {
        case "Create account A":
        case "Create account B":
        case "Use account A":
        case "Use any passkey":
        case "Try duplicate account A":
        case "Start cancellable create":
            await text("Deterministic passkey fixture");
            return button(step);
        case "Passkey A created":
        case "Passkey B created":
        case "Authenticated account A":
        case "Authenticated account B":
            return status(step);
        case "Duplicate rejected":
            return status("Duplicate rejected: InvalidStateError");
        case "Create cancelled":
            return status(/^Create cancelled: .*Error$/);
        case "focus fallback login":
        case "focus fallback page": {
            const input = field(
                step === "focus fallback login" ? "Username" : "Page username",
            );
            await input.blur();
            return input.click();
        }
        case "empty login":
        case "login":
            await text("Deterministic login fixture");
            await text("Login fields empty");
            if (step === "login") await field("Username").click();
            return;
        case "cancelled login":
            await expect(field("Username")).toHaveValue("");
            await expect(field("Password")).toHaveValue("");
            await button("Sign in");
            return text("No credentials submitted");
        case "submit login":
            await text("Login fields filled");
            await button("Sign in");
            await text("Verification required");
            return text("Signed in as fixture@example.test");
        case "code":
            return field("Verification code").click();
        case "verify":
            await button("Verify");
            return text("Accepted the fixture authenticator code");
        case "auto-lock":
            await text("Background auto-lock fixture");
            await text("Waiting for the one-minute auto-lock interval");
            return expect(
                page.getByText("Auto-lock interval elapsed"),
            ).toBeVisible({ timeout: 90000 });
        case "empty frames":
        case "focus frame":
        case "focus page":
            await text("Frame origin fixture");
            await text("Page empty");
            await text("Visible frame empty");
            await text("Off-screen frame empty");
            await text("Exact frame values empty");
            if (step === "empty frames") return;
            if (step === "focus frame")
                return page
                    .frameLocator('iframe[title="Different-site login form"]')
                    .getByLabel("Frame username")
                    .click();
            return field("Page username").click();
        case "frame only":
            await text("Page empty");
            await text("Visible frame filled");
            return text("Off-screen frame empty");
        case "page only":
            await text("Page filled");
            await text("Visible frame empty");
            return text("Off-screen frame empty");
        case "fallback fill":
            await text("Frame origin fixture");
            await text("Page filled");
            await text("Visible frame filled");
            return text("Exact frame values matched");
        case "register":
            await text("Deterministic registration fixture");
            await field("Email address").fill(
                "earlier-browser-email@example.test",
            );
            await field("New username").fill("browser-new@example.test");
            await field("New password").fill("browser-new-password");
            await field("Confirm password").fill("browser-new-password");
            return button("Create account");
        case "refill":
            await text("Deterministic registration fixture");
            return field("Email address").click();
        case "submit refill":
        case "registered":
            if (step === "submit refill") await button("Create account");
            return text("Created browser-new@example.test");
        case "live registration":
            await field("Email").fill("hdbjd@jfjr.com");
            await field("Username").fill("userrname");
            await field("Password").fill("t1234");
            return field("Confirm Password").fill("t1234");
        case "submit live registration":
            return button("Register");
        default:
            throw new Error(`Unknown Chrome step: ${step}`);
    }
}

const server = createServer(async (request, response) => {
    if (request.method !== "POST" || request.url !== path) {
        response.writeHead(404).end();
        return;
    }
    try {
        const step = request.headers["x-step"];
        console.log("Chrome:", step);
        await chromeStep(step);
        response.end("OK");
    } catch (error) {
        console.error(error.message);
        response.writeHead(500).end(error.message);
    }
});
try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    process.env.MAESTRO_CHROME = `http://127.0.0.1:${server.address().port}${path}`;
    const [program, ...args] = process.argv.slice(2);
    await run(program, args);
} finally {
    server.close();
}
