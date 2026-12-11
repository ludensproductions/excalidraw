import { createStore, del, get, set } from "idb-keyval";

import type { ExcalidrawElement } from "@excalidraw/element/types";
import type { BinaryFiles } from "@excalidraw/excalidraw/types";

import type { DrawingRecord } from "./DrawingsStore";

/** Scene of a personal board that couldn't reach the server yet (RD-620).
 *  Kept on the device until a save goes through, also across tab closes. */
export type OfflineBoardChanges = {
  elements: readonly ExcalidrawElement[];
  files: BinaryFiles;
  appState: { viewBackgroundColor?: string };
  savedAt: number;
};

const store = createStore("offline-boards-db", "pending-changes");

export const OfflineBoardChangesStore = {
  get: (boardId: string) =>
    get<OfflineBoardChanges>(boardId, store).catch(() => undefined),
  set: (boardId: string, changes: OfflineBoardChanges) =>
    set(boardId, changes, store),
  delete: (boardId: string) => del(boardId, store).catch(() => {}),
};

/** The board as the user left it: the scene kept on the device wins over the
 *  server copy (decided with Yahir for RD-620, edits and deletions included). */
export const withOfflineChanges = async (
  record: DrawingRecord,
): Promise<DrawingRecord> => {
  const pending = await OfflineBoardChangesStore.get(record.id);
  if (!pending) {
    return record;
  }
  return {
    ...record,
    elements: pending.elements,
    files: { ...record.files, ...pending.files },
    appState: pending.appState,
  };
};

// 1 s, 2 s, 4 s… up to 10 s between retries, so the notice clears soon after
// the server is back (RD-620)
export const getRetryDelay = (attempt: number) =>
  Math.min(10_000, 1000 * 2 ** attempt);
