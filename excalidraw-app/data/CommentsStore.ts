import { translateErrorMessage } from "../errorMessages";

import { supabase } from "./supabase";

export type CommentTarget =
  | {
      kind: "board";
      id: string;
      name?: string | null;
    }
  | {
      kind: "shared";
      id: string;
      name?: string | null;
    };

export interface BoardComment {
  id: string;
  threadId: string;
  threadType: CommentTarget["kind"];
  userId: string;
  authorName: string;
  body: string;
  /** board elements the comment points at (RD-601) */
  elementIds: string[];
  /** when it was marked as resolved, null while open (RD-667) */
  resolvedAt: number | null;
  resolvedBy: string | null;
  resolvedByName: string | null;
  createdAt: number;
  updatedAt: number;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const rowToComment = (
  row: any,
  threadType: CommentTarget["kind"],
): BoardComment => ({
  id: row.id as string,
  threadId:
    threadType === "shared"
      ? (row.shared_board_id as string)
      : (row.board_id as string),
  threadType,
  userId: row.owner_id as string,
  authorName: (row.author_name ?? "Usuario") as string,
  body: row.body as string,
  elementIds: (row.element_ids ?? []) as string[],
  resolvedAt: row.resolved_at
    ? new Date(row.resolved_at as string).getTime()
    : null,
  resolvedBy: row.resolved_by ?? null,
  resolvedByName: row.resolved_by_name ?? null,
  createdAt: new Date(row.created_at as string).getTime(),
  updatedAt: new Date(row.updated_at as string).getTime(),
});

const getTableForTarget = (target: CommentTarget) => {
  return target.kind === "shared" ? "shared_board_comments" : "board_comments";
};

const getColumnForTarget = (target: CommentTarget) => {
  return target.kind === "shared" ? "shared_board_id" : "board_id";
};

const throwStoreError = (message: string): never => {
  throw new Error(translateErrorMessage(message));
};

export const CommentsStore = {
  async getAll(target: CommentTarget): Promise<BoardComment[]> {
    const { data, error } = await supabase
      .from(getTableForTarget(target))
      .select("*")
      .eq(getColumnForTarget(target), target.id)
      .order("created_at", { ascending: true });
    if (error) {
      throwStoreError(error.message);
    }
    return (data ?? []).map((row) => rowToComment(row, target.kind));
  },

  /** Comments by other people after `since` (RD-570 unread counter). */
  async countNewSince(
    target: CommentTarget,
    since: number,
    excludeUserId: string,
  ): Promise<number> {
    const { count, error } = await supabase
      .from(getTableForTarget(target))
      .select("id", { count: "exact", head: true })
      .eq(getColumnForTarget(target), target.id)
      .gt("created_at", new Date(since).toISOString())
      .neq("owner_id", excludeUserId);
    if (error) {
      throwStoreError(error.message);
    }
    return count ?? 0;
  },

  async add(params: {
    target: CommentTarget;
    body: string;
    authorName: string;
    elementIds?: string[];
  }): Promise<BoardComment> {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      throw new Error("Not authenticated");
    }

    const payload = {
      [getColumnForTarget(params.target)]: params.target.id,
      owner_id: user.id,
      author_name: params.authorName,
      body: params.body,
      element_ids: params.elementIds ?? [],
    };

    const { data, error } = await supabase
      .from(getTableForTarget(params.target))
      .insert(payload)
      .select()
      .single();
    if (error) {
      throwStoreError(error.message);
    }
    return rowToComment(data, params.target.kind);
  },

  /**
   * Copies a personal board's comments into the shared board created from it,
   * keeping author and dates, so starting a collaboration doesn't hide them
   * (RD-646). The personal board keeps its own copy. It runs in the database:
   * the board may hold other people's comments, which RLS won't let the
   * owner insert (RD-588).
   */
  async copyBoardToShared(
    boardId: string,
    sharedBoardId: string,
  ): Promise<void> {
    const { error } = await supabase.rpc(
      "copy_board_comments_to_shared_board",
      { p_board_id: boardId, p_shared_board_id: sharedBoardId },
    );
    if (error) {
      throwStoreError(error.message);
    }
  },

  /**
   * Copies the shared board's comments into the board the caller keeps, with
   * their authors, before the shared board (and its comments) is closed
   * (RD-588). Comments already there aren't copied twice.
   */
  async copySharedToBoard(
    sharedBoardId: string,
    boardId: string,
  ): Promise<void> {
    const { error } = await supabase.rpc(
      "copy_shared_board_comments_to_board",
      { p_shared_board_id: sharedBoardId, p_board_id: boardId },
    );
    if (error) {
      throwStoreError(error.message);
    }
  },

  async update(
    target: CommentTarget,
    id: string,
    body: string,
  ): Promise<BoardComment> {
    const { data, error } = await supabase
      .from(getTableForTarget(target))
      .update({ body })
      .eq("id", id)
      .select()
      .single();
    if (error) {
      throwStoreError(error.message);
    }
    return rowToComment(data, target.kind);
  },

  /** anyone on the board; the database checks it (RD-667) */
  async setResolved(
    target: CommentTarget,
    id: string,
    resolved: boolean,
  ): Promise<void> {
    const { error } = await supabase.rpc("set_comment_resolved", {
      p_comment_id: id,
      p_shared: target.kind === "shared",
      p_resolved: resolved,
    });
    if (error) {
      throwStoreError(error.message);
    }
  },

  async delete(target: CommentTarget, id: string): Promise<void> {
    const { error } = await supabase
      .from(getTableForTarget(target))
      .delete()
      .eq("id", id);
    if (error) {
      throwStoreError(error.message);
    }
  },
};
