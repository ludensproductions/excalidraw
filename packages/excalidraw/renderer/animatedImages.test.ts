import { MIME_TYPES } from "@excalidraw/common";

import { tickImageAnimations } from "./animatedImages";

import type { AppClassProperties } from "../types";

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("tickImageAnimations", () => {
  beforeEach(() => {
    // jsdom has no WebCodecs: fake a 3-frame GIF decoder
    (globalThis as any).ImageDecoder = class {
      completed = Promise.resolve();
      tracks = {
        ready: Promise.resolve(),
        selectedTrack: { frameCount: 3 },
      };
      decode = () =>
        Promise.resolve({
          // canvas-mock only draws real canvas sources
          image: Object.assign(document.createElement("canvas"), {
            displayWidth: 2,
            displayHeight: 2,
            duration: 0,
            close: () => {},
          }),
        });
      close = () => {};
    };
  });

  afterEach(() => {
    delete (globalThis as any).ImageDecoder;
  });

  it("plays GIFs on screen and pauses them offscreen", async () => {
    const image = new Image();
    image.src = "data:image/gif;base64,R0lGODlhAQABAAAAACw=";
    const imageCache: AppClassProperties["imageCache"] = new Map([
      ["gif" as any, { image, mimeType: MIME_TYPES.gif }],
      ["png" as any, { image, mimeType: MIME_TYPES.png }],
    ]);

    tickImageAnimations(imageCache);
    await flush();
    const animation = imageCache.get("gif" as any)!.animation!;
    expect(animation.frameIndex).toBe(0);
    expect(imageCache.get("png" as any)!.animation).toBeUndefined();

    // due and drawn recently (visible) → next frame + re-render requested
    animation.nextFrameAt = 0;
    tickImageAnimations(imageCache);
    await flush();
    expect(animation.frameIndex).toBe(1);
    expect(tickImageAnimations(imageCache)).toBe(true);

    // not drawn for a while (offscreen) → no new frame
    animation.nextFrameAt = 0;
    animation.lastDrawnAt = performance.now() - 5000;
    tickImageAnimations(imageCache);
    await flush();
    expect(animation.frameIndex).toBe(1);
  });
});
