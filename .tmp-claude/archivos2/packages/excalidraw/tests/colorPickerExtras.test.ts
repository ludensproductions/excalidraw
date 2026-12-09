import { THEME, applyDarkModeFilter } from "@excalidraw/common";

import {
  MAX_FAVORITE_COLORS,
  getFavoriteColors,
  resolveScreenColor,
  toggleFavoriteColor,
} from "../components/ColorPicker/colorPickerUtils";

describe("favorite colors (RD-579)", () => {
  beforeEach(() => localStorage.clear());

  it("adds newest first, removes on second toggle and keeps the limit", () => {
    expect(getFavoriteColors()).toEqual([]);
    toggleFavoriteColor("#111111");
    expect(toggleFavoriteColor("#222222")).toEqual(["#222222", "#111111"]);
    expect(toggleFavoriteColor("#111111")).toEqual(["#222222"]);

    for (let i = 0; i < MAX_FAVORITE_COLORS + 3; i++) {
      toggleFavoriteColor(`#00000${i.toString(16)}`);
    }
    expect(getFavoriteColors()).toHaveLength(MAX_FAVORITE_COLORS);
  });

  it("ignores broken stored data", () => {
    localStorage.setItem("excalidraw-favorite-colors", "{nope");
    expect(getFavoriteColors()).toEqual([]);
  });
});

describe("browser eye dropper colors (RD-578)", () => {
  it("keeps the picked color in the light theme", () => {
    expect(resolveScreenColor("#e03131", THEME.LIGHT, ["#e03131"])).toBe(
      "#e03131",
    );
  });

  it("maps a dark-theme canvas color back to the scene color", () => {
    const shown = applyDarkModeFilter("#1971c2").slice(0, 7);
    expect(resolveScreenColor(shown, THEME.DARK, ["#000000", "#1971c2"])).toBe(
      "#1971c2",
    );
  });

  it("a color that isn't on the canvas (a menu's) shows as picked", () => {
    // the element is drawn through the dark filter too, so it gets the color
    // that the filter turns into the picked one (RD-578, 2nd round)
    const color = resolveScreenColor("#6965db", THEME.DARK, ["#1971c2"]);
    const shown = applyDarkModeFilter(color).slice(0, 7);
    [1, 3, 5].forEach((i) =>
      expect(
        Math.abs(
          parseInt(shown.slice(i, i + 2), 16) -
            parseInt("#6965db".slice(i, i + 2), 16),
        ),
        // as close as the dark theme can show this purple
      ).toBeLessThanOrEqual(8),
    );
  });
});
