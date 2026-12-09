import { deburr } from "../deburr";
import { t } from "../i18n";

import type { TranslationKeys } from "../i18n";
import type { LibraryItem, LibraryItems } from "../types";

// RD-652: library items get a default name (rectangulo_1, elementos_grupo_2…)
// so they can be found with "Buscar en biblioteca", and they can also be found
// by the type of the elements they contain.

const ELEMENT_TYPE_KEYS: Record<string, TranslationKeys> = {
  rectangle: "element.rectangle",
  diamond: "element.diamond",
  ellipse: "element.ellipse",
  arrow: "element.arrow",
  line: "element.line",
  freedraw: "element.freedraw",
  text: "element.text",
  image: "element.image",
  frame: "element.frame",
  magicframe: "element.magicframe",
  embeddable: "element.embeddable",
  iframe: "element.iframe",
};

const normalize = (value: string) => deburr(value.trim().toLowerCase());

const toSlug = (value: string) => normalize(value).replace(/\s+/g, "_");

/** elements a person sees as separate shapes (a label inside a shape is
 * part of that shape, not a second element) */
const getVisibleElements = (elements: LibraryItem["elements"]) =>
  elements.filter(
    (element) => !(element.type === "text" && element.containerId),
  );

const getElementTypeLabel = (type: string) => {
  const key = ELEMENT_TYPE_KEYS[type];
  return key ? t(key) : type;
};

export const getLibraryItemNameBase = (elements: LibraryItem["elements"]) => {
  const visible = getVisibleElements(elements);
  if (visible.length === 1) {
    return toSlug(getElementTypeLabel(visible[0].type));
  }
  return toSlug(t("library.groupDefaultName"));
};

/** `<base>_<n>`, where n is one more than the highest n already used */
export const getDefaultLibraryItemName = (
  elements: LibraryItem["elements"],
  libraryItems: LibraryItems,
) => {
  const base = getLibraryItemNameBase(elements);
  const pattern = new RegExp(`^${base}_(\\d+)$`);
  const highest = libraryItems.reduce((max, item) => {
    const match = item.name && toSlug(item.name).match(pattern);
    return match ? Math.max(max, Number(match[1])) : max;
  }, 0);
  return `${base}_${highest + 1}`;
};

/** the name shown and used for searching; unnamed items (added before
 * RD-652) fall back to the type of their elements */
export const getLibraryItemDisplayName = (item: LibraryItem) =>
  item.name?.trim() || getLibraryItemNameBase(item.elements);

/** matches the item's name, or the type of any of its elements (in a group,
 * one matching element is enough) */
export const libraryItemMatchesSearch = (item: LibraryItem, query: string) => {
  const searchQuery = normalize(query);
  if (!searchQuery) {
    return false;
  }
  const haystack = [
    getLibraryItemDisplayName(item),
    ...getVisibleElements(item.elements).flatMap((element) => [
      getElementTypeLabel(element.type),
      element.type,
    ]),
  ];
  return haystack.some((value) =>
    normalize(value)
      .replace(/_/g, " ")
      .includes(searchQuery.replace(/_/g, " ")),
  );
};
