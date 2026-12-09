import React from "react";

import { CommandPalette, Excalidraw } from "../index";

import { API } from "./helpers/api";
import { act, render, waitFor } from "./test-utils";

const openPalette = async (langCode?: string) => {
  await render(
    <Excalidraw langCode={langCode}>
      <CommandPalette
        customCommandPaletteItems={[CommandPalette.defaultItems.toggleTheme]}
      />
    </Excalidraw>,
  );
  act(() => {
    API.setAppState({ openDialog: { name: "commandPalette" } });
  });
  await waitFor(() =>
    expect(document.querySelector(".command-category-title")).not.toBeNull(),
  );
  return document;
};

describe("command palette", () => {
  // RD-637
  it("lists the hand tool only once", async () => {
    const container = await openPalette();
    const hands = Array.from(
      container.querySelectorAll(".command-item"),
    ).filter((item) => item.textContent?.includes("Hand (panning tool)"));
    expect(hands).toHaveLength(1);
  });

  // RD-599
  it("translates the section titles", async () => {
    const container = await openPalette("es-ES");
    const titles = Array.from(
      container.querySelectorAll(".command-category-title"),
    ).map((title) => title.textContent);
    expect(titles).toEqual(
      expect.arrayContaining(["Aplicación", "Exportar", "Herramientas"]),
    );
    expect(titles).not.toContain("Tools");
  });

  it("translates the theme toggle", async () => {
    const container = await openPalette("es-ES");
    const labels = Array.from(container.querySelectorAll(".command-item")).map(
      (item) => item.textContent,
    );
    expect(labels.join("|")).toContain("Cambiar tema claro/oscuro");
  });
});
