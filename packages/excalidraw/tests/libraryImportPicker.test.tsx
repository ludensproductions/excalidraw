import { act, fireEvent, queryByTestId } from "@testing-library/react";

import { Excalidraw } from "../index";

import { render, waitFor } from "./test-utils";

describe("library import picker (RD-583)", () => {
  it("only offers Excalidraw library files", async () => {
    const accepts: string[] = [];
    const clickSpy = vi
      .spyOn(HTMLInputElement.prototype, "click")
      .mockImplementation(function (this: HTMLInputElement) {
        accepts.push(this.accept);
        this.dispatchEvent(new Event("cancel"));
      });

    const { container } = await render(
      <Excalidraw
        initialData={{
          appState: { openSidebar: { name: "default", tab: "library" } },
        }}
      />,
    );

    await waitFor(() =>
      expect(
        container.querySelector(".library-menu-dropdown-container"),
      ).not.toBeNull(),
    );
    fireEvent.click(
      container.querySelector(".library-menu-dropdown-container button")!,
    );
    await act(async () => {
      fireEvent.click(queryByTestId(container, "lib-dropdown--load")!);
    });

    await waitFor(() => expect(accepts).toHaveLength(1));
    expect(accepts[0].split(",")).toEqual(
      expect.arrayContaining([".excalidrawlib", ".json"]),
    );
    clickSpy.mockRestore();
  });
});
