import { Excalidraw } from "../index";

import { render } from "./test-utils";

// the image tool tells the user how heavy an image can be before they pick one
describe("image tool max size hint", () => {
  it("shows the default max image size in the tooltip", async () => {
    const { container } = await render(<Excalidraw />);
    const button = container
      .querySelector("[data-testid='toolbar-image']")!
      .closest("label") as HTMLElement;

    expect(button.getAttribute("title")).toContain("(max. 4 MB)");
  });

  it("shows the host-configured max image size", async () => {
    const { container } = await render(
      <Excalidraw imageOptions={{ maxFileSizeBytes: 1024 * 1024 }} />,
    );
    const button = container
      .querySelector("[data-testid='toolbar-image']")!
      .closest("label") as HTMLElement;

    expect(button.getAttribute("title")).toContain("(max. 1 MB)");
  });
});
