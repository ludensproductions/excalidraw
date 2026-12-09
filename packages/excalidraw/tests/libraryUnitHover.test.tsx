import { fireEvent, render } from "@testing-library/react";
import React from "react";

import { LibraryUnit } from "../components/LibraryUnit";

import { API } from "./helpers/api";

import type { SvgCache } from "../hooks/useLibraryItemSvg";

// RD-641: the pending item (add to library) and an item already in the
// library (add to board) show different hovers.
describe("LibraryUnit hovers", () => {
  const elements = [API.createElement({ type: "rectangle" })];
  const props = {
    selected: false,
    onClick: () => {},
    onToggle: () => {},
    onDrag: () => {},
    svgCache: new Map() as SvgCache,
  };

  it("pending item shows the + and is labelled 'add to library'", () => {
    const { container } = render(
      <LibraryUnit id={null} elements={elements} isPending {...props} />,
    );
    const unit = container.querySelector(".library-unit")!;
    fireEvent.mouseEnter(unit);
    expect(container.querySelector(".library-unit__adder")).not.toBeNull();
    expect(container.querySelector(".library-unit__inserter")).toBeNull();
    expect(
      container.querySelector(".library-unit__dragger")!.getAttribute("title"),
    ).toBe("Add to library");
  });

  it("library item shows the 'add to board' badge only on hover", () => {
    const { container } = render(
      <LibraryUnit id="item1" elements={elements} {...props} />,
    );
    const unit = container.querySelector(".library-unit")!;
    expect(container.querySelector(".library-unit__inserter")).toBeNull();
    fireEvent.mouseEnter(unit);
    expect(container.querySelector(".library-unit__inserter")).not.toBeNull();
    expect(container.querySelector(".library-unit__adder")).toBeNull();
    expect(
      container.querySelector(".library-unit__dragger")!.getAttribute("title"),
    ).toBe("Add to board");
    fireEvent.mouseLeave(unit);
    expect(container.querySelector(".library-unit__inserter")).toBeNull();
  });

  // RD-652
  it("library item shows its name in the hover", () => {
    const { container } = render(
      <LibraryUnit
        id="item1"
        elements={elements}
        name="rectangle_3"
        {...props}
      />,
    );
    expect(
      container.querySelector(".library-unit__dragger")!.getAttribute("title"),
    ).toBe("rectangle_3 · Add to board");
  });
});
