import type { FileId } from "@excalidraw/element/types";
import type { BinaryFileData, BinaryFiles } from "@excalidraw/excalidraw/types";

type BoardRow = {
  id: string;
  owner_id: string;
  name: string;
  elements: unknown[];
  files?: BinaryFiles;
  app_state: Record<string, unknown>;
  thumbnail: string | null;
  collab_link: string | null;
  created_at: string;
  updated_at: string;
};

const storeMocks = vi.hoisted(() => ({
  rows: new Map<string, BoardRow>(),
  insertPayloads: [] as Array<Record<string, unknown>>,
  updatePayloads: [] as Array<Record<string, unknown>>,
  getSession: vi.fn(),
  getUser: vi.fn(),
  // row another device inserts right before ours, so the insert conflicts
  concurrentRow: null as BoardRow | null,
  selectedColumns: [] as string[],
}));

const nowIso = () => new Date("2026-09-18T12:00:00.000Z").toISOString();

const createBoardBuilder = () => {
  const state: {
    action: "select" | "insert" | "update";
    payload: Record<string, unknown> | null;
    filters: Record<string, string>;
  } = {
    action: "select",
    payload: null,
    filters: {},
  };

  const resolveMaybeSingle = async () => {
    const id = state.filters.id;

    if (state.action === "insert") {
      const payload = state.payload as Record<string, unknown>;
      storeMocks.insertPayloads.push(payload);
      if (storeMocks.concurrentRow) {
        const { concurrentRow } = storeMocks;
        storeMocks.concurrentRow = null;
        storeMocks.rows.set(concurrentRow.id, concurrentRow);
        return { data: null, error: { code: "23505", message: "duplicate" } };
      }
      const row = {
        created_at: nowIso(),
        updated_at: nowIso(),
        ...payload,
      } as BoardRow;
      storeMocks.rows.set(row.id, row);
      return { data: row, error: null };
    }

    if (state.action === "update") {
      const payload = state.payload as Record<string, unknown>;
      storeMocks.updatePayloads.push(payload);
      const existing = storeMocks.rows.get(id);
      if (!existing) {
        return { data: null, error: null };
      }
      const row = {
        ...existing,
        ...payload,
        updated_at: nowIso(),
      } as BoardRow;
      storeMocks.rows.set(id, row);
      return { data: row, error: null };
    }

    return {
      data: storeMocks.rows.get(id) ?? null,
      error: null,
    };
  };

  const builder = {
    select: vi.fn((columns = "*") => {
      storeMocks.selectedColumns.push(columns);
      return builder;
    }),
    eq: vi.fn((column: string, value: string) => {
      state.filters[column] = value;
      return builder;
    }),
    insert: vi.fn((payload: Record<string, unknown>) => {
      state.action = "insert";
      state.payload = payload;
      return builder;
    }),
    update: vi.fn((payload: Record<string, unknown>) => {
      state.action = "update";
      state.payload = payload;
      return builder;
    }),
    maybeSingle: vi.fn(resolveMaybeSingle),
    single: vi.fn(resolveMaybeSingle),
    // name lookup: rows of the owner whose name starts with the pattern
    ilike: vi.fn(async (_column: string, pattern: string) => {
      const prefix = pattern.slice(0, -1).replace(/\\(.)/g, "$1");
      const data = [...storeMocks.rows.values()].filter(
        (row) =>
          row.owner_id === state.filters.owner_id &&
          row.name.toLowerCase().startsWith(prefix.toLowerCase()),
      );
      return { data, error: null };
    }),
    delete: vi.fn(() => builder),
    in: vi.fn(async (_column: string, ids: string[]) => {
      ids.forEach((id) => storeMocks.rows.delete(id));
      return { error: null };
    }),
  };

  return builder;
};

vi.mock("../data/supabase", () => ({
  supabase: {
    auth: {
      getSession: storeMocks.getSession,
      getUser: storeMocks.getUser,
    },
    from: vi.fn(() => createBoardBuilder()),
  },
}));

vi.mock("../errorMessages", () => ({
  translateErrorMessage: (message: string) => message,
}));

const createImageElement = (fileId: FileId) =>
  ({
    id: "image-element",
    type: "image",
    fileId,
    status: "saved",
    isDeleted: false,
    version: 1,
    versionNonce: 1,
    updated: 1,
  } as any);

