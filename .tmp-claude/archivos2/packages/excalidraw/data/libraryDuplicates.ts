import type { LibraryItem, LibraryItems } from "../types";

// keys that change when library elements are inserted (duplicated) on canvas
const VOLATILE_ELEMENT_KEYS = new Set([
  "id",
  "seed",
  "version",
  "versionNonce",
  "updated",
  "index",
  "x",
  "y",
  "groupIds",
  "boundElements",
  "containerId",
  "frameId",
  "startBinding",
  "endBinding",
]);

const getElementsSignature = (elements: LibraryItem["elements"]) => {
  const minX = Math.min(...elements.map((element) => element.x));
  const minY = Math.min(...elements.map((element) => element.y));
  return JSON.stringify(
    elements.map((element) => [
      Math.round(element.x - minX),
      Math.round(element.y - minY),
      Object.entries(element)
        // the library drops empty fields (e.g. `customData: null`)
        .filter(
          ([key, value]) =>
            !VOLATILE_ELEMENT_KEYS.has(key) &&
            value !== null &&
            value !== undefined,
        )
        .sort(([a], [b]) => a.localeCompare(b)),
    ]),
  );
};

/**
 * Selection that is an unmodified copy of a personal library item (e.g. it
 * was just inserted from it) is already in the library: offering to add it
 * again made repeated clicks on the first slot alternate between adding and
 * inserting, multiplying both (RD-585). "Add to library" from the context
 * menu checks it too, so selecting it again on the board and adding it
 * doesn't copy it once more.
 */
export const isAlreadyInPersonalLibrary = (
  pendingElements: LibraryItem["elements"],
  libraryItems: LibraryItems,
) => {
  if (!pendingElements.length) {
    return false;
  }
  const signature = getElementsSignature(pendingElements);
  return libraryItems.some(
    (item) =>
      item.status !== "published" &&
      item.elements.length === pendingElements.length &&
      getElementsSignature(item.elements) === signature,
  );
};
