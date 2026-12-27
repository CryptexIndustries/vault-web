import { CONTEXT_MENU_GENERATE } from "../types/sw-messaging";
import { handleOpenPopup } from "./autofill-router";

/**
 * Adds the password generator to the browser's right-click menu on website
 * text fields. The browser keeps the item across worker restarts.
 */
export function registerContextMenu(): void {
    chrome.runtime.onInstalled.addListener(() => {
        chrome.contextMenus.removeAll(() => {
            const name = chrome.runtime.getManifest().action?.default_title;
            chrome.contextMenus.create({
                id: "generate-password",
                title: `Generate password with ${name}`,
                contexts: ["editable"],
                documentUrlPatterns: ["http://*/*", "https://*/*"],
            });
        });
    });

    chrome.contextMenus.onClicked.addListener(async (info, tab) => {
        if (tab?.id == null) return;
        const opened = await chrome.tabs
            .sendMessage(
                tab.id,
                { kind: CONTEXT_MENU_GENERATE },
                { frameId: info.frameId },
            )
            // Chromium tabs opened before an update have no content script.
            .catch(() => false);
        if (!opened) await handleOpenPopup();
    });
}
