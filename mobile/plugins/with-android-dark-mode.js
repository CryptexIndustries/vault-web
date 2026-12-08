const { withMainActivity } = require("@expo/config-plugins");

const SUPER = "    super.onCreate(null)";
// Expo applies userInterfaceStyle only after React Native has styled the
// navigation bar, so phones set to a light theme got a white bar.
const DARK_MODE = `    androidx.appcompat.app.AppCompatDelegate.setDefaultNightMode(
      androidx.appcompat.app.AppCompatDelegate.MODE_NIGHT_YES)
`;

module.exports = (config) =>
    withMainActivity(config, (mod) => {
        const { contents } = mod.modResults;
        if (contents.includes(DARK_MODE)) return mod;
        if (!contents.includes(SUPER)) {
            throw new Error(
                "with-android-dark-mode: MainActivity super.onCreate not found",
            );
        }
        mod.modResults.contents = contents.replace(SUPER, DARK_MODE + SUPER);
        return mod;
    });
