import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  useExcalidrawAPI,
  useExcalidrawStateValue,
  useI18n,
} from "@excalidraw/excalidraw";
import { getLanguage } from "@excalidraw/excalidraw/i18n";

import { activeBoardAtom, useAtomValue } from "../app-jotai";
import { appDialog } from "../appDialog";
import { getCurrentUser } from "../auth/authStore";
import {
  activeRoomLinkAtom,
  collabAPIAtom,
  commentsChangedAtAtom,
} from "../collab/Collab";
import { CommentsStore } from "../data/CommentsStore";
import { countReferencedElements } from "../data/commentReferences";
import { SharedBoardsStore } from "../data/SharedBoardsStore";
import { getCollaborationLinkData } from "../data";
import { markCommentsSeen } from "../hooks/useUnreadComments";

import "./CommentsPanel.scss";

import type { BoardComment, CommentTarget } from "../data/CommentsStore";
import type { SharedBoard } from "../data/SharedBoardsStore";

const formatDate = (ts: number): string => {
  const d = new Date(ts);
  // the language picked in the app, not the browser's (RD-599)
  return d.toLocaleString(getLanguage().code, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
};

const areCommentsEqual = (
  prev: readonly BoardComment[],
  next: readonly BoardComment[],
) => {
  if (prev.length !== next.length) {
    return false;
  }

  return prev.every((comment, index) => {
    const nextComment = next[index];
    return (
      comment.id === nextComment.id &&
      comment.body === nextComment.body &&
      comment.updatedAt === nextComment.updatedAt &&
      comment.resolvedAt === nextComment.resolvedAt
    );
  });
};

// Each member's current name on a shared board, by user id (RD-588)
type MemberNames = Record<string, string>;

const getMemberNames = (board: SharedBoard | null): MemberNames =>
  Object.fromEntries(
    (board?.members ?? []).map((member) => [member.userId, member.username]),
  );

/** Shared boards show the name each person currently uses on that board, so
 *  renaming yourself in "Colaboración en directo" updates your comments too. */
export const getCommentAuthorName = (
  comment: BoardComment,
  memberNames: MemberNames,
) => memberNames[comment.userId] || comment.authorName;

const getResolverName = (comment: BoardComment, memberNames: MemberNames) =>
  (comment.resolvedBy && memberNames[comment.resolvedBy]) ||
  comment.resolvedByName;

// grows the textarea with its content; CSS max-height caps it (RD-587)
const fitTextareaHeight = (el: HTMLTextAreaElement | null) => {
  if (!el) {
    return;
  }
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
};

export const CommentsPanel: React.FC = () => {
  const { t } = useI18n();
  const activeBoard = useAtomValue(activeBoardAtom);
  const activeRoomLink = useAtomValue(activeRoomLinkAtom);
  const collabAPI = useAtomValue(collabAPIAtom);
  const commentsChangedAt = useAtomValue(commentsChangedAtAtom);
  const currentUser = getCurrentUser();
  const [target, setTarget] = useState<CommentTarget | null>(null);
  // who moderates the comments: the board's owner (RD-667)
  const [boardOwnerId, setBoardOwnerId] = useState<string | null>(null);
  const [isResolvingTarget, setIsResolvingTarget] = useState(false);
  const [comments, setComments] = useState<BoardComment[]>([]);
  const [body, setBody] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingBody, setEditingBody] = useState("");
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [memberNames, setMemberNames] = useState<MemberNames>({});
  // elements the comment being written points at (RD-601)
  const [referencedIds, setReferencedIds] = useState<string[]>([]);
  const excalidrawAPI = useExcalidrawAPI();
  const selectedElementIds = useExcalidrawStateValue("selectedElementIds");
  const selectionIds = Object.keys(selectedElementIds ?? {});
  const roomRef = useRef<{ roomId: string; roomKey: string } | null>(null);

  useLayoutEffect(() => {
    fitTextareaHeight(inputRef.current);
  }, [body]);

  useEffect(() => {
    let isCancelled = false;

    const resolveTarget = async () => {
      const collabLinkData = getCollaborationLinkData(
        activeRoomLink || window.location.href,
      );

      roomRef.current = collabLinkData?.roomId ? collabLinkData : null;
      if (collabLinkData?.roomId) {
        setIsResolvingTarget(true);
        try {
          const sharedBoard = await SharedBoardsStore.getByRoom(
            collabLinkData.roomId,
            collabLinkData.roomKey,
          );

          if (!isCancelled) {
            setMemberNames(getMemberNames(sharedBoard));
            setBoardOwnerId(sharedBoard?.createdBy ?? null);
            setTarget(
              sharedBoard
                ? {
                    kind: "shared",
                    id: sharedBoard.id,
                    name: sharedBoard.name || activeBoard.name,
                  }
                : null,
            );
          }
        } finally {
          if (!isCancelled) {
            setIsResolvingTarget(false);
          }
        }
        return;
      }

      setIsResolvingTarget(false);
      setMemberNames({});
      // only its owner opens a personal board
      setBoardOwnerId(getCurrentUser()?.id ?? null);
      setTarget(
        activeBoard.id
          ? { kind: "board", id: activeBoard.id, name: activeBoard.name }
          : null,
      );
    };

    void resolveTarget();

    return () => {
      isCancelled = true;
    };
  }, [activeBoard.id, activeBoard.name, activeRoomLink]);

  const refresh = useCallback(
    async (opts?: { silent?: boolean; notifyOnError?: boolean }) => {
      if (!target) {
        setComments([]);
        return;
      }

      if (!opts?.silent) {
        setIsLoading(true);
      }
      try {
        const room = target.kind === "shared" ? roomRef.current : null;
        const [nextComments, board] = await Promise.all([
          CommentsStore.getAll(target),
          room ? SharedBoardsStore.getByRoom(room.roomId, room.roomKey) : null,
        ]);
        setComments((prev) =>
          areCommentsEqual(prev, nextComments) ? prev : nextComments,
        );
        if (room) {
          // names can change while the board is open
          const nextNames = getMemberNames(board);
          setMemberNames((prev) =>
            JSON.stringify(prev) === JSON.stringify(nextNames)
              ? prev
              : nextNames,
          );
        }
      } catch (err) {
        if (!opts?.silent) {
          console.error("Failed to load comments:", err);
        }
        if (opts?.notifyOnError) {
          void appDialog.toast({
            title: t("app.couldNotLoadComments"),
            icon: "error",
          });
        }
      } finally {
        if (!opts?.silent) {
          setIsLoading(false);
        }
      }
    },
    [target, t],
  );

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!target || target.kind !== "shared") {
      return;
    }

    const intervalId = window.setInterval(() => {
      void refresh({ silent: true });
    }, 2000);

    return () => {
      window.clearInterval(intervalId);
    };
  }, [refresh, target]);

  // another member said the comments changed: reload now (RD-570)
  useEffect(() => {
    if (commentsChangedAt && target?.kind === "shared") {
      void refresh({ silent: true });
    }
  }, [commentsChangedAt, refresh, target]);

  // only what the panel has actually shown counts as read: closing it before
  // a new comment arrived used to mark that comment read too, so its author
  // never got noticed (RD-570)
  useEffect(() => {
    if (target?.kind !== "shared" || !comments.length) {
      return;
    }
    // +1: the database keeps microseconds that the millisecond time drops
    const latest = Math.max(...comments.map((comment) => comment.createdAt));
    markCommentsSeen(target.id, latest + 1, { onlyForward: true });
  }, [comments, target]);

  const addComment = async () => {
    const trimmed = body.trim();
    if (!target || !trimmed || isSaving) {
      return;
    }

    setIsSaving(true);
    try {
      const comment = await CommentsStore.add({
        target,
        body: trimmed,
        elementIds: referencedIds,
        authorName:
          (target.kind === "shared" && collabAPI?.getUsername()) ||
          currentUser?.username ||
          t("app.user"),
      });
      setComments((prev) => [...prev, comment]);
      collabAPI?.notifyCommentsChanged();
      setBody("");
      setReferencedIds([]);
      inputRef.current?.focus();
    } catch (err) {
      console.error("Failed to add comment:", err);
      void appDialog.toast({
        title: t("app.couldNotComment"),
        icon: "error",
      });
    } finally {
      setIsSaving(false);
    }
  };

  const showReferencedElements = (elementIds: string[]) => {
    const elements = (excalidrawAPI?.getSceneElements() ?? []).filter(
      (element) => elementIds.includes(element.id),
    );
    if (!excalidrawAPI || !elements.length) {
      void appDialog.toast({
        title: t("app.referencedElementsMissing"),
        icon: "warning",
      });
      return;
    }
    excalidrawAPI.updateScene({
      appState: {
        selectedElementIds: Object.fromEntries(
          elements.map((element) => [element.id, true as const]),
        ),
      },
    });
    excalidrawAPI.scrollToContent(elements, {
      fitToViewport: true,
      viewportZoomFactor: 0.5,
      maxZoom: 1,
      animate: true,
    });
  };

  const startEdit = (comment: BoardComment) => {
    setEditingId(comment.id);
    setEditingBody(comment.body);
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditingBody("");
  };

  const commitEdit = async () => {
    const trimmed = editingBody.trim();
    if (!target || !editingId || !trimmed) {
      return;
    }

    try {
      const updated = await CommentsStore.update(target, editingId, trimmed);
      setComments((prev) =>
        prev.map((comment) => (comment.id === updated.id ? updated : comment)),
      );
      collabAPI?.notifyCommentsChanged();
      cancelEdit();
    } catch (err) {
      console.error("Failed to edit comment:", err);
      void appDialog.toast({
        title: t("app.couldNotEditComment"),
        icon: "error",
      });
    }
  };

  const setResolved = async (comment: BoardComment, resolved: boolean) => {
    if (!target) {
      return;
    }
    try {
      await CommentsStore.setResolved(target, comment.id, resolved);
      setComments((prev) =>
        prev.map((item) =>
          item.id === comment.id
            ? {
                ...item,
                resolvedAt: resolved ? Date.now() : null,
                resolvedBy: resolved ? currentUser?.id ?? null : null,
                resolvedByName: resolved ? currentUser?.username ?? null : null,
              }
            : item,
        ),
      );
      collabAPI?.notifyCommentsChanged();
    } catch (err) {
      console.error("Failed to resolve comment:", err);
      void appDialog.toast({
        title: t("app.couldNotResolveComment"),
        icon: "error",
      });
    }
  };

  const deleteComment = async (id: string) => {
    if (!target) {
      return;
    }

    const confirmed = await appDialog.confirm({
      title: t("app.deleteComment"),
      text: t("app.deleteCommentConfirm"),
      confirmButtonText: t("app.delete"),
      danger: true,
    });
    if (!confirmed) {
      return;
    }
    try {
      await CommentsStore.delete(target, id);
      setComments((prev) => prev.filter((comment) => comment.id !== id));
      collabAPI?.notifyCommentsChanged();
      void appDialog.toast({ title: t("app.commentDeletedSuccessfully") });
    } catch (err) {
      console.error("Failed to delete comment:", err);
      void appDialog.toast({
        title: t("app.couldNotDeleteComment"),
        icon: "error",
      });
    }
  };

  if (isResolvingTarget) {
    return (
      <div className="comments-panel comments-panel--empty-state">
        <div className="comments-panel__empty">
          {t("app.preparingComments")}
        </div>
      </div>
    );
  }

  if (!target) {
    return (
      <div className="comments-panel comments-panel--empty-state">
        <div className="comments-panel__empty">{t("app.saveToComment")}</div>
      </div>
    );
  }

  return (
    <div className="comments-panel">
      <div className="comments-panel__header">
        <div>
          <div className="comments-panel__title">{t("app.comments")}</div>
          {target.name && (
            <div className="comments-panel__subtitle">{target.name}</div>
          )}
        </div>
        <button
          className="comments-panel__refresh"
          onClick={() => void refresh({ notifyOnError: true })}
        >
          {t("app.refresh")}
        </button>
      </div>

      <div className="comments-panel__composer">
        <textarea
          ref={inputRef}
          className="comments-panel__textarea"
          value={body}
          onChange={(event) => setBody(event.target.value)}
          placeholder={t("app.writeComment")}
          rows={3}
          onKeyDown={(event) => {
            if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
              void addComment();
            }
          }}
        />
        {referencedIds.length > 0 && (
          <div className="comments-panel__reference comments-panel__reference--pending">
            <span>
              {t("app.referencedElementsCount", {
                count: countReferencedElements(
                  referencedIds,
                  excalidrawAPI?.getSceneElementsIncludingDeleted() ?? [],
                ),
              })}
            </span>
            <button
              className="comments-panel__reference-remove"
              title={t("app.removeReference")}
              aria-label={t("app.removeReference")}
              onClick={() => setReferencedIds([])}
            >
              ×
            </button>
          </div>
        )}
        <div className="comments-panel__composer-actions">
          <button
            className="comments-panel__action comments-panel__reference-add"
            disabled={!selectionIds.length}
            title={
              selectionIds.length ? undefined : t("app.referenceSelectionHint")
            }
            onClick={() => setReferencedIds(selectionIds)}
          >
            {t("app.referenceSelection")}
          </button>
          <button
            className="comments-panel__send"
            disabled={!body.trim() || isSaving}
            onClick={() => void addComment()}
          >
            {isSaving ? t("app.sending") : t("app.comment")}
          </button>
        </div>
      </div>

      <div className="comments-panel__list">
        {isLoading ? (
          <div className="comments-panel__empty">
            {t("app.loadingComments")}
          </div>
        ) : comments.length === 0 ? (
          <div className="comments-panel__empty">{t("app.noComments")}</div>
        ) : (
          comments.map((comment) => {
            const isOwn = comment.userId === currentUser?.id;
            // everyone on the board resolves; only the author and the board
            // owner, as moderator, delete (RD-667)
            const canDelete =
              isOwn || (!!currentUser && currentUser.id === boardOwnerId);
            const isEditing = editingId === comment.id;
            const isResolved = comment.resolvedAt !== null;
            const resolverName = getResolverName(comment, memberNames);

            return (
              <div
                key={comment.id}
                className={`comments-panel__item${
                  isResolved ? " comments-panel__item--resolved" : ""
                }`}
              >
                <div className="comments-panel__meta">
                  <span className="comments-panel__author">
                    {getCommentAuthorName(comment, memberNames)}
                    {isResolved && (
                      <span
                        className="comments-panel__resolved-badge"
                        title={
                          resolverName
                            ? t("app.resolvedBy", { name: resolverName })
                            : undefined
                        }
                      >
                        {t("app.resolved")}
                      </span>
                    )}
                  </span>
                  <span className="comments-panel__date">
                    {formatDate(comment.updatedAt)}
                  </span>
                </div>
                {isEditing ? (
                  <>
                    <textarea
                      className="comments-panel__textarea comments-panel__textarea--edit"
                      value={editingBody}
                      rows={3}
                      ref={fitTextareaHeight}
                      onChange={(event) => {
                        setEditingBody(event.target.value);
                        fitTextareaHeight(event.target);
                      }}
                    />
                    <div className="comments-panel__actions">
                      <button
                        className="comments-panel__action"
                        disabled={!editingBody.trim()}
                        onClick={() => void commitEdit()}
                      >
                        {t("app.save")}
                      </button>
                      <button
                        className="comments-panel__action"
                        onClick={cancelEdit}
                      >
                        {t("app.cancel")}
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="comments-panel__body">{comment.body}</div>
                    {comment.elementIds.length > 0 && (
                      <button
                        className="comments-panel__reference"
                        onClick={() =>
                          showReferencedElements(comment.elementIds)
                        }
                      >
                        {t("app.showReferencedElements", {
                          count: countReferencedElements(
                            comment.elementIds,
                            excalidrawAPI?.getSceneElementsIncludingDeleted() ??
                              [],
                          ),
                        })}
                      </button>
                    )}
                    {currentUser && (
                      <div className="comments-panel__actions">
                        <button
                          className="comments-panel__action"
                          onClick={() => void setResolved(comment, !isResolved)}
                        >
                          {isResolved ? t("app.reopen") : t("app.resolve")}
                        </button>
                        {isOwn && (
                          <button
                            className="comments-panel__action"
                            onClick={() => startEdit(comment)}
                          >
                            {t("app.edit")}
                          </button>
                        )}
                        {canDelete && (
                          <button
                            className="comments-panel__action comments-panel__action--danger"
                            onClick={() => void deleteComment(comment.id)}
                          >
                            {t("app.delete")}
                          </button>
                        )}
                      </div>
                    )}
                  </>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
