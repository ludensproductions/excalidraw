import clsx from "clsx";
import { useCallback, useEffect, useRef, useState } from "react";

import { KEYS, normalizeInputColor } from "@excalidraw/common";

import { getShortcutKey } from "../..//shortcut";
import { useAtom } from "../../editor-jotai";
import { t } from "../../i18n";
import { useEditorInterface } from "../App";
import { activeEyeDropperAtom } from "../EyeDropper";
import { eyeDropperIcon } from "../icons";

import {
  activeColorPickerSectionAtom,
  isNativeEyeDropperSupported,
  resolveScreenColor,
} from "./colorPickerUtils";

import type { ColorPickerType } from "./colorPickerUtils";

/** `<input type="color">` only takes #rrggbb */
const toNativeColorValue = (color: string) => {
  const value = color.toLowerCase();
  if (/^#[0-9a-f]{6}/.test(value)) {
    return value.slice(0, 7);
  }
  const short = value.match(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/);
  return short
    ? `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`
    : "#000000";
};

export const ColorInput = ({
  color,
  onChange,
  label,
  colorPickerType,
  placeholder,
  theme = "light",
  sceneColors = [],
}: {
  color: string;
  onChange: (color: string) => void;
  label: string;
  colorPickerType: ColorPickerType;
  placeholder?: string;
  /** to read back colors the browser eye dropper takes from the canvas */
  theme?: string;
  sceneColors?: readonly string[];
}) => {
  const editorInterface = useEditorInterface();
  const [innerValue, setInnerValue] = useState(color);
  const [activeSection, setActiveColorPickerSection] = useAtom(
    activeColorPickerSectionAtom,
  );

  useEffect(() => {
    setInnerValue(color);
  }, [color]);

  const changeColor = useCallback(
    (inputValue: string) => {
      const value = inputValue.toLowerCase();
      const color = normalizeInputColor(value);

      if (color) {
        onChange(color);
      }
      setInnerValue(value);
    },
    [onChange],
  );

  const inputRef = useRef<HTMLInputElement>(null);
  const eyeDropperTriggerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (inputRef.current) {
      inputRef.current.focus();
    }
  }, [activeSection]);

  const [eyeDropperState, setEyeDropperState] = useAtom(activeEyeDropperAtom);

  useEffect(() => {
    return () => {
      setEyeDropperState(null);
    };
  }, [setEyeDropperState]);

  return (
    <div className="color-picker__input-label">
      <div className="color-picker__input-hash">#</div>
      <input
        ref={activeSection === "hex" ? inputRef : undefined}
        style={{ border: 0, padding: 0 }}
        spellCheck={false}
        className="color-picker-input"
        aria-label={label}
        onChange={(event) => {
          changeColor(event.target.value);
        }}
        value={(innerValue || "").replace(/^#/, "")}
        onBlur={() => {
          setInnerValue(color);
        }}
        tabIndex={-1}
        onFocus={() => setActiveColorPickerSection("hex")}
        onKeyDown={(event) => {
          if (event.key === KEYS.TAB) {
            return;
          } else if (event.key === KEYS.ESCAPE) {
            eyeDropperTriggerRef.current?.focus();
          }
          event.stopPropagation();
        }}
        placeholder={placeholder}
      />
      {/* the system color picker, for any shade (RD-579) */}
      <label
        className="color-picker__native-input"
        title={t("colorPicker.customColor")}
      >
        <input
          type="color"
          tabIndex={-1}
          aria-label={t("colorPicker.customColor")}
          value={toNativeColorValue(color)}
          onChange={(event) => changeColor(event.target.value)}
        />
      </label>
      {/* TODO reenable on mobile with a better UX */}
      {editorInterface.formFactor !== "phone" && (
        <>
          <div
            style={{
              width: "1px",
              height: "1.25rem",
              backgroundColor: "var(--default-border-color)",
            }}
          />
          <div
            ref={eyeDropperTriggerRef}
            className={clsx("excalidraw-eye-dropper-trigger", {
              selected: eyeDropperState,
            })}
            onClick={() => {
              // the browser's own dropper also reads menus and panels,
              // not only the canvas (RD-578)
              if (isNativeEyeDropperSupported()) {
                setEyeDropperState(null);
                new (window as any).EyeDropper()
                  .open()
                  .then(({ sRGBHex }: { sRGBHex: string }) =>
                    onChange(resolveScreenColor(sRGBHex, theme, sceneColors)),
                  )
                  .catch(() => {
                    // cancelled with Escape
                  });
                return;
              }
              setEyeDropperState((s) =>
                s
                  ? null
                  : {
                      keepOpenOnAlt: false,
                      onSelect: (color) => onChange(color),
                      colorPickerType,
                    },
              );
            }}
            title={`${t(
              "labels.eyeDropper",
            )} — ${KEYS.I.toLocaleUpperCase()} / ${getShortcutKey("Alt")}`}
          >
            {eyeDropperIcon}
          </div>
        </>
      )}
    </div>
  );
};
