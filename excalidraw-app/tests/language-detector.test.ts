import { getPreferredLanguage } from "../app-language/language-detector";

describe("language detector", () => {
  const originalLanguage = navigator.language;
  const originalLanguages = navigator.languages;

  const setNavigatorLanguages = (
    language: string,
    languages: readonly string[],
  ) => {
    Object.defineProperty(window.navigator, "language", {
      configurable: true,
      value: language,
    });
    Object.defineProperty(window.navigator, "languages", {
      configurable: true,
      value: languages,
    });
  };

  beforeEach(() => {
    window.localStorage.removeItem("i18nextLng");
  });

  afterEach(() => {
    window.localStorage.removeItem("i18nextLng");
    setNavigatorLanguages(originalLanguage, originalLanguages);
  });

  it("maps a regional Spanish browser locale to the supported Spanish locale", () => {
    setNavigatorLanguages("es-MX", ["es-MX", "en-US"]);

    expect(getPreferredLanguage()).toBe("es-ES");
  });

  it("keeps the language the user picked over the browser's (RD-581)", () => {
    window.localStorage.setItem("i18nextLng", "es-ES");
    setNavigatorLanguages("en-US", ["en-US"]);

    expect(getPreferredLanguage()).toBe("es-ES");
  });

  it("ignores an unsupported stored language", () => {
    window.localStorage.setItem("i18nextLng", "xx-YY");
    setNavigatorLanguages("es-MX", ["es-MX"]);

    expect(getPreferredLanguage()).toBe("es-ES");
  });

  it("drops a language the app no longer offers, like French (RD-599)", () => {
    window.localStorage.setItem("i18nextLng", "fr-FR");
    setNavigatorLanguages("es-MX", ["es-MX"]);
    expect(getPreferredLanguage()).toBe("es-ES");

    setNavigatorLanguages("fr-FR", ["fr-FR"]);
    expect(getPreferredLanguage()).toBe("en");
  });

  it("falls back to English when the browser language is unsupported", () => {
    setNavigatorLanguages("xx-YY", ["xx-YY"]);

    expect(getPreferredLanguage()).toBe("en");
  });
});
