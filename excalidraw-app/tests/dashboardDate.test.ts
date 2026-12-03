import {
  defaultLang,
  languages,
  setLanguage,
} from "@excalidraw/excalidraw/i18n";

import { formatDate } from "../components/Dashboard";

const HOUR = 3_600_000;

describe("board card date (RD-611)", () => {
  afterEach(async () => {
    vi.useRealTimers();
    await setLanguage(defaultLang);
  });

  it("says it's the last edit and always shows the year", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 2, 12));
    await setLanguage(languages.find((lang) => lang.code === "es-ES")!);

    expect(formatDate(Date.now() - 23 * HOUR, true)).toBe("Editado hace 23 h");
    expect(formatDate(new Date(2026, 9, 14).getTime(), true)).toBe(
      "Editado 14 oct 2026",
    );
    expect(formatDate(new Date(2025, 9, 14).getTime(), true)).toBe(
      "Editado 14 oct 2025",
    );
  });

  it("follows the app's language, not the browser's", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 2, 12));

    expect(formatDate(new Date(2026, 9, 14).getTime(), true)).toBe(
      "Edited Oct 14, 2026",
    );
    expect(formatDate(new Date(2026, 9, 14).getTime())).toBe("Oct 14, 2026");
  });
});
