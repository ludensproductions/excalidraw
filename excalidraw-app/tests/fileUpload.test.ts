import type { FileId } from "@excalidraw/element/types";
import type { BinaryFileData, DataURL } from "@excalidraw/excalidraw/types";

import {
  FileManager,
  FileTooBigError,
  encodeFilesForUpload,
  getDataURLByteSize,
} from "../data/FileManager";

const MB = 1024 * 1024;

const pngOf = (id: string, bytes: number): BinaryFileData => ({
  id: id as FileId,
  mimeType: "image/png",
  dataURL: `data:image/png;base64,${btoa("\0".repeat(bytes))}` as DataURL,
  created: 1,
});

const imageElement = (fileId: string) =>
  ({ type: "image", fileId, status: "pending", isDeleted: false } as any);

// RD-639: an image over the limit locked a shared board with an error dialog
describe("collab file upload", () => {
  it("measures the image, not its base64 text", () => {
    expect(getDataURLByteSize(pngOf("a", 3).dataURL)).toBe(3);
    expect(getDataURLByteSize(pngOf("a", 1000).dataURL)).toBe(1000);
  });

  it("uploads a 3.5 MB image the editor accepted (its base64 is over 4 MB)", async () => {
    const file = pngOf("ok", 3.5 * MB);
    const files = await encodeFilesForUpload({
      files: new Map([[file.id, file]]),
      maxBytes: 4 * MB,
      encryptionKey: "AAAAAAAAAAAAAAAAAAAAAA",
    });
    expect(files.map((f) => f.id)).toEqual(["ok"]);
  });

  it("rejects a too big image once instead of on every change", async () => {
    const big = pngOf("big", 4 * MB + 1);
    const small = pngOf("small", 10);
    const saveFiles = vi.fn(async ({ addedFiles }) => {
      await encodeFilesForUpload({
        files: addedFiles,
        maxBytes: 4 * MB,
        encryptionKey: "AAAAAAAAAAAAAAAAAAAAAA",
      });
      return { savedFiles: addedFiles, erroredFiles: new Map() };
    });
    const manager = new FileManager({
      getFiles: async () => ({ loadedFiles: [], erroredFiles: new Map() }),
      saveFiles,
    });
    const elements = [imageElement("big"), imageElement("small")];
    const files = { big, small };

    await expect(manager.saveFiles({ elements, files })).rejects.toBeInstanceOf(
      FileTooBigError,
    );
    // the next scene change uploads the other image and leaves the big one
    await manager.saveFiles({ elements, files });

    expect(saveFiles).toHaveBeenCalledTimes(2);
    expect([...saveFiles.mock.calls[1][0].addedFiles.keys()]).toEqual([
      "small",
    ]);
    expect(manager.isFileSaved("small" as FileId)).toBe(true);
    expect(manager.isFileSaved("big" as FileId)).toBe(false);
  });
});
