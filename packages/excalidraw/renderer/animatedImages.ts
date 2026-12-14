// -----------------------------------------------------------------------------
// Animated GIF playback on the static canvas
// -----------------------------------------------------------------------------
// `drawImage(<img>)` of an animated GIF always paints the first frame, so we
// decode frames with `ImageDecoder` (WebCodecs) into a per-file canvas and
// re-render the static scene when a frame changes. Browsers without
// `ImageDecoder` keep showing the first frame.

import { MIME_TYPES } from "@excalidraw/common";

import type { AppClassProperties, DataURL } from "../types";

export type ImageAnimation = {
  /** current frame, same size as the image's natural size */
  canvas: HTMLCanvasElement;
  /** bumped on every new frame (invalidates element canvas cache) */
  frameVersion: number;
  /** updated by the renderer whenever the image is drawn (i.e. visible) */
  lastDrawnAt: number;
  decoder: ImageDecoder;
  frameCount: number;
  frameIndex: number;
  nextFrameAt: number;
  decoding: boolean;
  changed: boolean;
};

/** stop advancing GIFs that haven't been drawn for this long (offscreen) */
const VISIBLE_TIMEOUT_MS = 1000;

let lastTickAt = 0;

export const supportsAnimatedImages = () => typeof ImageDecoder !== "undefined";

const frameDurationMs = (frame: VideoFrame) => {
  const ms = (frame.duration ?? 0) / 1000;
  // browsers play GIF delays of 10ms or less at 100ms, do the same
  return ms > 10 ? ms : 100;
};

const drawNextFrame = async (animation: ImageAnimation) => {
  animation.decoding = true;
  try {
    const frameIndex = (animation.frameIndex + 1) % animation.frameCount;
    const { image } = await animation.decoder.decode({ frameIndex });
    const { canvas } = animation;
    if (
      canvas.width !== image.displayWidth ||
      canvas.height !== image.displayHeight
    ) {
      canvas.width = image.displayWidth;
      canvas.height = image.displayHeight;
    }
    const context = canvas.getContext("2d")!;
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0);
    animation.nextFrameAt = performance.now() + frameDurationMs(image);
    image.close();
    animation.frameIndex = frameIndex;
    animation.frameVersion++;
    animation.changed = true;
  } finally {
    animation.decoding = false;
  }
};

const createImageAnimation = async (
  dataURL: DataURL,
): Promise<ImageAnimation | null> => {
  const decoder = new ImageDecoder({
    data: Uint8Array.from(atob(dataURL.slice(dataURL.indexOf(",") + 1)), (c) =>
      c.charCodeAt(0),
    ),
    type: MIME_TYPES.gif,
  });
  await Promise.all([decoder.tracks.ready, decoder.completed]);
  const frameCount = decoder.tracks.selectedTrack?.frameCount ?? 0;
  if (frameCount < 2) {
    decoder.close();
    return null;
  }
  const animation: ImageAnimation = {
    canvas: document.createElement("canvas"),
    frameVersion: 0,
    lastDrawnAt: performance.now(),
    decoder,
    frameCount,
    frameIndex: -1,
    nextFrameAt: 0,
    decoding: false,
    changed: false,
  };
  await drawNextFrame(animation);
  return animation;
};

/**
 * Advances the GIFs of the image cache that are on screen and due for a new
 * frame. Call it on every animation frame.
 *
 * @returns whether any frame changed since the last call (re-render needed)
 */
export const tickImageAnimations = (
  imageCache: AppClassProperties["imageCache"],
) => {
  if (!supportsAnimatedImages()) {
    return false;
  }
  const now = performance.now();
  // rAF was paused (hidden tab): nothing was drawn meanwhile, so re-render once
  // to find out again which GIFs are on screen
  const resumed = now - lastTickAt > VISIBLE_TIMEOUT_MS;
  let changed = resumed;
  lastTickAt = now;

  // ponytail: one decoder per GIF kept for the cache entry's lifetime; offscreen
  // GIFs only stop decoding. Close decoders on cache eviction if memory matters.
  for (const entry of imageCache.values()) {
    if (entry.mimeType !== MIME_TYPES.gif || entry.image instanceof Promise) {
      continue;
    }
    if (entry.animation === undefined) {
      entry.animation = null; // loading, or not animated
      createImageAnimation(entry.image.src as DataURL).then(
        (animation) => {
          entry.animation = animation;
        },
        (error) => console.warn("Couldn't animate GIF", error),
      );
      continue;
    }
    const animation = entry.animation;
    if (!animation) {
      continue;
    }
    if (animation.changed) {
      animation.changed = false;
      changed = true;
    }
    if (resumed) {
      animation.lastDrawnAt = now;
    }
    if (
      !animation.decoding &&
      now >= animation.nextFrameAt &&
      now - animation.lastDrawnAt < VISIBLE_TIMEOUT_MS
    ) {
      drawNextFrame(animation).catch((error) => {
        console.warn("Couldn't decode GIF frame", error);
        entry.animation = null;
      });
    }
  }
  return changed;
};
