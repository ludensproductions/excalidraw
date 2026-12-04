import React from "react";

import { Excalidraw } from "../index";

import { fireEvent, GlobalTestState, render } from "./test-utils";

const { h } = window;

describe("cursorButton", () => {
  // RD-585: a right-click left it stuck at "down", so the library "+" tile
  // kept the stale selection and re-added it on every click
  it("is not left 'down' after a right-click on the canvas", async () => {
    await render(<Excalidraw />);

    fireEvent.pointerDown(GlobalTestState.interactiveCanvas, {
      button: 2,
      clientX: 10,
      clientY: 10,
    });

    expect(h.state.cursorButton).toBe("up");
  });
});
