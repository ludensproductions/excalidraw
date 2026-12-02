import { isAlreadyInPersonalLibrary } from "../components/LibraryMenu";

import { API } from "./helpers/api";

import type { LibraryItem } from "../types";

describe("isAlreadyInPersonalLibrary (RD-585)", () => {
  const button = [
    API.createElement({ type: "rectangle", x: 0, y: 0, width: 120 }),
    API.createElement({ type: "text", x: 10, y: 5, text: "Button" }),
  ];
  const item = (status: LibraryItem["status"]): LibraryItem => ({
    id: "item",
    status,
    created: 0,
    elements: button,
  });
  // what inserting the item on the canvas produces: new ids/seeds, moved
  const inserted = button.map((element) => ({
    ...element,
    id: `${element.id}-copy`,
    seed: element.seed + 1,
    versionNonce: element.versionNonce + 1,
    x: element.x + 300,
    y: element.y + 200,
  }));

  it("matches an inserted copy of a personal item", () => {
    expect(isAlreadyInPersonalLibrary(inserted, [item("unpublished")])).toBe(
      true,
    );
  });

  it("still offers adding copies of published items or modified copies", () => {
    expect(isAlreadyInPersonalLibrary(inserted, [item("published")])).toBe(
      false,
    );
    const modified = [inserted[0], { ...inserted[1], text: "Other" }];
    expect(isAlreadyInPersonalLibrary(modified, [item("unpublished")])).toBe(
      false,
    );
  });
});