const createFile = (id: FileId): BinaryFileData =>
  ({
    id,
    mimeType: "image/png",
    dataURL: `data:image/png;base64,${id}`,
    created: 1,
  } as BinaryFileData);

describe("DrawingsStore", () => {
  beforeEach(() => {
    storeMocks.rows.clear();
    storeMocks.insertPayloads.length = 0;
    storeMocks.updatePayloads.length = 0;
    storeMocks.selectedColumns.length = 0;
    storeMocks.getSession.mockResolvedValue({
      data: { session: { user: { id: "user-1" } } },
    });
    // the auth server is down (502): a save must not depend on it (RD-620)
    storeMocks.getUser.mockResolvedValue({
      data: { user: null },
      error: { status: 502 },
    });
  });

  it("saves with the local session while the auth server is down", async () => {
    const { DrawingsStore } = await import("../data/DrawingsStore");

    const record = await DrawingsStore.save({
      name: "Offline",
      elements: [],
      appState: {},
      thumbnail: null,
      collabLink: null,
      userId: "user-1",
    });

    expect(record.name).toBe("Offline");
    expect(storeMocks.getUser).not.toHaveBeenCalled();
  });

  it("persists only files referenced by image elements", async () => {
    const { DrawingsStore } = await import("../data/DrawingsStore");
    const fileId = "file-a" as FileId;
    const orphanFileId = "file-b" as FileId;
    const referencedFile = createFile(fileId);
    const orphanFile = createFile(orphanFileId);

    const record = await DrawingsStore.save({
      name: "Tablero con imagen",
      elements: [createImageElement(fileId)],
      files: {
        [fileId]: referencedFile,
        [orphanFileId]: orphanFile,
      },
      appState: { viewBackgroundColor: "#ffffff" },
      thumbnail: null,
      collabLink: null,
      userId: "user-1",
    });

    expect(storeMocks.insertPayloads[0].files).toEqual({
      [fileId]: referencedFile,
    });
    expect(record.files).toEqual({
      [fileId]: referencedFile,
    });
  });

  it("preserves existing files when a legacy save omits files", async () => {
    const { DrawingsStore } = await import("../data/DrawingsStore");
    const fileId = "file-a" as FileId;
    const existingFile = createFile(fileId);
    storeMocks.rows.set("board-1", {
      id: "board-1",
      owner_id: "user-1",
      name: "Original",
      elements: [createImageElement(fileId)],
      files: { [fileId]: existingFile },
      app_state: { viewBackgroundColor: "#ffffff" },
      thumbnail: null,
      collab_link: null,
      created_at: nowIso(),
      updated_at: nowIso(),
    });

    const record = await DrawingsStore.save(
      {
        name: "Actualizado",
        elements: [createImageElement(fileId)],
        appState: { viewBackgroundColor: "#ffffff" },
        thumbnail: null,
        collabLink: null,
        userId: "user-1",
      },
      "board-1",
    );

    expect(storeMocks.updatePayloads[0]).not.toHaveProperty("files");
    expect(record.files).toEqual({ [fileId]: existingFile });
  });

  it("doesn't download the images when the editor already has them", async () => {
    const { DrawingsStore } = await import("../data/DrawingsStore");
    const fileId = "file-a" as FileId;
    const file = createFile(fileId);
    const save = () =>
      DrawingsStore.save(
        {
          name: "Con GIF",
          elements: [createImageElement(fileId)],
          files: { [fileId]: file },
          appState: {},
          thumbnail: null,
          collabLink: null,
          userId: "user-1",
        },
        "board-1",
      );
    await save();
    const record = await save();

    expect(record.files).toEqual({ [fileId]: file });
    for (const columns of storeMocks.selectedColumns) {
      expect(columns).not.toMatch(/\*|files/);
    }
  });

  it("keeps stored files of images whose file is not in memory yet (RD-512)", async () => {
    const { DrawingsStore } = await import("../data/DrawingsStore");
    const loadedId = "file-a" as FileId;
    const pendingId = "file-b" as FileId;
    const removedId = "file-c" as FileId;
    const storedPending = createFile(pendingId);
    storeMocks.rows.set("board-1", {
      id: "board-1",
      owner_id: "user-1",
      name: "Original",
      elements: [
        createImageElement(loadedId),
        createImageElement(pendingId),
        createImageElement(removedId),
      ],
      files: {
        [loadedId]: createFile(loadedId),
        [pendingId]: storedPending,
        [removedId]: createFile(removedId),
      },
      app_state: { viewBackgroundColor: "#ffffff" },
      thumbnail: null,
      collab_link: null,
      created_at: nowIso(),
      updated_at: nowIso(),
    });
    const loadedNow = createFile(loadedId);

    const record = await DrawingsStore.save(
      {
        name: "Original",
        // the image with file-c was deleted from the board
        elements: [createImageElement(loadedId), createImageElement(pendingId)],
        // file-b hasn't finished downloading on this device
        files: { [loadedId]: loadedNow },
        appState: { viewBackgroundColor: "#ffffff" },
        thumbnail: null,
        collabLink: null,
        userId: "user-1",
      },
      "board-1",
    );

    expect(storeMocks.updatePayloads[0].files).toEqual({
      [loadedId]: loadedNow,
      [pendingId]: storedPending,
    });
    expect(record.files).toEqual({
      [loadedId]: loadedNow,
      [pendingId]: storedPending,
    });
  });

  it("keeps the files another device stored when the insert conflicts", async () => {
    const { DrawingsStore } = await import("../data/DrawingsStore");
    const fileId = "file-a" as FileId;
    const storedFile = createFile(fileId);
    storeMocks.concurrentRow = {
      id: "board-1",
      owner_id: "user-1",
      name: "Original",
      elements: [createImageElement(fileId)],
      files: { [fileId]: storedFile },
      app_state: {},
      thumbnail: null,
      collab_link: "#room=abc,key",
      created_at: nowIso(),
      updated_at: nowIso(),
    };

    const record = await DrawingsStore.save(
      {
        name: "Original",
        elements: [createImageElement(fileId)],
        files: {},
        appState: {},
        thumbnail: null,
        collabLink: null,
        userId: "user-1",
      },
      "board-1",
    );

    expect(record.files).toEqual({ [fileId]: storedFile });
    expect(record.collabLink).toBe("#room=abc,key");
  });

  it("keeps only the saved draft when stopping a room with stale linked boards", async () => {
    const { DrawingsStore } = await import("../data/DrawingsStore");
    for (const id of ["stale-1", "stale-2", "draft"]) {
      storeMocks.rows.set(id, {
        id,
        owner_id: "user-1",
        name: "Tablero de prueba",
        elements: [],
        app_state: {},
        thumbnail: null,
        collab_link: null,
        created_at: nowIso(),
        updated_at: nowIso(),
      });
    }
    // the draft isn't linked to the room yet, only the stale copies are
    vi.spyOn(DrawingsStore, "getIdsByRoom").mockResolvedValue([
      "stale-1",
      "stale-2",
    ]);

    const keptId = await DrawingsStore.normalizeAfterStoppingRoom(
      "room-1",
      "draft",
    );

    expect(keptId).toBe("draft");
    expect([...storeMocks.rows.keys()]).toEqual(["draft"]);
  });
  it("never repeats a board name of the same owner (RD-663)", async () => {
    const { DrawingsStore } = await import("../data/DrawingsStore");
    storeMocks.rows.set("a", {
      id: "a",
      owner_id: "user-1",
      name: "Sin título",
      elements: [],
      app_state: {},
      thumbnail: null,
      collab_link: null,
      created_at: nowIso(),
      updated_at: nowIso(),
    });
    storeMocks.rows.set("b", {
      id: "b",
      owner_id: "user-1",
      name: "sin título (2)",
      elements: [],
      app_state: {},
      thumbnail: null,
      collab_link: null,
      created_at: nowIso(),
      updated_at: nowIso(),
    });

    const save = (id?: string) =>
      DrawingsStore.save(
        {
          name: "Sin título",
          elements: [],
          appState: {},
          thumbnail: null,
          collabLink: null,
          userId: "user-1",
        },
        id,
      );

    const created = await save("c");
    expect(created.name).toBe("Sin título (3)");
    // later saves of the same board keep its name
    expect((await save("c")).name).toBe("Sin título (3)");
    expect((await save("a")).name).toBe("Sin título");

    // an autosave that doesn't know the name keeps the stored one
    const kept = await DrawingsStore.save(
      {
        name: null,
        elements: [],
        appState: {},
        thumbnail: null,
        collabLink: null,
        userId: "user-1",
      },
      "c",
    );
    expect(kept.name).toBe("Sin título (3)");
  });
});
