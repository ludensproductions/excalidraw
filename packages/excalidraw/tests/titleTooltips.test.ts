import { installTitleTooltips } from "../components/Tooltip";

const hover = (target: Element, pointerType = "mouse") => {
  const event = new Event("pointerover", { bubbles: true }) as any;
  event.pointerType = pointerType;
  target.dispatchEvent(event);
};

describe("title tooltips (RD-575)", () => {
  it("shows the title in the styled bubble and restores it on leave", async () => {
    installTitleTooltips();
    document.body.innerHTML = `
      <button id="a" title="Lazo — V"><span id="icon">x</span></button>
      <div id="b"></div>`;
    const a = document.getElementById("a")!;
    const tooltip = () => document.querySelector(".excalidraw-tooltip")!;

    hover(document.getElementById("icon")!);
    expect(tooltip().textContent).toBe("Lazo — V");
    expect(tooltip().classList).toContain("excalidraw-tooltip--visible");
    // native tooltip suppressed while hovered
    expect(a.hasAttribute("title")).toBe(false);

    // React renaming the title while hovered updates the bubble
    a.setAttribute("title", "Marco");
    await Promise.resolve();
    expect(tooltip().textContent).toBe("Marco");

    hover(document.getElementById("b")!);
    expect(a.getAttribute("title")).toBe("Marco");
    expect(tooltip().classList).not.toContain("excalidraw-tooltip--visible");

    // touch doesn't trigger it
    hover(a, "touch");
    expect(a.getAttribute("title")).toBe("Marco");
  });
});
