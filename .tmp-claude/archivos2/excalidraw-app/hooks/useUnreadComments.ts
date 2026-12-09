import { useEffect } from "react";

import { atom, useAtomValue, useSetAtom } from "../app-jotai";
import { getCurrentUser } from "../auth/authStore";
import { activeRoomLinkAtom, commentsChangedAtAtom } from "../collab/Collab";
import { getCollaborationLinkData } from "../data";
import { CommentsStore } from "../data/CommentsStore";
import { SharedBoardsStore } from "../data/SharedBoardsStore";

// RD-570: count of comments other people left on the shared board since this
// user last had the comments panel open
export const unreadCommentsAtom = atom(0);

const POLL_MS = 5_000;
const SEEN_KEY = "excalidraw-comments-seen";

const getSeen = (boardId: string): number | undefined => {
  try {
    return JSON.parse(localStorage.getItem(SEEN_KEY) ?? "{}")[boardId];
  } catch {
    return undefined;
  }
};

export const markCommentsSeen = (
  boardId: string,
  at = Date.now(),
  opts?: { onlyForward?: boolean },
) => {
  try {
    const seen = JSON.parse(localStorage.getItem(SEEN_KEY) ?? "{}");
    if (opts?.onlyForward && typeof seen[boardId] === "number") {
      if (seen[boardId] >= at) {
        return;
      }
    }
    seen[boardId] = at;
    localStorage.setItem(SEEN_KEY, JSON.stringify(seen));
  } catch {
    // storage full/blocked: the counter just starts over next time
  }
};

export const formatUnreadCount = (count: number) =>
  count > 9 ? "9+" : String(count);

/** Polls the unread count while on a shared board; `isPanelOpen` resets it. */
export const useUnreadComments = (isPanelOpen: boolean) => {
  const activeRoomLink = useAtomValue(activeRoomLinkAtom);
  // another member just commented: check now, not at the next poll
  const commentsChangedAt = useAtomValue(commentsChangedAtAtom);
  const setUnread = useSetAtom(unreadCommentsAtom);

  useEffect(() => {
    const room = getCollaborationLinkData(activeRoomLink);
    const userId = getCurrentUser()?.id;
    if (!room || !userId) {
      setUnread(0);
      return;
    }

    let boardId: string | null = null;
    let cancelled = false;

    const check = async () => {
      if (!boardId) {
        boardId =
          (await SharedBoardsStore.getByRoom(room.roomId, room.roomKey))?.id ??
          null;
      }
      if (!boardId || cancelled) {
        return;
      }
      const seen = getSeen(boardId);
      if (seen === undefined) {
        // first visit counts from now, not the whole history
        markCommentsSeen(boardId);
        setUnread(0);
        return;
      }
      if (isPanelOpen) {
        // the panel marks as read the comments it shows (RD-570)
        setUnread(0);
        return;
      }
      const count = await CommentsStore.countNewSince(
        { kind: "shared", id: boardId },
        seen,
        userId,
      );
      if (!cancelled) {
        setUnread(count);
      }
    };

    const run = () => {
      check().catch((error) =>
        console.warn("Failed to check new comments:", error),
      );
    };
    run();
    const intervalId = window.setInterval(run, POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [activeRoomLink, isPanelOpen, setUnread, commentsChangedAt]);
};
