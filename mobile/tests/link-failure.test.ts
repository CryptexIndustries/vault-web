import { describe, expect, it } from "@jest/globals";
import { receiveNextStep } from "@/utils/link-failure";

describe("next step after a failed receive", () => {
    it.each([
        [
            { mergePending: false, usesOnlineServicesDevice: true },
            "new-invitation",
        ],
        [
            { mergePending: false, usesOnlineServicesDevice: false },
            "retry-link",
        ],
        [{ mergePending: true, usesOnlineServicesDevice: true }, "retry-merge"],
    ])("%j: %s", (failure, next) => {
        expect(receiveNextStep(failure)).toBe(next);
    });
});
