import { t, useI18n } from "@excalidraw/excalidraw/i18n";
import React from "react";

import { appJotaiStore, useAtomValue, useSetAtom } from "../app-jotai";

import { appLanguages } from "./language-detector";
import { appLangCodeAtom, changeAppLanguage } from "./language-state";

export const LanguageList = ({ style }: { style?: React.CSSProperties }) => {
  const { t, langCode } = useI18n();
  const setLangCode = useSetAtom(appLangCodeAtom);

  return (
    <select
      className="dropdown-select dropdown-select__language"
      onChange={({ target }) => setLangCode(target.value)}
      value={langCode}
      aria-label={t("buttons.selectLanguage")}
      style={style}
    >
      {appLanguages.map((lang) => (
        <option key={lang.code} value={lang.code}>
          {lang.label}
        </option>
      ))}
    </select>
  );
};

/** the same choice on screens outside the editor (RD-595) */
export const PageLanguageSelect = ({ className }: { className?: string }) => {
  const langCode = useAtomValue(appLangCodeAtom, { store: appJotaiStore });

  return (
    <select
      className={className}
      onChange={({ target }) => void changeAppLanguage(target.value)}
      value={langCode}
      aria-label={t("buttons.selectLanguage")}
      title={t("buttons.selectLanguage")}
    >
      {appLanguages.map((lang) => (
        <option key={lang.code} value={lang.code}>
          {lang.label}
        </option>
      ))}
    </select>
  );
};
