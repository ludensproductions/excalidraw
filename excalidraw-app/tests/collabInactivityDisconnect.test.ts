// RD-678: what happens to the live session once the user is inactive
import { vi } from "vitest";

import Collab from "../collab/Collab";
import { dashboardState } from "../dashboardState";

const mocks = vi.hoisted(() => ({
  isSaved: vi.fn(() => true),
  saveToFirebase: vi.fn<() => Promise<unknown[] | null>>(async () => null),
  blockingNotice: vi.fn(async () => undefined),
}));

vi.mock("../data/supabase", () => ({
  supabase: { rpc: vi.fn(), from: vi.fn(), auth: {} },
}));

vi.mock("../data/firebase", () => ({
  CollaborationClosedError: class extends Error {},
  isSavedToFirebase: mocks.isSaved,
  saveToFirebase: mocks.saveToFirebase,
  loadFromFirebase: vi.fn(),
  loadFilesFromFirebase: vi.fn(),
  saveFilesToFirebase: vi.fn(),
  loadShareLinkFromFirebase: vi.fn(),
}));

vi.mock("../appDialog", () => ({
  appDialog: {
    blockingNotice: mocks.blockingNotice,
    alert: vi.fn(),
    toast: vi.fn(),
    loading: () => () => {},
  },
}));

const createCollab = () => {
  const excalidrawAPI = {
    getSceneElementsIncludingDeleted: () => [],
    getSceneElements: () => [],
    getAppState: () => ({}),
    getFiles: () => ({}),
    updateScene: vi.fn(),
  };
  const collab = new Collab({ excalidrawAPI } as any) as any;
  const socket = { close: vi.fn() };
  collab.portal.socket = socket;
  collab.portal.roomId = "room";
  collab.portal.roomKey = "key";
  collab.state = { ...collab.state, activeRoomLink: null };
  // never mounted, so React wouldn't apply it
  collab.setState = (update: object) => {
    collab.state = { ...collab.state, ...update };
  };
  collab.inactivityWatch = { isInactive: () => true, stop: vi.fn() };
  return { collab, socket, excalidrawAPI };
};

describe("disconnect for inactivity (RD-678)", () => {
  const reload = vi.fn();

  beforeEach(() => {
    mocks.isSaved.mockReset().mockReturnValue(true);
    mocks.saveToFirebase.mockReset().mockResolvedValue(null);
    mocks.blockingNotice.mockClear();
    reload.mockClear();
    dashboardState.setAutoSaveSuppressed(false);
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...window.location, href: "http://localhost/#room=a,b", reload },
    });
  });

  it("leaves the room, tells the user and reconnects with the same link", async () => {
    const { collab, socket, excalidrawAPI } = createCollab();

    await expect(collab.disconnectForInactivity()).resolves.toBe(true);

    // the others stop seeing this user: the socket is gone
    expect(socket.close).toHaveBeenCalled();
    expect(collab.portal.socket).toBeNull();
    expect(excalidrawAPI.updateScene).toHaveBeenCalledWith({
      collaborators: new Map(),
    });
    // still a collaboration session: the board isn't saved as a personal one
    expect(dashboardState.isAutoSaveSuppressed()).toBe(true);
    expect(mocks.blockingNotice).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "You were disconnected due to inactivity",
        confirmButtonText: "Reconnect",
      }),
    );
    // "Volver a conectar" joins again through the room link
    expect(reload).toHaveBeenCalled();
  });

  it("leaves even if others keep drawing", async () => {
    // the save goes through, but the scene already has newer remote changes
    mocks.isSaved.mockReturnValue(false);
    mocks.saveToFirebase.mockResolvedValue([]);
    const { collab, socket } = createCollab();

    await expect(collab.disconnectForInactivity()).resolves.toBe(true);
    expect(socket.close).toHaveBeenCalled();
  });

  it("stays connected if the save fails", async () => {
    vi.spyOn(console, "error").mockImplementationOnce(() => {});
    mocks.saveToFirebase.mockRejectedValue(new Error("network"));
    const { collab, socket } = createCollab();

    await expect(collab.disconnectForInactivity()).resolves.toBe(false);
    expect(socket.close).not.toHaveBeenCalled();
  });

  it("stays connected while a change isn't saved yet", async () => {
    // the backend rejected the write: saveToFirebase returns null
    mocks.isSaved.mockReturnValue(false);
    const { collab, socket } = createCollab();

    await expect(collab.disconnectForInactivity()).resolves.toBe(false);
    expect(socket.close).not.toHaveBeenCalled();
    expect(mocks.blockingNotice).not.toHaveBeenCalled();
  });

  it("a read-only member doesn't need to save before leaving", async () => {
    mocks.isSaved.mockReturnValue(false);
    const { collab, socket } = createCollab();
    collab.isReadOnly = true;

    await expect(collab.disconnectForInactivity()).resolves.toBe(true);
    expect(socket.close).toHaveBeenCalled();
  });

  it("stays connected if the user came back while saving", async () => {
    const { collab, socket } = createCollab();
    collab.inactivityWatch.isInactive = () => false;

    await expect(collab.disconnectForInactivity()).resolves.toBe(false);
    expect(socket.close).not.toHaveBeenCalled();
  });
});
