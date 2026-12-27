import { act } from "react";
import { createRoot } from "react-dom/client";
import { VirtuosoMockContext } from "react-virtuoso";
import { expect, it, jest } from "@jest/globals";
import { Directory } from "@cryptex-industries/vault-core/vault-utils/vault";
import { MoveToDirectoryDialog } from "@/components/vault-dashboard/directory-dialogs";

it("moves to the highlighted directory even if a sync shifts the list", () => {
    (
        globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    window.matchMedia = () => ({ matches: false }) as MediaQueryList;
    const onMove = jest.fn();
    const root = createRoot(document.createElement("div"));
    const show = (names: string[]) =>
        act(() =>
            root.render(
                <VirtuosoMockContext.Provider
                    value={{ viewportHeight: 220, itemHeight: 40 }}
                >
                    <MoveToDirectoryDialog
                        open
                        onOpenChange={jest.fn()}
                        subject="3 credentials"
                        directories={names.map((name) =>
                            Object.assign(new Directory(name), { ID: name }),
                        )}
                        currentDirectoryID=""
                        onMove={onMove}
                    />
                </VirtuosoMockContext.Provider>,
            ),
        );
    show(["Alpha", "Bravo"]);
    const search = document.querySelector("[role=combobox]")!;
    const press = (key: string) =>
        act(() => {
            search.dispatchEvent(
                new KeyboardEvent("keydown", { key, bubbles: true }),
            );
        });

    press("Enter");
    expect(onMove).not.toHaveBeenCalled();

    press("ArrowDown");
    press("ArrowDown");
    show(["Aardvark", "Alpha", "Bravo"]);
    press("Enter");
    expect(onMove.mock.calls).toEqual([["Bravo"]]);

    show(["Bravo"]);
    act(() => {
        Object.getOwnPropertyDescriptor(
            HTMLInputElement.prototype,
            "value",
        )!.set!.call(search, "b");
        search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    show(["Abacus", "Bravo"]);
    onMove.mockClear();
    press("Enter");
    expect(onMove).toHaveBeenLastCalledWith("Bravo");
    act(() => root.unmount());
});
