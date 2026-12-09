import clsx from "clsx";
import { memo, useRef, useState } from "react";

import { useLibraryItemSvg } from "../hooks/useLibraryItemSvg";
import { t } from "../i18n";

import { useEditorInterface } from "./App";
import { CheckboxItem } from "./CheckboxItem";
import { ArrowRightIcon, PlusIcon } from "./icons";

import "./LibraryUnit.scss";

import type { LibraryItem } from "../types";
import type { SvgCache } from "../hooks/useLibraryItemSvg";

export const LibraryUnit = memo(
  ({
    id,
    elements,
    name,
    isPending,
    onClick,
    selected,
    onToggle,
    onDrag,
    svgCache,
  }: {
    id: LibraryItem["id"] | /** for pending item */ null;
    elements?: LibraryItem["elements"];
    /** RD-652: shown in the hover tooltip */
    name?: string;
    isPending?: boolean;
    onClick: (id: LibraryItem["id"] | null) => void;
    selected: boolean;
    onToggle: (id: string, event: React.MouseEvent) => void;
    onDrag: (id: string, event: React.DragEvent) => void;
    svgCache: SvgCache;
  }) => {
    const ref = useRef<HTMLDivElement | null>(null);
    const svg = useLibraryItemSvg(id, elements, svgCache, ref);

    const [isHovered, setIsHovered] = useState(false);
    const isMobile = useEditorInterface().formFactor === "phone";
    // RD-641: two different hovers. The pending item (selection on canvas)
    // shows the "+" to add it to the library; an item already in the library
    // shows an "insert" badge to add it to the board.
    const adder = isPending && (isHovered || isMobile) && (
      <div className="library-unit__adder">{PlusIcon}</div>
    );
    const inserter = !isPending && id && elements && isHovered && !isMobile && (
      <div className="library-unit__inserter">{ArrowRightIcon}</div>
    );
    const hoverLabel = isPending
      ? t("labels.addToLibrary")
      : elements
      ? name
        ? `${name} · ${t("labels.addToBoard")}`
        : t("labels.addToBoard")
      : undefined;

    return (
      <div
        className={clsx("library-unit", {
          "library-unit__active": elements || isPending,
          "library-unit--hover": (elements || isPending) && isHovered,
          "library-unit--selected": selected,
          "library-unit--skeleton": !svg,
        })}
        onMouseEnter={() => setIsHovered(true)}
        onMouseLeave={() => setIsHovered(false)}
      >
        <div
          className={clsx("library-unit__dragger", {
            "library-unit__pulse": !!isPending,
          })}
          ref={ref}
          title={hoverLabel}
          aria-label={hoverLabel}
          draggable={!!elements}
          onClick={
            !!elements || !!isPending
              ? (event) => {
                  if (id && event.shiftKey) {
                    onToggle(id, event);
                  } else {
                    onClick(id);
                  }
                }
              : undefined
          }
          onDragStart={(event) => {
            if (!id) {
              event.preventDefault();
              return;
            }
            setIsHovered(false);
            onDrag(id, event);
          }}
        />
        {adder}
        {inserter}
        {id && elements && (isHovered || isMobile || selected) && (
          <CheckboxItem
            checked={selected}
            onChange={(checked, event) => onToggle(id, event)}
            className="library-unit__checkbox"
          />
        )}
      </div>
    );
  },
);

export const EmptyLibraryUnit = () => (
  <div className="library-unit library-unit--skeleton" />
);
