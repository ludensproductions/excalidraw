import { renderHook } from "@testing-library/react";

import {
  activeBoardAtom,
  appJotaiStore,
  autoSaveStatusAtom,
  offlineSyncStatusAtom,
} from "../app-jotai";
import { dashboardState } from "../dashboardState";
import {
  OfflineBoardChangesStore,
  withOfflineChanges,
} from "../data/offlineBoardChanges";
import {
  getAutoSaveDelay,
  getAutoSaveSceneData,
  resolveAutoSaveTargetBoardId,
  useAutoSaveBoard,
} from "../hooks/useAutoSaveBoard";

import type { AutoSaveSnapshot } from "../hooks/useAutoSaveBoard";

const mocks = vi.hoisted(() => ({
  save: vi.fn<
    (
      data: { elements: Array<{ id: string }>; files: unknown },
      id?: string,
    ) => Promise<{ id?: string; name: string }>
  >(),
}));

vi.mock("../data/DrawingsStore", () => ({
  DrawingsStore: { save: mocks.save },
}));

// RD-620 keeps failed saves in IndexedDB; fake-indexeddb waits on real
// macrotasks that fake timers never run, so keep them in memory here
vi.mock("idb-keyval", () => {
  const data = new Map<string, unknown>();
  return {
    createStore: () => null,
    get: async (key: string) => data.get(key),
    set: async (key: string, value: unknown) => void data.set(key, value),
    del: async (key: string) => void data.delete(key),
  };
});

// the thumbnail is optional; jsdom can't draw it
vi.mock("@excalidraw/excalidraw", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@excalidraw/excalidraw")>()),
  exportToBlob: vi.fn().mockRejectedValue(new Error("no canvas")),
}));

describe("resolveAutoSaveTargetBoardId", () => {
  const createId = vi.fn(() => "generated-id");

  beforeEach(() => {
    createId.mockClear();
  });

  it("does not create a private copy for a collaboration owner without an active private board", () => {
    const target = resolveAutoSaveTargetBoardId({
      activeBoardId: null,
      storeBoardId: null,
      ensuredBoardId: null,
      isCollaborating: true,
      isCollaborationOwner: true,
      isReadOnlySession: false,
      createId,
    });

    expect(target).toBeNull();
    expect(createId).not.toHaveBeenCalled();
  });

  it("uses the active private board when the collaboration belongs to it", () => {
    const target = resolveAutoSaveTargetBoardId({
      activeBoardId: "board-1",
      storeBoardId: null,
      ensuredBoardId: null,
      isCollaborating: true,
      isCollaborationOwner: true,
      isReadOnlySession: false,
      createId,
    });

    expect(target).toEqual({ id: "board-1", created: false });
    expect(createId).not.toHaveBeenCalled();
  });

  it("creates a draft id only for non-collaboration autosave sessions", () => {
    const target = resolveAutoSaveTargetBoardId({
      activeBoardId: null,
      storeBoardId: null,
      ensuredBoardId: null,
      isCollaborating: false,
      isCollaborationOwner: false,
      isReadOnlySession: false,
      createId,
    });

    expect(target).toEqual({ id: "generated-id", created: true });
    expect(createId).toHaveBeenCalledTimes(1);
  });
});

describe("getAutoSaveSceneData (RD-512)", () => {
  const snapshot = (
    elements: Array<{ id: string; isDeleted: boolean }>,
    isLoading = false,
  ) =>
    ({
      elements,
      appState: { isLoading, viewBackgroundColor: "#fff" },
      files: { f1: { id: "f1" } },
    } as unknown as AutoSaveSnapshot);

  it("skips saving before the editor reported any scene", () => {
    expect(getAutoSaveSceneData(null)).toBeNull();
  });

  it("skips saving while the scene is still loading", () => {
    expect(getAutoSaveSceneData(snapshot([], true))).toBeNull();
  });

  it("leaves deleted elements out", () => {
    const data = getAutoSaveSceneData(
      snapshot([
        { id: "a", isDeleted: false },
        { id: "b", isDeleted: true },
      ]),
    );
    expect(data?.elements.map((e) => e.id)).toEqual(["a"]);
    expect(Object.keys(data!.files)).toEqual(["f1"]);
  });
});

