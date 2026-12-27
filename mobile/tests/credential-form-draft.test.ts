import "./mocks/credential-form-ui";
import {
    afterEach,
    beforeEach,
    describe,
    expect,
    it,
    jest,
} from "@jest/globals";
import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { Provider } from "jotai";
import { router } from "expo-router";
import {
    CustomFieldType,
    PasskeyData,
} from "@cryptex-industries/vault-core/proto";

import {
    Directory,
    Vault,
    VaultCredential,
} from "@cryptex-industries/vault-core/vault-utils/vault";
import { vaultWriteCoordinator } from "@cryptex-industries/vault-core/vault-utils/vault-write-coordinator";
import type { VaultMetadata } from "@/app_lib/vault-utils/storage";
import { createVaultOperations } from "@/components/sync-controller";
import {
    CredentialForm,
    type CredentialFormProps,
} from "@/components/vault/credential-form";
import {
    unlockedVaultAtom,
    unlockedVaultMetadataAtom,
    vaultStore as store,
} from "@/utils/atoms";
import { setVaultDEKInSession } from "@/utils/vault-session";

jest.mock("@/vault-core-runtime", () => ({}));
jest.mock("react-native", () => ({
    Platform: { OS: "android" },
    Pressable: "Pressable",
    View: "View",
}));
jest.mock("@/components/vault/ssh-key-form", () => ({
    SSHKeyForm: "SSHKeyForm",
}));
jest.mock("@react-native-async-storage/async-storage", () => ({}));

const save: VaultMetadata["save"] = jest.fn(async () => {});
let renderer: ReactTestRenderer | undefined;

beforeEach(() => {
    (
        globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    (
        globalThis as { IS_REACT_NATIVE_TEST_ENVIRONMENT?: boolean }
    ).IS_REACT_NATIVE_TEST_ENVIRONMENT = true;
    setVaultDEKInSession({ type: "secret" } as CryptoKey);
    store.set(unlockedVaultAtom, new Vault());
    store.set(unlockedVaultMetadataAtom, { save } as VaultMetadata);
});

afterEach(async () => {
    await act(async () => renderer?.unmount());
    renderer = undefined;
    delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean })
        .IS_REACT_ACT_ENVIRONMENT;
    delete (globalThis as { IS_REACT_NATIVE_TEST_ENVIRONMENT?: boolean })
        .IS_REACT_NATIVE_TEST_ENVIRONMENT;
});

function credential(id: string, name: string): VaultCredential {
    return Object.assign(new VaultCredential(), {
        ID: id,
        Name: name,
        Username: `${id}@example.test`,
        Password: "saved-password",
    });
}

function tree(props: CredentialFormProps) {
    return createElement(
        Provider,
        { store },
        createElement(CredentialForm, props),
    );
}

async function mount(
    credentials: VaultCredential[],
    props: CredentialFormProps = {},
) {
    store.get(unlockedVaultAtom).Credentials = credentials;
    await act(async () => {
        renderer = create(tree({ credentialId: credentials[0]?.ID, ...props }));
    });
}

function labelled(accessibilityLabel: string) {
    return renderer!.root.findByProps({ accessibilityLabel });
}

async function press(label: string) {
    await act(async () => {
        renderer!.root.findByProps({ children: label }).props.onPress();
        await vaultWriteCoordinator.runSnapshot(async () => undefined);
    });
}

