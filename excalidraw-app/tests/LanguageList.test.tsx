import { defaultLang, getLanguage, t } from "@excalidraw/excalidraw/i18n";
import { UI } from "@excalidraw/excalidraw/tests/helpers/ui";
import {
  screen,
  fireEvent,
  waitFor,
  render,
} from "@excalidraw/excalidraw/tests/test-utils";

import { render as renderPlain } from "@testing-library/react";

import ExcalidrawApp from "../App";
import { appJotaiStore } from "../app-jotai";
import { PageLanguageSelect } from "../app-language/LanguageList";
import { appLangCodeAtom } from "../app-language/language-state";

describe("Test LanguageList", () => {
  it("rerenders UI on language change", async () => {
    await render(<ExcalidrawApp />);

    // select rectangle tool to show properties menu
    UI.clickTool("rectangle");
    // english lang should display `thin` label
    expect(screen.queryByTitle(/thin/i)).not.toBeNull();
    fireEvent.click(screen.getByTestId("main-menu-trigger"));

    const languageSelect = await waitFor(() => {
      const select = document.querySelector(".dropdown-select__language");
      expect(select).not.toBeNull();
      return select as HTMLSelectElement;
    });

    fireEvent.change(languageSelect, {
      target: { value: "es-ES" },
    });
    // only English and Spanish are offered (RD-599)
    expect([...languageSelect.options].map((option) => option.value)).toEqual([
      defaultLang.code,
      "es-ES",
    ]);
    // switching to Spanish, `thin` label should no longer exist
    await waitFor(() => expect(screen.queryByTitle(/thin/i)).toBeNull());
    // reset language
    fireEvent.change(document.querySelector(".dropdown-select__language")!, {
      target: { value: defaultLang.code },
    });
    // switching back to English
    await waitFor(() => expect(screen.queryByTitle(/thin/i)).not.toBeNull());
  });

  // login and dashboard have no editor to apply it (RD-595)
  it("switches the language outside the editor", async () => {
    renderPlain(<PageLanguageSelect className="page-language" />);
    const select = document.querySelector(
      ".page-language",
    ) as HTMLSelectElement;

    fireEvent.change(select, { target: { value: "es-ES" } });
    await waitFor(() => expect(getLanguage().code).toBe("es-ES"));
    expect(appJotaiStore.get(appLangCodeAtom)).toBe("es-ES");
    expect(t("app.myBoards")).not.toBe("My boards");

    fireEvent.change(select, { target: { value: defaultLang.code } });
    await waitFor(() => expect(getLanguage().code).toBe(defaultLang.code));
  });
});
