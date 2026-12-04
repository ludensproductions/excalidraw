// vi.mock calls below are hoisted above this import by vitest
import { exportToBackend, importFromBackend } from "../data";

const store = vi.hoisted(() => ({ payload: null as Uint8Array | null }));

vi.mock("../data/firebase", () => ({
  saveShareLinkToFirebase: async (payload: Uint8Array) => {
    store.payload = payload;
    return { id: "abcdefghijABCDEFGHIJ" };
  },
  loadShareLinkFromFirebase: async () =>
    store.payload!.buffer.slice(
      store.payload!.byteOffset,
      store.payload!.byteOffset + store.payload!.byteLength,
    ),
  saveFilesToFirebase: async () => ({ savedFiles: [], erroredFiles: [] }),
}));

describe("send copy link (RD-574)", () => {
  it("is short, points at the site root and keeps sender/board in the payload", async () => {
    window.history.replaceState(
      {},
      "",
      "/board/2b0fde34-55ea-4d08-877b-ecef0c37dec8",
    );

    const { url } = await exportToBackend(
      [],
      {},
      {},
      {
        creatorName: "luzarce7@gmail.com",
        boardName: "Mi tablero",
      },
    );

    expect(url).toMatch(
      new RegExp(
        `^${window.location.origin}/#json=abcdefghijABCDEFGHIJ,[\\w-]{22}$`,
      ),
    );
    expect(url).not.toContain("copyFrom");
    expect(url).not.toContain("gmail");

    const key = url!.split(",")[1];
    const imported = await importFromBackend("abcdefghijABCDEFGHIJ", key);
    expect(imported.copyFrom).toBe("luzarce7@gmail.com");
    expect(imported.copyBoard).toBe("Mi tablero");
  });
});

describe("view-only link (RD-572)", () => {
  it("carries only the view token, never the room key", async () => {
    const { getReadOnlyCollaborationLink, getViewLinkToken } = await import(
      "../data"
    );
    const link = getReadOnlyCollaborationLink("0f3a9c");
    expect(link).toBe(`${window.location.origin}/#view=0f3a9c`);
    expect(getViewLinkToken(new URL(link).hash)).toBe("0f3a9c");
    expect(getViewLinkToken("#room=abc,key,ro")).toBeNull();
    expect(getViewLinkToken("#view=")).toBeNull();
  });
});
