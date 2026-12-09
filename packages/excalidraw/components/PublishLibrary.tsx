import { exportToSvg } from "@excalidraw/utils/export";
import { useEffect, useRef, useState } from "react";

import { getDefaultLibraryItemName } from "../data/libraryItemNames";
import { t } from "../i18n";

import ConfirmDialog from "./ConfirmDialog";
import { Dialog } from "./Dialog";
import DialogActionButton from "./DialogActionButton";
import { ToolButton } from "./ToolButton";
import { CloseIcon } from "./icons";

import "./PublishLibrary.scss";

import type { ReactNode } from "react";
import type { LibraryItems, LibraryItem, UIAppState } from "../types";

const SingleLibraryItem = ({
  libItem,
  appState,
  index,
  onChange,
  onRemove,
}: {
  libItem: LibraryItem;
  appState: UIAppState;
  index: number;
  onChange: (val: string, index: number) => void;
  onRemove: (id: string) => void;
}) => {
  const svgRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const node = svgRef.current;
    if (!node) {
      return;
    }
    (async () => {
      const svg = await exportToSvg({
        elements: libItem.elements,
        appState: {
          ...appState,
          viewBackgroundColor: "#fff",
          exportBackground: true,
        },
        files: null,
        skipInliningFonts: true,
      });
      node.innerHTML = svg.outerHTML;
    })();
  }, [libItem.elements, appState]);

  return (
    <div className="single-library-item">
      <div ref={svgRef} className="single-library-item__svg" />
      <ToolButton
        aria-label={t("buttons.remove")}
        type="button"
        icon={CloseIcon}
        className="single-library-item--remove"
        onClick={onRemove.bind(null, libItem.id)}
        title={t("buttons.remove")}
      />
      <div
        style={{
          display: "flex",
          margin: "0.8rem 0",
          width: "100%",
          fontSize: "14px",
          fontWeight: 500,
          flexDirection: "column",
        }}
      >
        <label
          style={{
            display: "flex",
            justifyContent: "space-between",
            flexDirection: "column",
          }}
        >
          <div style={{ padding: "0.5em 0" }}>
            <span style={{ fontWeight: 500, color: "#868e96" }}>
              {t("publishDialog.itemName")}
            </span>
            <span aria-hidden="true" className="required">
              *
            </span>
          </div>
          <input
            type="text"
            ref={inputRef}
            // RD-653: room for default names like "elementos_grupo_12"
            style={{
              width: "8.2rem",
              padding: "0.2rem",
              fontSize: "0.8rem",
              boxSizing: "border-box",
            }}
            defaultValue={libItem.name}
            placeholder={t("publishDialog.itemName")}
            onChange={(event) => {
              onChange(event.target.value, index);
            }}
          />
        </label>
        <span className="error">{libItem.error}</span>
      </div>
    </div>
  );
};

/** RD-653: start every unnamed item with its default name (rectangulo_1…) */
const withDefaultNames = (
  items: LibraryItems,
  allLibraryItems: LibraryItems,
): LibraryItems => {
  let known = allLibraryItems;
  return items.map((item) => {
    if (item.name?.trim()) {
      return { ...item };
    }
    const named = {
      ...item,
      name: getDefaultLibraryItemName(item.elements, known),
    };
    known = [...known, named];
    return named;
  });
};

/**
 * RD-653: rename the selected library items. Publishing to the original
 * Excalidraw's public libraries was removed: this app has its own library.
 */
const PublishLibrary = ({
  onClose,
  libraryItems,
  allLibraryItems = libraryItems,
  appState,
  updateItemsInStorage,
  onRemove,
}: {
  onClose: () => void;
  libraryItems: LibraryItems;
  /** the whole library, to number the default names */
  allLibraryItems?: LibraryItems;
  appState: UIAppState;
  updateItemsInStorage: (items: LibraryItems) => void;
  onRemove: (id: string) => void;
}) => {
  const [clonedLibItems, setClonedLibItems] = useState<LibraryItems>(() =>
    withDefaultNames(libraryItems, allLibraryItems),
  );
  const [showRenameConfirm, setShowRenameConfirm] = useState(false);

  useEffect(() => {
    setClonedLibItems(withDefaultNames(libraryItems, allLibraryItems));
  }, [libraryItems, allLibraryItems]);

  const renderLibraryItems = () => {
    const items: ReactNode[] = [];
    clonedLibItems.forEach((libItem, index) => {
      items.push(
        <div className="single-library-item-wrapper" key={index}>
          <SingleLibraryItem
            libItem={libItem}
            appState={appState}
            index={index}
            onChange={(val, index) => {
              // don't mutate the library's own items: "Cerrar" discards
              setClonedLibItems((items) =>
                items.map((item, i) =>
                  i === index ? { ...item, name: val, error: undefined } : item,
                ),
              );
            }}
            onRemove={onRemove}
          />
        </div>,
      );
    });
    return <div className="selected-library-items">{items}</div>;
  };

  // names are saved only after confirming
  const onSaveNames = () => {
    const errored = clonedLibItems.map((item) => ({
      ...item,
      error: item.name?.trim() ? undefined : t("publishDialog.errors.required"),
    }));
    if (errored.some((item) => item.error)) {
      setClonedLibItems(errored);
      return;
    }
    setShowRenameConfirm(true);
  };

  const onConfirmSaveNames = () => {
    setShowRenameConfirm(false);
    updateItemsInStorage(
      clonedLibItems.map(({ error, ...item }) => ({
        ...item,
        name: item.name?.trim(),
      })),
    );
    onClose();
  };

  return (
    <Dialog
      onCloseRequest={onClose}
      title={t("publishDialog.title")}
      className="publish-library"
    >
      {libraryItems.length ? (
        <>
          {renderLibraryItems()}
          <div className="publish-library__buttons">
            <DialogActionButton
              label={t("buttons.close")}
              onClick={onClose}
              data-testid="cancel-clear-canvas-button"
            />
            <DialogActionButton
              label={t("buttons.saveLibNames")}
              actionType="primary"
              onClick={onSaveNames}
              data-testid="save-library-names-button"
            />
          </div>
        </>
      ) : (
        <p style={{ padding: "1em", textAlign: "center", fontWeight: 500 }}>
          {t("publishDialog.atleastOneLibItem")}
        </p>
      )}
      {showRenameConfirm && (
        <ConfirmDialog
          title={t("publishDialog.confirmRenameTitle")}
          confirmActionType="primary"
          onConfirm={onConfirmSaveNames}
          onCancel={() => setShowRenameConfirm(false)}
        >
          <p>{t("publishDialog.confirmRename")}</p>
        </ConfirmDialog>
      )}
    </Dialog>
  );
};

export default PublishLibrary;
