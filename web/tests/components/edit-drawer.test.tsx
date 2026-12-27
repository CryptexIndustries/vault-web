/**
 * @jest-environment jsdom
 */
import {
    afterEach,
    beforeEach,
    describe,
    expect,
    it,
    jest,
} from "@jest/globals";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { setNativeValue, waitFor } from "../helpers/dom";
import { EditDrawer } from "@/components/vault-dashboard/edit-drawer";
import { CustomFieldType } from "@cryptex-industries/vault-core/proto";
import {
    type CredentialFormSchemaType,
    Directory,
    TOTP,
    VaultCredential,
} from "@cryptex-industries/vault-core/vault-utils/vault";

(
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

describe("EditDrawer", () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        container = document.createElement("div");
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
    });

    it("keeps in-progress username and password when the selected directory changes", async () => {
        const props = {
            credential: null,
            isOpen: true,
            onClose: () => undefined,
            onSave: async () => true,
            onCreateDirectory: () => undefined,
        };
        await act(async () =>
            root.render(<EditDrawer {...props} directories={[]} />),
        );
        await act(async () => {
            setNativeValue(
                document.getElementById("username") as HTMLInputElement,
                "user@example.com",
            );
            setNativeValue(
                document.getElementById("password") as HTMLInputElement,
                "correct-horse",
            );
        });

        const directory = new Directory("Work");
        await act(async () => {
            root.render(
                <EditDrawer
                    {...props}
                    directories={[directory]}
                    initialDirectoryID={directory.ID}
                />,
            );
        });
        expect(
            (document.getElementById("username") as HTMLInputElement).value,
        ).toBe("user@example.com");
        expect(
            (document.getElementById("password") as HTMLInputElement).value,
        ).toBe("correct-horse");
    });

    it("keeps authenticator and Boolean field edits separate from the saved item", async () => {
        const onSave = jest.fn(async (_form: CredentialFormSchemaType) => true);
        const credential = Object.assign(new VaultCredential(), {
            ID: "credential",
            Name: "Archived import",
            TOTP: Object.assign(new TOTP(), {
                Label: "Example",
                Secret: "ORIGINAL",
            }),
            CustomFields: [
                {
                    ID: "archived",
                    Name: "Archived",
                    Type: CustomFieldType.Boolean,
                    Value: "true",
                },
            ],
        });

        await act(async () => {
            root.render(
                <EditDrawer
                    credential={credential}
                    isOpen={true}
                    onClose={() => undefined}
                    onSave={onSave}
                    directories={[]}
                    onCreateDirectory={() => undefined}
                />,
            );
        });

        const checkbox = document.querySelector(
            '[aria-label="Custom field value"]',
        );
        expect(checkbox).not.toBeNull();
        expect(checkbox!.getAttribute("aria-checked")).toBe("true");

        await act(async () => {
            setNativeValue(
                document.getElementById("totp-secret") as HTMLInputElement,
                "DRAFT",
            );
            checkbox!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });
        expect(checkbox!.getAttribute("aria-checked")).toBe("false");

        expect(credential.TOTP.Secret).toBe("ORIGINAL");

        const saveButton = Array.from(
            document.querySelectorAll<HTMLButtonElement>("button"),
        ).find((button) => button.textContent?.includes("Save Changes"));
        await act(async () => saveButton!.click());
        const form = await waitFor(() => onSave.mock.calls[0]?.[0]);
        expect(form).toMatchObject({
            TOTP: { Secret: "DRAFT" },
            CustomFields: [
                {
                    Name: "Archived",
                    Type: CustomFieldType.Boolean,
                    Value: "false",
                },
            ],
        });
    });
});
