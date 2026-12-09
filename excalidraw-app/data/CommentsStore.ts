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
   * (RD-646). The personal board keeps its own copy.
   */
  async copyBoardToShared(
    boardId: string,
    sharedBoardId: string,
  ): Promise<void> {
    const { data, error } = await supabase
      .from("board_comments")
      .select("*")
      .eq("board_id", boardId)
      .order("created_at", { ascending: true });
    if (error) {
      throwStoreError(error.message);
    }
    if (!data?.length) {
      return;
    }

    const { error: insertError } = await supabase
      .from("shared_board_comments")
      .insert(
        data.map((row) => ({
          shared_board_id: sharedBoardId,
          owner_id: row.owner_id,
          author_name: row.author_name,
          body: row.body,
          element_ids: row.element_ids ?? [],
          created_at: row.created_at,
          updated_at: row.updated_at,
        })),
      );
    if (insertError) {
      throwStoreError(insertError.message);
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
