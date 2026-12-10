import AsyncStorage from "@react-native-async-storage/async-storage";
import { iosCredentials } from "@/utils/ios-credentials";
import type {
    GeneratorOptions,
    GeneratorType,
} from "@/utils/password-generation";

/** PasswordGenerator.Settings in targets/autofill/Core/PasswordGenerator.swift. */
export type GeneratorSettings = {
    type: GeneratorType;
    random: GeneratorOptions;
    memorable: GeneratorOptions;
};

const KEY = "cryptex:password-generator";

// On iOS the settings live in the App Group, which the AutoFill extension shares.
export async function loadGeneratorSettings(): Promise<GeneratorSettings | null> {
    try {
        const saved = iosCredentials
            ? await iosCredentials.getGeneratorSettings()
            : await AsyncStorage.getItem(KEY);
        return saved ? JSON.parse(saved) : null;
    } catch {
        return null;
    }
}

export async function saveGeneratorSettings(
    settings: GeneratorSettings,
): Promise<void> {
    const json = JSON.stringify(settings);
    try {
        if (iosCredentials) await iosCredentials.setGeneratorSettings(json);
        else await AsyncStorage.setItem(KEY, json);
    } catch {
        // The generator works without saved settings.
    }
}
