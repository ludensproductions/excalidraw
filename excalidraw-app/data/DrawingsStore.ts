import { isInitializedImageElement } from "@excalidraw/element";
import { t } from "@excalidraw/excalidraw/i18n";

import type { ExcalidrawElement } from "@excalidraw/element/types";
import type { BinaryFiles } from "@excalidraw/excalidraw/types";

import { translateErrorMessage } from "../errorMessages";

import { supabase } from "./supabase";

const INSERT_DEDUP_WINDOW_MS = 10_000;
const BOARD_LIST_COLUMNS =
  "id,name,owner_id,elements,app_state,thumbnail,created_at,updated_at,collab_link";
const pendingInsertByKey = new Map<string, Promise<DrawingRecord>>();
const recentInsertByKey = new Map<string, { id: string; ts: number }>();

const throwStoreError = (message: string): never => {
  throw new Error(translateErrorMessage(message));
};

export interface DrawingRecord {
  id: string;
  name: string;
  userId?: string;
  elements: readonly ExcalidrawElement[];
  files: BinaryFiles;
  appState: {
    viewBackgroundColor?: string;
  };
  thumbnail: string | null;
  createdAt: number;
  updatedAt: number;
  collabLink: string | null;
}

export type SaveDrawingRecordData = Omit<
  DrawingRecord,
  "id" | "createdAt" | "updatedAt" | "files" | "name"
