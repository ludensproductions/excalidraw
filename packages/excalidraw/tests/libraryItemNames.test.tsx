import React from "react";

import {
  getDefaultLibraryItemName,
  getLibraryItemDisplayName,
  libraryItemMatchesSearch,
} from "../data/libraryItemNames";
import { Excalidraw } from "../index";

import { API } from "./helpers/api";
import { act, fireEvent, render, screen, waitFor } from "./test-utils";

import type { LibraryItem, LibraryItems } from "../types";

const item = (
  elements: LibraryItem["elements"],
  name?: string,
): LibraryItem => ({
  id: `item-${Math.random()}`,
  status: "unpublished",
  created: Date.now(),
  elements,
  name,
});

const rectangle = () => API.createElement({ type: "rectangle" });
const arrow = () => API.createElement({ type: "arrow" });

// RD-652: default names and search by element type
describe("library item names", () => {
  it("names a single element by its type and numbers it", () => {
    const library: LibraryItems = [
      item([rectangle()], "rectangle_1"),
      item([rectangle()], "rectangle_4"),
      item([arrow()], "arrow_1"),
    ];
    expect(getDefaultLibraryItemName([rectangle()], library)).toBe(
      "rectangle_5",
    );
    expect(getDefaultLibraryItemName([arrow()], [])).toBe("arrow_1");
  });

  it("names several elements as a group", () => {
    expect(getDefaultLibraryItemName([rectangle(), arrow()], [])).toBe(
      "elements_group_1",
    );
  });

  it("a shape with its label is still one element", () => {
    const container = rectangle();
    const label = API.createElement({
      type: "text",
      containerId: container.id,
    });
    expect(getDefaultLibraryItemName([container, label], [])).toBe(
      "rectangle_1",
    );
  });

  it("uses the same name as the tool (es-ES and en)", async () => {
    for (const locale of ["en", "es-ES"]) {
      const { element, toolBar } = await import(`../locales/${locale}.json`);
      for (const type of [
        "rectangle",
        "diamond",
        "ellipse",
        "arrow",
        "line",
        "freedraw",
        "text",
        "embeddable",
      ]) {
        expect(`${locale} ${element[type]}`).toBe(`${locale} ${toolBar[type]}`);
      }
    }
  });

  it("unnamed items show their type", () => {
    expect(getLibraryItemDisplayName(item([arrow()]))).toBe("arrow");
  });

  it("finds items by name or by the type of any of their elements", () => {
    const group = item([rectangle(), arrow()], "my diagram");
    expect(libraryItemMatchesSearch(group, "diagram")).toBe(true);
    expect(libraryItemMatchesSearch(group, "Arrow")).toBe(true);
    expect(libraryItemMatchesSearch(group, "rect")).toBe(true);
    expect(libraryItemMatchesSearch(group, "ellipse")).toBe(false);
    expect(
      libraryItemMatchesSearch(
        item([rectangle()], "rectangle_2"),
        "rectangle 2",
      ),
    ).toBe(true);
  });
});

// RD-653: rename dialog
describe("rename or publish library items dialog", () => {
  const openDialog = async (
    libraryItems: LibraryItems,
    onLibraryItemsRenamed?: () => void,
  ) => {
    const { container } = await render(
      <Excalidraw
        initialData={{
          libraryItems,
          appState: { openSidebar: { name: "default", tab: "library" } },
        }}
        onLibraryItemsRenamed={onLibraryItemsRenamed}
      />,
    );
    await waitFor(() =>
      expect(
        container.querySelector(".library-unit__active .library-unit__dragger"),
      ).not.toBeNull(),
    );
    fireEvent.click(
      container.querySelector(".library-unit__active .library-unit__dragger")!,
      { shiftKey: true },
    );
    fireEvent.click(
      container.querySelector(".library-menu-dropdown-container button")!,
    );
    await act(async () => {
      fireEvent.click(screen.getByText("Rename"));
    });
    return container;
  };

  it("starts each item with its default name and has no publish form", async () => {
    await openDialog([item([rectangle()])]);
    expect(screen.getByText("Rename library items")).toBeInTheDocument();
    expect(screen.getByDisplayValue("rectangle_1")).toBeInTheDocument();
    // publishing to the original Excalidraw's libraries was removed
    expect(screen.queryByText("Library name")).toBeNull();
    expect(screen.queryByText("Submit")).toBeNull();
  });

  it("saves the names right away and tells the host", async () => {
    const onLibraryItemsRenamed = vi.fn();
    await openDialog([item([rectangle()], "old")], onLibraryItemsRenamed);
    fireEvent.change(screen.getByDisplayValue("old"), {
      target: { value: "new" },
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId("save-library-names-button"));
    });
    // no confirmation modal anymore (RD-653)
    expect(screen.queryByText("Confirm")).toBeNull();
    await waitFor(async () =>
      expect((await window.h.app.library.getLatestLibrary())[0].name).toBe(
        "new",
      ),
    );
    expect(onLibraryItemsRenamed).toHaveBeenCalledTimes(1);
  });

  it("closing discards the changes", async () => {
    await openDialog([item([rectangle()], "old")]);
    fireEvent.change(screen.getByDisplayValue("old"), {
      target: { value: "new" },
    });
    await act(async () => {
      fireEvent.click(screen.getByText("Close"));
    });
    expect(screen.queryByDisplayValue("new")).toBeNull();
    expect((await window.h.app.library.getLatestLibrary())[0].name).toBe("old");
  });
});
