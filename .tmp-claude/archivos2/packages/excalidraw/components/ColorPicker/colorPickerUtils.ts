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

// hue-rotate(180deg) as the browser applies it (see applyDarkModeFilter)
const HUE_ROTATE_180 = [
  [0.213 - 0.787, 0.715 + 0.715, 0.072 + 0.072],
  [0.213 + 0.213, 0.715 - 0.285, 0.072 + 0.072],
  [0.213 + 0.213, 0.715 + 0.715, 0.072 - 0.928],
];

const invert3x3 = (m: number[][]) => {
  const [[a, b, c], [d, e, f], [g, h, i]] = m;
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  return [
    [(e * i - f * h) / det, (c * h - b * i) / det, (b * f - c * e) / det],
    [(f * g - d * i) / det, (a * i - c * g) / det, (c * d - a * f) / det],
    [(d * h - e * g) / det, (b * g - a * h) / det, (a * e - b * d) / det],
  ];
};

const HUE_ROTATE_180_INVERSE = invert3x3(HUE_ROTATE_180);

const hexToRgb = (hex: string) => {
  const value = parseInt(toHex6(hex).slice(1), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
};

const rgbToHex6 = (rgb: number[]) =>
  `#${rgb.map((c) => c.toString(16).padStart(2, "0")).join("")}`;

const colorDistance = (a: number[], b: number[]) =>
  (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;

/**
 * The color that the dark theme shows as `shown`: the inverse of
 * applyDarkModeFilter (invert 93% + hue-rotate 180deg). Colors the filter
 * can't produce (e.g. pure black) get the closest one it can.
 */
export const undoDarkModeFilter = (shown: string) => {
  const target = hexToRgb(shown);
  const unrotated = HUE_ROTATE_180_INVERSE.map(
    (row) =>
      (row[0] * target[0] + row[1] * target[1] + row[2] * target[2]) / 255,
  );
  // invert(93%): y = 0.93 - 0.86x
  let best = unrotated.map((y) =>
    Math.round(Math.min(1, Math.max(0, (0.93 - y) / 0.86)) * 255),
  );
  let bestDistance = colorDistance(
    hexToRgb(applyDarkModeFilter(rgbToHex6(best))),
    target,
  );
  // rounding and clamping inside the filter: settle the last few units
  for (let step = 8; step >= 1; step = Math.floor(step / 2)) {
    let improved = true;
    while (improved && bestDistance > 0) {
      improved = false;
      for (let channel = 0; channel < 3; channel++) {
        for (const delta of [-step, step]) {
          const candidate = [...best];
          candidate[channel] = Math.min(
            255,
            Math.max(0, candidate[channel] + delta),
          );
          const distance = colorDistance(
            hexToRgb(applyDarkModeFilter(rgbToHex6(candidate))),
            target,
          );
          if (distance < bestDistance) {
            best = candidate;
            bestDistance = distance;
            improved = true;
          }
        }
      }
    }
  }
  return rgbToHex6(best);
};

/** the dark theme shows the canvas through a filter, so the element must get
 *  the color that the filter turns into the one picked from the screen: a
 *  scene color when it is one, otherwise the filter undone (toolbar, panels,
 *  images...) so the element looks like what was picked (RD-578) */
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
    ) ?? undoDarkModeFilter(picked)
  );
};

// shades for a color that isn't in the palette (RD-579): same hue and
// saturation at fixed lightness steps, light to dark like the palette's. The
// steps don't depend on the color's own lightness, so picking one of them
// keeps the same row on screen.
export const CUSTOM_SHADE_LIGHTNESS = [85, 70, 55, 40, 25] as const;

const hexToHsl = (hex: string): [number, number, number] | null => {
  const match = /^#?([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(hex.trim());
  if (!match) {
    return null;
  }
  const value = parseInt(match[1], 16);
  const r = ((value >> 16) & 255) / 255;
  const g = ((value >> 8) & 255) / 255;
  const b = (value & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) {
    return [0, 0, l * 100];
  }
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h =
    max === r
      ? ((g - b) / d + (g < b ? 6 : 0)) * 60
      : max === g
      ? ((b - r) / d + 2) * 60
      : ((r - g) / d + 4) * 60;
  return [h, s * 100, l * 100];
};

const hslToHex = (h: number, s: number, l: number) => {
  const sat = s / 100;
  const light = l / 100;
  const a = sat * Math.min(light, 1 - light);
  const channel = (n: number) => {
    const k = (n + h / 30) % 12;
    const c = light - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(c * 255)
      .toString(16)
      .padStart(2, "0");
  };
  return `#${channel(0)}${channel(8)}${channel(4)}`;
};

export const getCustomColorShades = (
  color: string | null,
): { shades: string[]; active: number | null } | null => {
  const hsl = color ? hexToHsl(color) : null;
  if (!hsl) {
    return null;
  }
  const [h, s, l] = hsl;
  const shades = CUSTOM_SHADE_LIGHTNESS.map((lightness) =>
    hslToHex(h, s, lightness),
  );
  const normalized = color!.trim().toLowerCase().slice(0, 7);
  let active: number | null = shades.indexOf(normalized);
  if (active === -1) {
    // hex rounding can move the lightness a little
    const closest = CUSTOM_SHADE_LIGHTNESS.findIndex(
      (lightness) => Math.abs(lightness - l) < 1,
    );
    active = closest === -1 ? null : closest;
  }
  return { shades, active };
};