describe("credential editor drafts", () => {
    it("initializes request prefills once and preserves later edits", async () => {
        const saved = credential("first", "Saved name");
        const initialValues = { Password: "request-password" };
        await mount([saved], { initialValues });
        expect(labelled("Password").props.value).toBe("request-password");
        await act(async () =>
            labelled("Password").props.onChangeText("edited-password"),
        );
        await act(async () =>
            renderer!.update(
                tree({
                    credentialId: saved.ID,
                    initialValues: { ...initialValues },
                }),
            ),
        );
        expect(labelled("Password").props.value).toBe("edited-password");
    });

    it("starts a fresh draft when the edited credential ID changes", async () => {
        const first = credential("first", "First name");
        const second = credential("second", "Second name");
        await mount([first, second]);
        await act(async () =>
            labelled("Credential name").props.onChangeText("First draft"),
        );
        await act(async () =>
            renderer!.update(tree({ credentialId: second.ID })),
        );
        expect(labelled("Credential name").props.value).toBe("Second name");
        expect(labelled("Credential username").props.value).toBe(
            "second@example.test",
        );
    });

    it("saves edits and keeps metadata when sync changes a different login", async () => {
        const saved = Object.assign(credential("first", "Saved name"), {
            Version: 2,
            DateCreatedTimestamp: 1234,
        });
        const other = credential("other", "Other");
        const onSaved = jest.fn<(saved: VaultCredential) => void>();
        await mount([saved, other], { onSaved });
        await act(async () =>
            labelled("Credential name").props.onChangeText("Draft name"),
        );

        const incoming = { ...other, Version: 1, Password: "new" };
        await Promise.all([
            createVaultOperations().updateItems([], [incoming], [], [], []),
            press("Save item"),
        ]);

        const [updated, synced] = store.get(unlockedVaultAtom).Credentials;
        expect(synced?.Password).toBe("new");
        expect(updated).toMatchObject({
            Name: "Draft name",
            Version: 3,
            DateCreatedTimestamp: 1234,
        });
        expect(onSaved).toHaveBeenCalledWith(updated);
    });

    it("requires another review if the item changes again during overwrite", async () => {
        const saved = credential("first", "Saved name");
        await mount([saved]);
        await act(async () =>
            labelled("Credential name").props.onChangeText("Draft name"),
        );
        const sync = createVaultOperations();
        const incoming = { ...saved, Version: 1, Password: "remote-password" };
        await Promise.all([
            sync.updateItems([], [incoming], [], [], []),
            press("Save item"),
        ]);
        expect(
            renderer!.root
                .findAllByType("DialogDescription" as never)
                .flatMap((node) => node.children),
        ).toContain("Password");
        await press("Cancel");
        expect(labelled("Credential name").props.value).toBe("Draft name");
        await press("Save item");
        await press("Overwrite");

        const newer = { ...incoming, Version: 2, Notes: "Other device" };
        await Promise.all([
            sync.updateItems([], [newer], [], [], []),
            press("Overwrite item"),
        ]);
        expect(store.get(unlockedVaultAtom).Credentials[0]).toMatchObject({
            Notes: newer.Notes,
            Password: newer.Password,
        });
        await press("Overwrite");
        await press("Overwrite item");

        const [updated] = store.get(unlockedVaultAtom).Credentials;
        expect(updated).toMatchObject({
            ID: saved.ID,
            Name: "Draft name",
            Password: saved.Password,
            Notes: "",
            Version: 3,
        });
    });

    it("copies the passkey and keeps both versions when the revision numbers match", async () => {
        const saved = Object.assign(credential("first", "Saved name"), {
            Version: 2,
            Hash: "opening-hash",
            Username: " account ",
            Passkey: PasskeyData.create({
                CredentialID: "original-passkey",
                RPID: "example.test",
                PrivateKey: "test-key",
                SignCount: 7,
            }),
        });
        await mount([saved]);
        await act(async () => {
            labelled("Credential name").props.onChangeText("Draft name");
            labelled("Password").props.onChangeText("draft-password");
        });
        const incoming = {
            ...saved,
            Password: "incoming-password",
            DateModifiedTimestamp: saved.DateModifiedTimestamp + 1,
        };
        await act(async () =>
            createVaultOperations().updateItems([], [incoming], [], [], []),
        );
        await press("Save item");
        await press("Save as new");

        const [original, copy] = store.get(unlockedVaultAtom).Credentials;
        expect(original).toMatchObject({
            ID: saved.ID,
            Password: incoming.Password,
        });
        expect(copy).toMatchObject({
            Name: "Draft name",
            Password: "draft-password",
            Username: saved.Username,
            Passkey: saved.Passkey,
        });
        expect(copy!.ID).not.toBe(saved.ID);
        expect(router.replace).toHaveBeenCalledWith(
            `/(app)/(tabs)/vault/${copy!.ID}`,
        );
    });

    it("saves a newly named Boolean field as false without toggling it", async () => {
        await mount([credential("first", "Saved name")]);
        await act(async () => labelled("Add custom field").props.onPress());
        await act(async () =>
            labelled("Custom field 1 name").props.onChangeText("Remember me"),
        );
        await act(async () =>
            labelled("Change field type, Text").props.onPress(),
        );
        await act(async () =>
            renderer!.root
                .findByProps({ children: "Bool" })
                .parent!.props.onPress(),
        );
        expect(labelled("Remember me boolean value").props.value).toBe(false);

        await press("Save item");

        expect(
            store.get(unlockedVaultAtom).Credentials[0]!.CustomFields,
        ).toMatchObject([
            {
                Name: "Remember me",
                Type: CustomFieldType.Boolean,
                Value: "false",
            },
        ]);
    });

    it("keeps the original item and waits for Save when its directory disappears", async () => {
        const directory = new Directory("Work");
        const saved = credential("first", "Saved name");
        saved.DirectoryID = directory.ID;
        store.get(unlockedVaultAtom).Directories = [directory];
        await mount([saved]);
        await act(async () =>
            labelled("Credential name").props.onChangeText("Draft name"),
        );

        const deleted = { ...directory, Deleted: true, Version: 1 };
        await Promise.all([
            createVaultOperations().updateItems([deleted], [], [], [], []),
            press("Save item"),
        ]);
        expect(labelled("Credential name").props.value).toBe("Draft name");
        expect(renderer!.root.findAllByType("Dialog" as never)).toHaveLength(0);
        expect(
            renderer!.root.findByType("Notice" as never).props.message,
        ).toContain("directory no longer exists");
        await act(async () => labelled("Choose directory").props.onPress());
        await act(async () => {
            renderer!.root
                .findByProps({ children: "No directory" })
                .parent!.props.onPress();
            await vaultWriteCoordinator.runSnapshot(async () => undefined);
        });
        expect(renderer!.root.findAllByType("Notice" as never)).toHaveLength(0);
        expect(save).toHaveBeenCalledTimes(1);
        await press("Save item");
        expect(store.get(unlockedVaultAtom).Credentials).toMatchObject([
            {
                ID: saved.ID,
                Name: "Draft name",
                DirectoryID: "",
                Deleted: false,
            },
        ]);
    });

    it("offers a copy but no overwrite when the item itself was deleted", async () => {
        const saved = credential("first", "Saved name");
        await mount([saved]);
        await act(async () =>
            labelled("Credential name").props.onChangeText("Draft name"),
        );
        const deleted = { ...saved, Deleted: true, Version: 1, Password: "" };
        await Promise.all([
            createVaultOperations().updateItems([], [deleted], [], [], []),
            press("Save item"),
        ]);
        expect(
            renderer!.root.findAllByProps({ children: "Overwrite" }),
        ).toHaveLength(0);
        await press("Save as new");

        const [original, copy] = store.get(unlockedVaultAtom).Credentials;
        expect(original).toMatchObject({ ID: saved.ID, Deleted: true });
        expect(copy).toMatchObject({
            Name: "Draft name",
            Password: saved.Password,
            Deleted: false,
        });
        expect(copy!.ID).not.toBe(saved.ID);
    });

    it("ignores duplicate saves and Cancel during creation and skips navigation after unmount", async () => {
        await mount([], { initialValues: { Name: "New login" } });
        const pending = Promise.withResolvers<void>();
        jest.mocked(save).mockReturnValueOnce(pending.promise);

        try {
            await act(async () => {
                const submit = renderer!.root.findByProps({
                    testID: "credential-submit",
                }).props.onPress;
                submit();
                submit();
                renderer!.root.findByType("TaskScreen" as never).props.onBack();
            });
            await act(async () => renderer!.unmount());
            renderer = undefined;
        } finally {
            pending.resolve();
            await vaultWriteCoordinator.runSnapshot(async () => undefined);
        }
        expect(save).toHaveBeenCalledTimes(1);
        expect(router.back).not.toHaveBeenCalled();
        expect(router.replace).not.toHaveBeenCalled();
    });
});
