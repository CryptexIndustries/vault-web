import type { GeneratorSettingsStore } from "@/components/ui/password-generator";

const KEY = "passwordGenerator";

// The popup and the in-page generator can't rely on sharing localStorage.
export const extensionGeneratorSettings: GeneratorSettingsStore = {
    load: async () => (await chrome.storage.local.get(KEY))[KEY],
    save: (settings) => chrome.storage.local.set({ [KEY]: settings }),
};