describe("useAutoSaveBoard (RD-512)", () => {
  const scene = (id: string) =>
    ({
      elements: [{ id, isDeleted: false, versionNonce: id.length }],
      appState: { isLoading: false, viewBackgroundColor: "#fff" },
      files: { f1: { id: "f1" } },
    } as unknown as AutoSaveSnapshot);

  const savedIds = () =>
    mocks.save.mock.calls.map(([data]) => data.elements.map((e) => e.id));

  let finishSave: Array<() => void>;

  beforeEach(() => {
    vi.useFakeTimers();
    finishSave = [];
    mocks.save.mockReset();
    mocks.save.mockImplementation(
      (_data, id) =>
        new Promise((resolve) => {
          finishSave.push(() => resolve({ id, name: "Board" }));
        }),
    );
    dashboardState.setAutoSaveSuppressed(false);
    appJotaiStore.set(activeBoardAtom, { id: "board-1", name: "Board" });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

  it("going back waits for the save queued behind a slow one", async () => {
    const { result, unmount } = renderHook(() => useAutoSaveBoard());
    result.current.scheduleAutoSave(scene("first"));
    await tick(3000);
    expect(savedIds()).toEqual([["first"]]);

    result.current.scheduleAutoSave(scene("second"));
    let wentBack = false;
    const back = result.current.flushAutoSave().then(() => {
      wentBack = true;
    });

    finishSave[0]();
    await tick();
    expect(savedIds()).toEqual([["first"], ["second"]]);
    expect(wentBack).toBe(false);

    finishSave[1]();
    await back;
    expect(wentBack).toBe(true);
    unmount();
  });

  it("saves the last scene, not an empty one, when it unmounts mid-save", async () => {
    const { result, unmount } = renderHook(() => useAutoSaveBoard());
    result.current.scheduleAutoSave(scene("first"));
    await tick(3000);

    result.current.scheduleAutoSave(scene("second"));
    unmount();
    let opened = false;
    const open = dashboardState.waitForPendingSaves().then(() => {
      opened = true;
    });

    finishSave[0]();
    await tick();
    expect(savedIds()).toEqual([["first"], ["second"]]);
    expect(mocks.save.mock.calls[1][0].files).toEqual({ f1: { id: "f1" } });
    expect(mocks.save.mock.calls[1][1]).toBe("board-1");
    expect(opened).toBe(false);

    finishSave[1]();
    await open;
    expect(opened).toBe(true);
  });

  it("keeps saving after a save fails", async () => {
    mocks.save.mockRejectedValueOnce(new Error("network"));
    const { result, unmount } = renderHook(() => useAutoSaveBoard());
    result.current.scheduleAutoSave(scene("first"));
    await tick(3000);
    result.current.scheduleAutoSave(scene("second"));
    // RD-620: the retry 1 s after the failure already sends the last scene
    await tick(1000);
    expect(savedIds()).toEqual([["first"], ["second"]]);
    finishSave[0]();
    await tick(2000);
    finishSave.forEach((finish) => finish());
    await tick();
    unmount();
  });
});

describe("useAutoSaveBoard status and max wait (RD-589)", () => {
  // elements with real versionNonce so scene changes are detected
  const scene = (nonce: number) =>
    ({
      elements: [{ id: "a", isDeleted: false, versionNonce: nonce }],
      appState: { isLoading: false, viewBackgroundColor: "#fff" },
      files: {},
    } as unknown as AutoSaveSnapshot);

  beforeEach(() => {
    vi.useFakeTimers();
    mocks.save.mockReset();
    mocks.save.mockImplementation(async (_data, id) => ({ id, name: "B" }));
    dashboardState.setAutoSaveSuppressed(false);
    appJotaiStore.set(activeBoardAtom, { id: "board-1", name: "B" });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("saves at most every 15 s while edits never pause", () => {
    expect(getAutoSaveDelay(0, 0)).toBe(3000);
    expect(getAutoSaveDelay(0, 13000)).toBe(2000);
    expect(getAutoSaveDelay(0, 20000)).toBe(0);
  });

  it("goes unsaved -> saved, and the loaded scene is not unsaved", async () => {
    const { result, unmount } = renderHook(() => useAutoSaveBoard());
    result.current.scheduleAutoSave(scene(1));
    expect(appJotaiStore.get(autoSaveStatusAtom)).toBe("idle");

    result.current.scheduleAutoSave(scene(2));
    expect(appJotaiStore.get(autoSaveStatusAtom)).toBe("unsaved");

    await vi.advanceTimersByTimeAsync(3000);
    expect(appJotaiStore.get(autoSaveStatusAtom)).toBe("saved");
    unmount();
  });

  it("shows the error and keeps warning when the save fails", async () => {
    mocks.save.mockRejectedValueOnce(new Error("network"));
    const { result, unmount } = renderHook(() => useAutoSaveBoard());
    result.current.scheduleAutoSave(scene(1));
    result.current.scheduleAutoSave(scene(2));
    await vi.advanceTimersByTimeAsync(3000);
    expect(appJotaiStore.get(autoSaveStatusAtom)).toBe("error");

    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    unmount();
  });
});

describe("useAutoSaveBoard without changes", () => {
  const scene = (nonce: number) =>
    ({
      elements: [{ id: "a", isDeleted: false, versionNonce: nonce }],
      appState: { isLoading: false, viewBackgroundColor: "#fff" },
      files: {},
    } as unknown as AutoSaveSnapshot);

  beforeEach(() => {
    vi.useFakeTimers();
    mocks.save.mockReset();
    mocks.save.mockImplementation(async (_data, id) => ({ id, name: "B" }));
    dashboardState.setAutoSaveSuppressed(false);
    appJotaiStore.set(activeBoardAtom, { id: "board-1", name: "B" });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("neither scrolling nor going back sends a stored board again", async () => {
    const { result, unmount } = renderHook(() => useAutoSaveBoard());
    result.current.scheduleAutoSave(scene(1));
    result.current.scheduleAutoSave(scene(2));
    await vi.advanceTimersByTimeAsync(3000);
    expect(mocks.save).toHaveBeenCalledTimes(1);

    // a selection or scroll reports the same scene
    result.current.scheduleAutoSave(scene(2));
    await vi.advanceTimersByTimeAsync(3000);
    result.current.scheduleAutoSave(scene(2));
    await result.current.flushAutoSave();
    expect(mocks.save).toHaveBeenCalledTimes(1);

    result.current.scheduleAutoSave(scene(3));
    await result.current.flushAutoSave();
    expect(mocks.save).toHaveBeenCalledTimes(2);
    unmount();
  });

  it("saves once even if nothing changed in this visit", async () => {
    // a shared board opens with the room's scene, which may be newer than
    // the owner's private copy
    const { result, unmount } = renderHook(() => useAutoSaveBoard());
    result.current.scheduleAutoSave(scene(1));
    await result.current.flushAutoSave();
    expect(mocks.save).toHaveBeenCalledTimes(1);
    unmount();
  });
});

describe("useAutoSaveBoard offline changes (RD-620)", () => {
  const scene = (nonce: number) =>
    ({
      elements: [{ id: `el-${nonce}`, isDeleted: false, versionNonce: nonce }],
      appState: { isLoading: false, viewBackgroundColor: "#fff" },
      files: {},
    } as unknown as AutoSaveSnapshot);
  const setOnline = (online: boolean) =>
    vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(online);

  beforeEach(async () => {
    vi.useFakeTimers();
    mocks.save.mockReset();
    mocks.save.mockImplementation(async (_data, id) => ({ id, name: "B" }));
    dashboardState.setAutoSaveSuppressed(false);
    appJotaiStore.set(activeBoardAtom, { id: "board-off", name: "B" });
    await OfflineBoardChangesStore.delete("board-off");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("keeps the scene offline and sends it when the connection returns", async () => {
    setOnline(false);
    mocks.save.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const { result, unmount } = renderHook(() => useAutoSaveBoard());
    expect(appJotaiStore.get(offlineSyncStatusAtom)).toBe("offline");
    result.current.scheduleAutoSave(scene(1));
    result.current.scheduleAutoSave(scene(2));
    await vi.advanceTimersByTimeAsync(3000);

    expect(appJotaiStore.get(offlineSyncStatusAtom)).toBe("offline");
    const kept = await OfflineBoardChangesStore.get("board-off");
    expect(kept?.elements.map((el) => el.id)).toEqual(["el-2"]);
    // no retries while the browser says it's offline
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mocks.save).toHaveBeenCalledTimes(1);

    setOnline(true);
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.save).toHaveBeenCalledTimes(2);
    expect(mocks.save.mock.calls[1][0].elements.map((el) => el.id)).toEqual([
      "el-2",
    ]);
    expect(appJotaiStore.get(offlineSyncStatusAtom)).toBe("synced");
    expect(await OfflineBoardChangesStore.get("board-off")).toBeUndefined();
    unmount();
  });

  it("retries an unstable connection with a growing wait", async () => {
    setOnline(true);
    mocks.save
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const { result, unmount } = renderHook(() => useAutoSaveBoard());
    result.current.scheduleAutoSave(scene(1));
    result.current.scheduleAutoSave(scene(2));
    await vi.advanceTimersByTimeAsync(3000);
    expect(appJotaiStore.get(offlineSyncStatusAtom)).toBe("reconnecting");

    await vi.advanceTimersByTimeAsync(1000); // 1st retry, fails
    expect(mocks.save).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1999);
    expect(mocks.save).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1); // 2nd retry after 2 s, works
    expect(mocks.save).toHaveBeenCalledTimes(3);
    expect(appJotaiStore.get(offlineSyncStatusAtom)).toBe("synced");
    expect(await OfflineBoardChangesStore.get("board-off")).toBeUndefined();
    unmount();
  });

  it("reopening the board brings back and sends what was left on the device", async () => {
    setOnline(true);
    await OfflineBoardChangesStore.set("board-off", {
      elements: scene(7).elements,
      files: {},
      appState: { viewBackgroundColor: "#fff" },
      savedAt: 1,
    });
    const record = await withOfflineChanges({
      id: "board-off",
      name: "B",
      elements: [],
      files: {},
      appState: {},
      thumbnail: null,
      createdAt: 0,
      updatedAt: 0,
      collabLink: null,
    });
    expect(record.elements.map((el) => el.id)).toEqual(["el-7"]);

    const { result, unmount } = renderHook(() => useAutoSaveBoard());
    result.current.scheduleAutoSave(scene(7));
    await vi.advanceTimersByTimeAsync(3000);
    expect(mocks.save).toHaveBeenCalledTimes(1);
    expect(appJotaiStore.get(offlineSyncStatusAtom)).toBe("synced");
    expect(await OfflineBoardChangesStore.get("board-off")).toBeUndefined();
    unmount();
  });
});

describe("dashboardState.waitForPendingSaves", () => {
  it("waits for saves started before and while waiting", async () => {
    const order: string[] = [];
    let finishFirst!: () => void;
    const first = new Promise<void>((resolve) => {
      finishFirst = resolve;
    }).then(() => {
      order.push("first");
      const second = Promise.resolve().then(() => {
        order.push("second");
      });
      dashboardState.trackPendingSave(second);
    });
    dashboardState.trackPendingSave(first);

    const waiting = dashboardState.waitForPendingSaves().then(() => {
      order.push("open");
    });
    finishFirst();
    await waiting;

    expect(order).toEqual(["first", "second", "open"]);
  });

  it("does not hang on a failed save", async () => {
    const failed = Promise.reject(new Error("network"));
    dashboardState.trackPendingSave(failed);
    failed.catch(() => {});
    await expect(dashboardState.waitForPendingSaves()).resolves.toBeUndefined();
  });
});
