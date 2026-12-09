import { LIBRARY_DISABLED_TYPES, randomId } from "@excalidraw/common";
import { deepCopyElement } from "@excalidraw/element";

import { CaptureUpdateAction } from "@excalidraw/element";

import { isAlreadyInPersonalLibrary } from "../data/libraryDuplicates";
import { getDefaultLibraryItemName } from "../data/libraryItemNames";
import { t } from "../i18n";

import { register } from "./register";

export const actionAddToLibrary = register({
  name: "addToLibrary",
  trackEvent: { category: "element" },
  perform: (elements, appState, _, app) => {
    const selectedElements = app.scene.getSelectedElements({
      selectedElementIds: appState.selectedElementIds,
      includeBoundTextElement: true,
      includeElementsInFrames: true,
    });

    for (const type of LIBRARY_DISABLED_TYPES) {
      if (selectedElements.some((element) => element.type === type)) {
        return {
          captureUpdate: CaptureUpdateAction.EVENTUALLY,
          appState: {
            ...appState,
            errorMessage: t(`errors.libraryElementTypeError.${type}`),
          },
        };
      }
    }

    return app.library
      .getLatestLibrary()
      .then(async (items) => {
        // already there (e.g. inserted from it and selected again): adding
        // it again only made copies (RD-585)
        if (isAlreadyInPersonalLibrary(selectedElements, items)) {
          return "alreadyInLibrary" as const;
        }
        const elements = selectedElements.map(deepCopyElement);
        await app.library.setLibrary([
          {
            id: randomId(),
            status: "unpublished",
            elements,
            created: Date.now(),
            // RD-652
            name: getDefaultLibraryItemName(elements, items),
          },
          ...items,
        ]);
        return "added" as const;
      })
      .then((result) => {
        return {
          captureUpdate: CaptureUpdateAction.EVENTUALLY,
          appState: {
            ...appState,
            toast: {
              message: t(
                result === "added"
                  ? "toast.addedToLibrary"
                  : "toast.alreadyInLibrary",
              ),
            },
          },
        };
      })
      .catch((error) => {
        return {
          captureUpdate: CaptureUpdateAction.EVENTUALLY,
          appState: {
            ...appState,
            errorMessage: error.message,
          },
        };
      });
  },
  label: "labels.addToLibrary",
});
