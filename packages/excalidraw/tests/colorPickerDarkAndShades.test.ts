import { applyDarkModeFilter, THEME } from "@excalidraw/common";

import {
  getCustomColorShades,
  resolveScreenColor,
  undoDarkModeFilter,
} from "../components/ColorPicker/colorPickerUtils";

describe("eye dropper in dark mode (RD-578)", () => {
  it("gives a color that the dark theme shows as the picked one", () => {
    // toolbar background, panel text, image pixels
    for (const picked of ["#232329", "#ced4da", "#6a9955", "#3d5a80"]) {
      const color = undoDarkModeFilter(picked);
      const shown = applyDarkModeFilter(color).slice(0, 7);
      const diff = [1, 3, 5].map((i) =>
        Math.abs(
          parseInt(shown.slice(i, i + 2), 16) -
            parseInt(picked.slice(i, i + 2), 16),
        ),
      );
      expect(Math.max(...diff)).toBeLessThanOrEqual(2);
    }
  });

  it("gets as close as the theme can show for very bright colors", () => {
    // the dark theme can't show this orange: the closest it can
    // (a search over every color finds #dd7f2d as the closest one)
    const shown = applyDarkModeFilter(undoDarkModeFilter("#e8a317"));
    [1, 3, 5].forEach((i) =>
      expect(
        Math.abs(
          parseInt(shown.slice(i, i + 2), 16) -
            parseInt("#dd7f2d".slice(i, i + 2), 16),
        ),
      ).toBeLessThanOrEqual(2),
    );
  });

  it("keeps scene colors and only changes colors in dark mode", () => {
    const scene = ["#1e1e1e", "#ffc9c9"];
    expect(
      resolveScreenColor(
        applyDarkModeFilter("#ffc9c9").slice(0, 7),
        THEME.DARK,
        scene,
      ),
    ).toBe("#ffc9c9");
    expect(resolveScreenColor("#232329", THEME.LIGHT, scene)).toBe("#232329");
    expect(resolveScreenColor("#232329", THEME.DARK, scene)).not.toBe(
      "#232329",
    );
  });
});

describe("shades of a custom color (RD-579)", () => {
  it("offers five shades, light to dark, for any hex color", () => {
    const result = getCustomColorShades("#0fb884");
    expect(result?.shades).toHaveLength(5);
    expect(new Set(result!.shades).size).toBe(5);
  });

  it("keeps the same row after picking one of the shades", () => {
    const first = getCustomColorShades("#0fb884")!;
    const picked = getCustomColorShades(first.shades[3])!;
    expect(picked.active).toBe(3);
    picked.shades.forEach((shade, i) => {
      const a = parseInt(shade.slice(1), 16);
      const b = parseInt(first.shades[i].slice(1), 16);
      for (const shift of [16, 8, 0]) {
        expect(
          Math.abs(((a >> shift) & 255) - ((b >> shift) & 255)),
        ).toBeLessThanOrEqual(2);
      }
    });
  });

  it("has no shades for transparent", () => {
    expect(getCustomColorShades("transparent")).toBeNull();
  });
});
