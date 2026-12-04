import {
  ImageSceneDataError,
  MAX_SCENE_FILE_SIZE_BYTES,
  assertSceneFile,
  getSceneFileErrorMessage,
} from "../errors";

const MB = 1024 * 1024;
const fileOf = (name: string, size: number) => ({ name, size } as File);
const messageFor = (file: File, extensions = [".excalidraw"]) => {
  try {
    assertSceneFile(file, extensions);
    return null;
  } catch (error) {
    return getSceneFileErrorMessage(error);
  }
};

// RD-618: opening a board explains why a file was rejected
describe("scene file errors", () => {
  it("accepts .excalidraw files up to the limit", () => {
    expect(MAX_SCENE_FILE_SIZE_BYTES).toBe(25 * MB);
    expect(messageFor(fileOf("board.excalidraw", 25 * MB))).toBeNull();
    expect(messageFor(fileOf("BOARD.EXCALIDRAW", 1))).toBeNull();
  });

  it("reports an incompatible file as such, even when it's also too big", () => {
    expect(messageFor(fileOf("data.bin", 26 * MB))).toBe(
      'This file type isn\'t supported. Only .excalidraw files up to 25 MB are allowed, like the ones created with "Save to disk".',
    );
    expect(messageFor(fileOf("photo.png", 1))).toContain("isn't supported");
  });

  it("reports a too big .excalidraw by its size", () => {
    expect(messageFor(fileOf("board.excalidraw", 26 * MB))).toBe(
      "The board is 26 MB and the maximum allowed is 25 MB. If it has very large images, remove or shrink them and save it to disk again.",
    );
  });

  it("skips the type check for files without a name", () => {
    expect(messageFor(fileOf("", 1))).toBeNull();
  });

  it("explains damaged boards and images without a board", () => {
    expect(
      getSceneFileErrorMessage(new Error("Error: invalid file")),
    ).toContain("damaged");
    expect(
      getSceneFileErrorMessage(
        new ImageSceneDataError("x", "IMAGE_NOT_CONTAINS_SCENE_DATA"),
      ),
    ).toContain("doesn't contain a board");
  });
});
