import { defaultLang } from "@excalidraw/excalidraw";
import { setLanguage, t } from "@excalidraw/excalidraw/i18n";
import { useEffect } from "react";

import { appJotaiStore, atom, useAtom } from "../app-jotai";

import {
  appLanguages,
  getPreferredLanguage,
  languageDetector,
} from "./language-detector";

export const appLangCodeAtom = atom(getPreferredLanguage());

export const useAppLangCode = () => {
  const [langCode, setLangCode] = useAtom(appLangCodeAtom);

  useEffect(() => {
    languageDetector.cacheUserLanguage(langCode);
  }, [langCode]);

  return [langCode, setLangCode] as const;
};

/** switches the language outside the editor (login, dashboard), where no
 *  <Excalidraw langCode> applies it (RD-595) */
export const changeAppLanguage = async (code: string) => {
  await setLanguage(
    appLanguages.find((lang) => lang.code === code) ?? defaultLang,
  );
  languageDetector.cacheUserLanguage(code);
  appJotaiStore.set(appLangCodeAtom, code);
  document.title = t("app.documentTitle");
};