> & {
  // null: the caller doesn't know the name (an autosave of a board opened
  // from a link), keep the stored one instead of overwriting it (RD-663)
  name: string | null;
  files?: BinaryFiles;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function rowToRecord(row: any): DrawingRecord {
  return {
    id: row.id as string,
    name: row.name as string,
    userId: row.owner_id as string,
    elements: (row.elements ?? []) as readonly ExcalidrawElement[],
    files: (row.files ?? {}) as BinaryFiles,
    appState: (row.app_state ?? {}) as { viewBackgroundColor?: string },
    thumbnail: (row.thumbnail ?? null) as string | null,
    createdAt: new Date(row.created_at as string).getTime(),
    updatedAt: new Date(row.updated_at as string).getTime(),
    collabLink: (row.collab_link ?? null) as string | null,
  };
}

const getReferencedFiles = (
  elements: readonly ExcalidrawElement[],
  files: BinaryFiles,
): BinaryFiles => {
  const referencedFiles: BinaryFiles = {};

  for (const element of elements) {
    if (isInitializedImageElement(element) && files[element.fileId]) {
      referencedFiles[element.fileId] = files[element.fileId];
    }
  }

  return referencedFiles;
};

const toInsertDedupKey = (
  userId: string,
  data: SaveDrawingRecordData,
): string => {
  const elementsFingerprint = data.elements
    .map(
      (el) =>
        `${el.id}:${el.version}:${el.versionNonce}:${el.updated}:${
          el.isDeleted ? 1 : 0
        }`,
    )
    .join("|");
  const filesFingerprint = data.files
    ? Object.entries(getReferencedFiles(data.elements, data.files))
        .map(
          ([id, file]) =>
            `${id}:${file.id}:${file.version ?? 1}:${file.mimeType}:${
              file.created ?? ""
            }`,
        )
        .join("|")
    : "";
  return [
    userId,
    data.name,
    data.appState.viewBackgroundColor ?? "",
    data.collabLink ?? "",
    elementsFingerprint,
    filesFingerprint,
  ].join("::");
};

export const DrawingsStore = {
  async getAll(): Promise<DrawingRecord[]> {
    const { data, error } = await supabase
      .from("boards")
      .select(BOARD_LIST_COLUMNS)
      .order("updated_at", { ascending: false });
    if (error) {
      throwStoreError(error.message);
    }
    return (data ?? []).map(rowToRecord);
  },

  async getAllForUser(_userId: string): Promise<DrawingRecord[]> {
    // RLS guarantees only the authenticated user's rows are returned.
    const { data, error } = await supabase
      .from("boards")
      .select(BOARD_LIST_COLUMNS)
      .order("updated_at", { ascending: false });
    if (error) {
      throwStoreError(error.message);
    }
    return (data ?? []).map(rowToRecord);
  },

  async get(id: string): Promise<DrawingRecord | undefined> {
    const { data, error } = await supabase
      .from("boards")
      .select("*")
      .eq("id", id)
      .maybeSingle();
    if (error) {
      throwStoreError(error.message);
    }
    return data ? rowToRecord(data) : undefined;
  },

  async save(
    data: SaveDrawingRecordData,
    existingId?: string,
  ): Promise<DrawingRecord> {
    // the local session, not getUser(): a save must not depend on a round
    // trip to the auth server, which can be down while the database answers
    // (RD-620: the board stayed "Reconectando…" while /auth/v1/user gave 502).
    // RLS checks the JWT on every write anyway.
    const user = (await supabase.auth.getSession()).data.session?.user;
    if (!user) {
      throw new Error("Not authenticated");
    }

    const hasFiles = data.files !== undefined;
    const referencedFiles = hasFiles
      ? getReferencedFiles(data.elements, data.files ?? {})
      : undefined;

    // board files are base64 images inside the row (several MB with GIFs):
    // only download them when the caller doesn't have them all
    const needsStoredFiles =
      !referencedFiles ||
      data.elements.some(
        (element) =>
          isInitializedImageElement(element) &&
          !referencedFiles[element.fileId],
      );
    const returnedColumns = hasFiles ? BOARD_LIST_COLUMNS : "*";

    const payload = {
      name: data.name,
      elements: data.elements,
      app_state: data.appState,
      thumbnail: data.thumbnail,
      ...(hasFiles ? { files: referencedFiles } : {}),
    };

    const upsertById = async (
      id: string,
      isRetry = false,
    ): Promise<DrawingRecord> => {
      const { data: existing, error: existingError } = await supabase
        .from("boards")
        .select<
          string,
          {
            name: string;
            collab_link: string | null;
            files?: BinaryFiles | null;
          }
        >(needsStoredFiles ? "name,collab_link,files" : "name,collab_link")
        .eq("id", id)
        .maybeSingle();
      if (existingError) {
        throwStoreError(existingError.message);
      }
      const collabLink = data.collabLink ?? existing?.collab_link ?? null;
      // boards made or renamed without asking (drafts, copies, "Sin título")
      // must not repeat a name either (RD-663)
      const name = data.name ?? existing?.name ?? t("labels.untitled");
      payload.name =
        existing?.name === name
          ? name
          : await this.getAvailableName(name, user.id, id);

      // an image still on the board whose file isn't in memory yet (still
      // downloading, slow network on mobile) keeps the stored file instead
      // of being dropped from the record (RD-512)
      const mergedFiles =
        referencedFiles && existing
          ? {
              ...getReferencedFiles(data.elements, existing.files ?? {}),
              ...referencedFiles,
            }
          : referencedFiles;

      const { data: updatedRow, error: updateError } = await supabase
        .from("boards")
        .update({
          ...payload,
          ...(mergedFiles ? { files: mergedFiles } : {}),
          collab_link: collabLink,
        })
        .eq("id", id)
        .select<string, Record<string, unknown>>(returnedColumns)
        .maybeSingle();
      if (updateError) {
        throwStoreError(updateError.message);
      }
      if (updatedRow) {
        return rowToRecord(
          mergedFiles ? { ...updatedRow, files: mergedFiles } : updatedRow,
        );
      }

      const { data: insertedRow, error: insertError } = await supabase
        .from("boards")
        .insert({
          id,
          owner_id: user.id,
          ...payload,
          collab_link: collabLink,
          files: referencedFiles ?? {},
        })
        .select<string, Record<string, unknown>>(returnedColumns)
        .maybeSingle();

      if (insertError) {
        // Another concurrent writer may have inserted the same id.
        if (insertError.code === "23505" && !isRetry) {
          return upsertById(id, true);
        }
        throwStoreError(insertError.message);
      }
      if (!insertedRow) {
        throw new Error(t("app.couldNotSaveBoard"));
      }
      return rowToRecord({ ...insertedRow, files: referencedFiles ?? {} });
    };

    if (existingId) {
      return upsertById(existingId);
    }

    const dedupKey = toInsertDedupKey(user.id, data);
    const now = Date.now();

    const pendingInsert = pendingInsertByKey.get(dedupKey);
    if (pendingInsert) {
      const created = await pendingInsert;
      return upsertById(created.id);
    }

    const recentInsert = recentInsertByKey.get(dedupKey);
    if (recentInsert && now - recentInsert.ts < INSERT_DEDUP_WINDOW_MS) {
      return upsertById(recentInsert.id);
    }

    const insertPromise = upsertById(crypto.randomUUID());

    pendingInsertByKey.set(dedupKey, insertPromise);
    try {
      const record = await insertPromise;
      recentInsertByKey.set(dedupKey, { id: record.id, ts: Date.now() });
      return record;
    } finally {
      pendingInsertByKey.delete(dedupKey);
    }
  },

  async setCollabLink(id: string, link: string | null): Promise<void> {
    const { error } = await supabase
      .from("boards")
      .update({ collab_link: link })
      .eq("id", id);
    if (error) {
      throwStoreError(error.message);
    }
  },

  async getIdsByRoom(roomId: string): Promise<string[]> {
    const { data, error } = await supabase
      .from("boards")
      .select("id, updated_at")
      .like("collab_link", `%#room=${roomId},%`)
      .order("updated_at", { ascending: false });
    if (error) {
      throwStoreError(error.message);
    }
    return ((data ?? []) as Array<{ id: string }>).map((row) => row.id);
  },

  async normalizeAfterStoppingRoom(
    roomId: string,
    preferredBoardId?: string | null,
  ): Promise<string | null> {
    const linkedIds = await this.getIdsByRoom(roomId);
    if (linkedIds.length === 0) {
      return preferredBoardId ?? null;
    }

    // the preferred board (the one the editor just saved) always wins, even
    // when it isn't linked to the room yet: any other linked board is a stale
    // copy of the same session and would show up as a duplicate
    const keepId = preferredBoardId ?? linkedIds[0];
    const duplicateIds = linkedIds.filter((id) => id !== keepId);

    if (duplicateIds.length) {
      const { error: deleteError } = await supabase
        .from("boards")
        .delete()
        .in("id", duplicateIds);
      if (deleteError) {
        throwStoreError(deleteError.message);
      }
    }

    const { error: clearError } = await supabase
      .from("boards")
      .update({ collab_link: null })
      .eq("id", keepId);
    if (clearError) {
      throwStoreError(clearError.message);
    }

    return keepId;
  },

  async delete(id: string): Promise<void> {
    const { error } = await supabase.from("boards").delete().eq("id", id);
    if (error) {
      throwStoreError(error.message);
    }
  },

  async rename(id: string, name: string): Promise<void> {
    const { error } = await supabase
      .from("boards")
      .update({ name })
      .eq("id", id);
    if (error) {
      throwStoreError(error.message);
    }
  },

  async findIdByName(name: string): Promise<string | undefined> {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return undefined;
    }

    const { data, error } = await supabase
      .from("boards")
      .select("id")
      .ilike("name", name.trim())
      .limit(1);

    if (error) {
      throwStoreError(error.message);
    }

    return data?.[0]?.id;
  },

  // "name", or "name (2)", "name (3)"… if the owner already has that name
  // ponytail: check-then-write, two tabs saving at the same instant can still
  // collide; a unique index on (owner_id, lower(name)) if that ever matters
  async getAvailableName(
    name: string,
    ownerId: string,
    excludeId?: string,
  ): Promise<string> {
    const base = name.trim();
    const { data, error } = await supabase
      .from("boards")
      .select("id,name")
      .eq("owner_id", ownerId)
      .ilike("name", `${base.replace(/[\\%_]/g, "\\$&")}%`);
    if (error) {
      throwStoreError(error.message);
    }
    const taken = new Set(
      ((data ?? []) as Array<{ id: string; name: string }>)
        .filter((row) => row.id !== excludeId)
        .map((row) => row.name.trim().toLowerCase()),
    );
    let candidate = base;
    for (let n = 2; taken.has(candidate.toLowerCase()); n++) {
      candidate = `${base} (${n})`;
    }
    return candidate;
  },

  async isNameTaken(name: string, excludeId?: string): Promise<boolean> {
    const id = await this.findIdByName(name);
    return !!id && id !== excludeId;
  },
};
