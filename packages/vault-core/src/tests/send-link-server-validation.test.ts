import { describe, expect, it } from "@jest/globals";

import { ONLINE_SERVICES_SELECTION_ID as ONLINE } from "../consts";
import { hasValidServerSelections } from "../synchronization-utils";

describe("hasValidServerSelections", () => {
    it.each<[boolean, string, string[], string[], boolean]>([
        [false, "signal", ["stun"], [], true],
        [false, "signal", [], ["turn"], true],
        [false, "signal", ["stun"], ["turn"], true],
        [false, "signal", [], [], false],
        [false, "signal", [], ["missing"], false],
        [false, "", [], ["turn"], false],
        [true, ONLINE, [ONLINE], [ONLINE], true],
        [true, ONLINE, [], ["turn"], true],
        [true, ONLINE, [], [], false],
    ])(
        "Online Services %s, signaling %s, STUN %j, TURN %j",
        (enabled, signaling, stun, turn, valid) => {
            expect(
                hasValidServerSelections(
                    enabled,
                    signaling,
                    stun,
                    turn,
                    [{ ID: "signal" }],
                    [{ ID: "stun" }],
                    [{ ID: "turn" }],
                ),
            ).toBe(valid);
        },
    );
});
