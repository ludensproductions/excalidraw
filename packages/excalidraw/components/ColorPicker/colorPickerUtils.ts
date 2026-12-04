import {
  MAX_CUSTOM_COLORS_USED_IN_CANVAS,
  THEME,
  applyDarkModeFilter,
} from "@excalidraw/common";

import type { ExcalidrawElement } from "@excalidraw/element/types";

import type { ColorPickerColor, ColorPaletteCustom } from "@excalidraw/common";

import { atom } from "../../editor-jotai";

export const getColorNameAndShadeFromColor = ({
  palette,
  color,
}: {
  palette: ColorPaletteCustom;
  color: string | null;
}): {
  colorName: ColorPickerColor;
  shade: number | null;
} | null => {
  if (!color) {
    return null;
  }
  for (const [colorName, colorVal] of Object.entries(palette)) {
    if (Array.isArray(colorVal)) {
      const shade = colorVal.indexOf(color);
      if (shade > -1) {
        return { colorName: colorName as ColorPickerColor, shade };
      }
    } else if (colorVal === color) {
      return { colorName: colorName as ColorPickerColor, shade: null };
    }
  }
  return null;
};

export const colorPickerHotkeyBindings = [
  ["q", "w", "e", "r", "t"],
  ["a", "s", "d", "f", "g"],
  ["z", "x", "c", "v", "b"],
].flat();

export const isCustomColor = ({
  color,
  palette,
}: {
  color: string;
  palette: ColorPaletteCustom;
}) => {
  const paletteValues = Object.values(palette).flat();
  return !paletteValues.includes(color);
};

export const getMostUsedCustomColors = (
  elements: readonly ExcalidrawElement[],
  type: "elementBackground" | "elementStroke",
  palette: ColorPaletteCustom,
) => {
  const elementColorTypeMap = {
    elementBackground: "backgroundColor",
    elementStroke: "strokeColor",
  };

  const colors = elements.filter((element) => {
    if (element.isDeleted) {
      return false;
    }

    const color =
      element[elementColorTypeMap[type] as "backgroundColor" | "strokeColor"];

    return isCustomColor({ color, palette });
  });

  const colorCountMap = new Map<string, number>();
  colors.forEach((element) => {
    const color =
      element[elementColorTypeMap[type] as "backgroundColor" | "strokeColor"];
    if (colorCountMap.has(color)) {
      colorCountMap.set(color, colorCountMap.get(color)! + 1);
    } else {
      colorCountMap.set(color, 1);
    }
  });

  return [...colorCountMap.entries()]
    .sort((a, b) => b[1] - a[1])
    .map((c) => c[0])
    .slice(0, MAX_CUSTOM_COLORS_USED_IN_CANVAS);
};

export type ActiveColorPickerSectionAtomType =
  | "custom"
  | "baseColors"
  | "shades"
  | "hex"
  | null;
export const activeColorPickerSectionAtom =
  atom<ActiveColorPickerSectionAtomType>(null);

export type ColorPickerType =
  | "canvasBackground"
  | "elementBackground"
  | "elementStroke";

// ---------------------------------------------------------------------------
// favorite colors (RD-579): kept per browser, newest first
// ---------------------------------------------------------------------------

const FAVORITE_COLORS_KEY = "excalidraw-favorite-colors";
export const MAX_FAVORITE_COLORS = 10;

export const getFavoriteColors = (): string[] => {
  try {
    const stored = JSON.parse(
      localStorage.getItem(FAVORITE_COLORS_KEY) || "[]",
    );
    return Array.isArray(stored)
      ? stored
          .filter((color): color is string => typeof color === "string")
          .slice(0, MAX_FAVORITE_COLORS)
      : [];
  } catch {
    return [];
  }
};

/** adds the color (dropping the oldest past the limit) or removes it */
export const toggleFavoriteColor = (color: string): string[] => {
  const current = getFavoriteColors();
  const next = current.includes(color)
    ? current.filter((favorite) => favorite !== color)
    : [color, ...current].slice(0, MAX_FAVORITE_COLORS);
  try {
    localStorage.setItem(FAVORITE_COLORS_KEY, JSON.stringify(next));
  } catch {
    // storage full or blocked: the list just isn't kept
  }
  return next;
};

// ---------------------------------------------------------------------------
// browser eye dropper (RD-578): picks from anywhere on screen, menus included
// (Chromium desktop only)
// ---------------------------------------------------------------------------

export const isNativeEyeDropperSupported = () =>
  typeof window !== "undefined" && "EyeDropper" in window;

const toHex6 = (color: string) => color.toLowerCase().slice(0, 7);

/** the dark theme shows the canvas through a filter, so a color picked from
 *  the screen is the filtered one: map it back to the scene color it shows */
export const resolveScreenColor = (
  picked: string,
  theme: string,
  sceneColors: readonly string[],
) => {
  if (theme !== THEME.DARK) {
    return picked;
  }
  const target = toHex6(picked);
  return (
    sceneColors.find(
      (color) =>
        color !== "transparent" &&
        toHex6(applyDarkModeFilter(color)) === target,
    ) ?? picked
  );
};
