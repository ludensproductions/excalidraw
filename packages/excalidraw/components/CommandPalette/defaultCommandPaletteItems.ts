import { actionToggleTheme } from "../../actions";
import { t } from "../../i18n";

import { DEFAULT_CATEGORIES } from "./types";

import type { CommandPaletteItem } from "./types";

export const toggleTheme: CommandPaletteItem = {
  ...actionToggleTheme,
  category: DEFAULT_CATEGORIES.app,
  // RD-599: a getter, so it's translated when the palette is built and not
  // once at import time (when the language isn't loaded yet)
  get label() {
    return t("labels.toggleTheme");
  },
  perform: ({ actionManager }) => {
    actionManager.executeAction(actionToggleTheme, "commandPalette");
  },
};
