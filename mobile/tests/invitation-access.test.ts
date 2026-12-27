import { describe, expect, it, jest } from "@jest/globals";
import {
    invitationAccessIssue,
    removePendingInvitationDevice,
} from "@/utils/invitation-access";

const allowed = { root: true, canLink: true };

describe("invitation account access", () => {
    it.each([
        [{ hasSession: false, permissions: allowed }, "signed-out"],
        [{ hasSession: true, permissions: undefined }, "signed-out"],
        [
            { hasSession: true, permissions: { ...allowed, root: false } },
            "not-root",
        ],
        [
            { hasSession: true, permissions: { ...allowed, canLink: false } },
            "unavailable",
        ],
        [{ hasSession: true, permissions: allowed }, null],
    ])("checks the account: %j", (access, issue) => {
        expect(invitationAccessIssue(access)).toBe(issue);
    });
});

describe("cancelled invitation cleanup", () => {
    it("removes root access before deleting a promoted registration", async () => {
        const calls: unknown[] = [];
        await removePendingInvitationDevice(
            "peer",
            true,
            async (input) => {
                calls.push(["root", input]);
            },
            async (input) => {
                calls.push(["remove", input]);
            },
        );
        expect(calls).toEqual([
            ["root", { id: "peer", root: false }],
            ["remove", { id: "peer" }],
        ]);
    });

    it("leaves ordinary invitations independent of root promotion permission", async () => {
        const setRoot = jest.fn<() => Promise<void>>();
        const remove = jest.fn<() => Promise<void>>().mockResolvedValue();
        await removePendingInvitationDevice("peer", false, setRoot, remove);
        expect(setRoot).not.toHaveBeenCalled();
        expect(remove).toHaveBeenCalledWith({ id: "peer" });
    });

    it("reports failed demotion without attempting prohibited root removal", async () => {
        const remove = jest.fn<() => Promise<void>>();
        await expect(
            removePendingInvitationDevice(
                "peer",
                true,
                async () => {
                    throw new Error("offline");
                },
                remove,
            ),
        ).rejects.toThrow("offline");
        expect(remove).not.toHaveBeenCalled();
    });
});
