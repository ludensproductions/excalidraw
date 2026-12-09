import { findTranslation, setLanguage, t } from "../i18n";

describe("findTranslation (RD-569)", () => {
  afterEach(async () => {
    await setLanguage({ code: "en", label: "English" });
  });

  it("translates a message again after switching the language", async () => {
    await setLanguage({ code: "en", label: "English" });
    const text = t("auth.errors.emailRequired");
    const found = findTranslation(text);
    expect(found?.key).toBe("auth.errors.emailRequired");

    await setLanguage({ code: "es-ES", label: "Español" });
    expect(t(found!.key, found!.replacement)).toBe(
      t("auth.errors.emailRequired"),
    );
    expect(t(found!.key)).not.toBe(text);
  });

  it("keeps the {{values}} of a message", async () => {
    await setLanguage({ code: "en", label: "English" });
    const text = t("app.unreadComments", { count: 3 });
    const found = findTranslation(text);
    expect(found?.replacement).toEqual({ count: "3" });
  });

  it("returns null for text that isn't a translation", () => {
    expect(findTranslation("something the server said")).toBeNull();
  });
});
