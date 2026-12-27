type InvitationAccess = {
    hasSession: boolean;
    permissions?: {
        root: boolean;
        canLink: boolean;
    } | null;
};

export type InvitationAccessIssue = "signed-out" | "not-root" | "unavailable";

export function invitationAccessIssue({
    hasSession,
    permissions,
}: InvitationAccess): InvitationAccessIssue | null {
    if (!hasSession || !permissions) return "signed-out";
    if (!permissions.root) return "not-root";
    return permissions.canLink ? null : "unavailable";
}

export async function removePendingInvitationDevice(
    deviceId: string,
    promoted: boolean,
    setRoot: (input: { id: string; root: boolean }) => Promise<unknown>,
    remove: (input: { id: string }) => Promise<unknown>,
): Promise<void> {
    if (promoted) await setRoot({ id: deviceId, root: false });
    await remove({ id: deviceId });
}
