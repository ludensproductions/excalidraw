import React from "react";

import { actionAddToLibrary } from "../actions/actionAddToLibrary";
import { Excalidraw } from "../index";

import { API } from "./helpers/api";
import { act, render, waitFor } from "./test-utils";

// RD-585: "Add to library" on something that is already there (e.g. inserted
// from the library and selected again on the board) used to copy it again
describe("add to library from the context menu", () => {
  it("doesn't add the same element twice", async () => {
    await render(<Excalidraw />);
    const rectangle = API.createElement({ type: "rectangle" });
    API.setElements([rectangle]);
    API.setSelectedElements([rectangle]);

    await act(async () => {
      await window.h.app.actionManager.executeAction(actionAddToLibrary);
    });
    await waitFor(async () =>
      expect(await window.h.app.library.getLatestLibrary()).toHaveLength(1),
    );

    // moved on the board and selected again: still the same element
    API.updateElement(rectangle, { x: rectangle.x + 200 });
    API.setSelectedElements([rectangle]);
    await act(async () => {
      await window.h.app.actionManager.executeAction(actionAddToLibrary);
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await window.h.app.library.getLatestLibrary()).toHaveLength(1);
    expect(window.h.state.toast?.message).toBe("Already in your library");

    // a changed copy is a different item
    API.updateElement(rectangle, { strokeColor: "#e03131" });
    API.setSelectedElements([rectangle]);
    await act(async () => {
      await window.h.app.actionManager.executeAction(actionAddToLibrary);
    });
    await waitFor(async () =>
      expect(await window.h.app.library.getLatestLibrary()).toHaveLength(2),
    );
  });
});
