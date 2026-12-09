import React from "react";

import { Excalidraw } from "../index";

import { API } from "./helpers/api";
import { Keyboard, Pointer } from "./helpers/ui";
import { act, render } from "./test-utils";

const { h } = window;
const mouse = new Pointer("mouse");

// RD-596: read-only collaborators select elements (to reference them in a
// comment) without being able to edit them.
describe("selection in view mode", () => {
  const setup = async (viewModeSelectionEnabled: boolean) => {
    await render(
      <Excalidraw
        viewModeEnabled
        viewModeSelectionEnabled={viewModeSelectionEnabled}
      />,
    );
    const rect1 = API.createElement({
      type: "rectangle",
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      backgroundColor: "red",
      fillStyle: "solid",
      groupIds: ["g1"],
    });
    const rect2 = API.createElement({
      type: "rectangle",
      x: 120,
      y: 0,
      width: 100,
      height: 100,
      backgroundColor: "red",
      fillStyle: "solid",
      groupIds: ["g1"],
    });
    const lone = API.createElement({
      type: "rectangle",
      x: 400,
      y: 0,
      width: 100,
      height: 100,
      backgroundColor: "red",
      fillStyle: "solid",
    });
    act(() => {
      API.setElements([rect1, rect2, lone]);
    });
    mouse.reset();
    return { rect1, rect2, lone };
  };

  it("a click selects the whole group", async () => {
    const { rect1, rect2 } = await setup(true);
    mouse.clickAt(50, 50);
    expect(h.state.selectedElementIds).toEqual({
      [rect1.id]: true,
      [rect2.id]: true,
    });
    expect(h.state.selectedGroupIds).toEqual({ g1: true });
  });

  it("shift+click adds to the selection, a click on empty space clears it", async () => {
    const { rect1, rect2, lone } = await setup(true);
    mouse.clickAt(450, 50);
    Keyboard.withModifierKeys({ shift: true }, () => {
      mouse.clickAt(50, 50);
    });
    expect(Object.keys(h.state.selectedElementIds).sort()).toEqual(
      [rect1.id, rect2.id, lone.id].sort(),
    );
    mouse.clickAt(300, 400);
    expect(h.state.selectedElementIds).toEqual({});
  });

  it("dragging pans and doesn't select", async () => {
    await setup(true);
    mouse.downAt(450, 50);
    mouse.moveTo(550, 150);
    mouse.up();
    expect(h.state.selectedElementIds).toEqual({});
  });

  it("nothing can be moved", async () => {
    const { lone } = await setup(true);
    mouse.clickAt(450, 50);
    mouse.downAt(450, 50);
    mouse.moveTo(600, 200);
    mouse.up();
    expect(h.elements.find((e) => e.id === lone.id)!.x).toBe(400);
  });

  it("without the prop, a click keeps clearing the selection", async () => {
    await setup(false);
    mouse.clickAt(450, 50);
    expect(h.state.selectedElementIds).toEqual({});
  });
});
