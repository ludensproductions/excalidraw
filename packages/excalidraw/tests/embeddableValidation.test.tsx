import { Excalidraw } from "../index";

import { API } from "./helpers/api";
import { act, render } from "./test-utils";

const { h } = window;

describe("embeddable validation (RD-632)", () => {
  it("validates a collaborator's embed again once its link arrives", async () => {
    await render(<Excalidraw />);
    // a collaborator draws the embed box first and types the link afterwards
    const embed = API.createElement({ type: "embeddable", width: 300 });
    act(() => {
      h.app.updateScene({ elements: [embed] });
    });
    const status = (h.app as any).embedsValidationStatus as Map<
      string,
      boolean
    >;
    expect(status.get(embed.id)).toBe(false);

    act(() => {
      h.app.updateScene({
        elements: [
          {
            ...embed,
            link: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            version: embed.version + 1,
          },
        ],
      });
    });
    expect(status.get(embed.id)).toBe(true);
  });
});
