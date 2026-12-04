import React, { useEffect } from "react";

import "./Tooltip.scss";

export const getTooltipDiv = () => {
  const existingDiv = document.querySelector<HTMLDivElement>(
    ".excalidraw-tooltip",
  );
  if (existingDiv) {
    return existingDiv;
  }
  const div = document.createElement("div");
  document.body.appendChild(div);
  div.classList.add("excalidraw-tooltip");
  return div;
};

export const updateTooltipPosition = (
  tooltip: HTMLDivElement,
  item: {
    left: number;
    top: number;
    width: number;
    height: number;
  },
  position: "bottom" | "top" = "bottom",
) => {
  const tooltipRect = tooltip.getBoundingClientRect();

  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;

  const margin = 5;

  let left = item.left + item.width / 2 - tooltipRect.width / 2;
  if (left < 0) {
    left = margin;
  } else if (left + tooltipRect.width >= viewportWidth) {
    left = viewportWidth - tooltipRect.width - margin;
  }

  let top: number;

  if (position === "bottom") {
    top = item.top + item.height + margin;
    if (top + tooltipRect.height >= viewportHeight) {
      top = item.top - tooltipRect.height - margin;
    }
  } else {
    top = item.top - tooltipRect.height - margin;
    if (top < 0) {
      top = item.top + item.height + margin;
    }
  }

  Object.assign(tooltip.style, {
    top: `${top}px`,
    left: `${left}px`,
  });
};

const updateTooltip = (
  item: HTMLDivElement,
  tooltip: HTMLDivElement,
  label: string,
  long: boolean,
) => {
  tooltip.classList.add("excalidraw-tooltip--visible");
  tooltip.style.minWidth = long ? "50ch" : "10ch";
  tooltip.style.maxWidth = long ? "50ch" : "15ch";

  tooltip.textContent = label;

  const itemRect = item.getBoundingClientRect();
  updateTooltipPosition(tooltip, itemRect);
};

// RD-575: show every native `title` (mouse hover) with the same black bubble
// as <Tooltip> (undo/redo). The title is stashed while hovered so the browser
// doesn't draw its own tooltip too, and put back on leave.
let titleTooltipsInstalled = false;
export const installTitleTooltips = () => {
  if (titleTooltipsInstalled) {
    return;
  }
  titleTooltipsInstalled = true;

  let current: HTMLElement | null = null;
  let stashed = "";
  const show = (el: HTMLElement) => {
    const tooltip = getTooltipDiv();
    updateTooltip(el as HTMLDivElement, tooltip, stashed, false);
    tooltip.style.maxWidth = "30ch";
    updateTooltipPosition(tooltip, el.getBoundingClientRect());
  };

  // React may rewrite the title while hovered (e.g. "more tools" → "Lasso")
  const observer = new MutationObserver(() => {
    const title = current?.getAttribute("title");
    if (current && title) {
      stashed = title;
      current.removeAttribute("title");
      show(current);
    }
  });

  const hide = () => {
    observer.disconnect();
    if (current && !current.hasAttribute("title")) {
      current.setAttribute("title", stashed);
    }
    current = null;
    getTooltipDiv().classList.remove("excalidraw-tooltip--visible");
  };

  document.addEventListener("pointerover", (event) => {
    const target = event.target as Element | null;
    if (current && current.isConnected && current.contains(target)) {
      return;
    }
    if (current) {
      hide();
    }
    if (event.pointerType !== "mouse" || !target?.closest) {
      return;
    }
    const el = target.closest<HTMLElement>("[title]");
    const title = el?.getAttribute("title")?.trim();
    // <Tooltip> wrappers already show their own bubble
    if (!el || !title || el.closest(".excalidraw-tooltip-wrapper")) {
      return;
    }
    current = el;
    stashed = title;
    el.removeAttribute("title");
    observer.observe(el, { attributes: true, attributeFilter: ["title"] });
    show(el);
  });
  document.documentElement.addEventListener("pointerleave", hide);
};

type TooltipProps = {
  children: React.ReactNode;
  label: string;
  long?: boolean;
  style?: React.CSSProperties;
  disabled?: boolean;
};

export const Tooltip = ({
  children,
  label,
  long = false,
  style,
  disabled,
}: TooltipProps) => {
  useEffect(() => {
    return () =>
      getTooltipDiv().classList.remove("excalidraw-tooltip--visible");
  }, []);
  if (disabled) {
    return null;
  }
  return (
    <div
      className="excalidraw-tooltip-wrapper"
      onPointerEnter={(event) =>
        updateTooltip(
          event.currentTarget as HTMLDivElement,
          getTooltipDiv(),
          label,
          long,
        )
      }
      onPointerLeave={() =>
        getTooltipDiv().classList.remove("excalidraw-tooltip--visible")
      }
      style={style}
    >
      {children}
    </div>
  );
};
