import React, {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";

import { THEME, exportToBlob } from "@excalidraw/excalidraw";
import { getLanguage, t } from "@excalidraw/excalidraw/i18n";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import {
  faArrowDownAZ,
  faArrowDownWideShort,
  faArrowDownZA,
  faArrowUpWideShort,
  faArrowsRotate,
  faMagnifyingGlass,
  faMoon,
  faPenToSquare,
  faLanguage,
  faRightFromBracket,
  faShareNodes,
  faSun,
  faTableCellsLarge,
  faTrashCan,
  faUser,
  faUserPen,
  faUsersGear,
} from "@fortawesome/free-solid-svg-icons";
import {
  getNonDeletedElements,
  isInitializedImageElement,
} from "@excalidraw/element";

import type { FileId } from "@excalidraw/element/types";

import type { BinaryFiles } from "@excalidraw/excalidraw/types";

import { activeBoardAtom, appJotaiStore } from "../app-jotai";
import { appDialog } from "../appDialog";
import { FIREBASE_STORAGE_PREFIXES } from "../app_constants";
import {
  AUTH_FIELD_LIMITS,
  MAX_FIELD_LENGTH,
  normalizeUsername,
  validateUsername,
} from "../auth/authValidation";
import { getCollaborationLinkData } from "../data";
import { CommentsStore } from "../data/CommentsStore";
import { DrawingsStore } from "../data/DrawingsStore";
import { MemberAvatarsStore } from "../data/MemberAvatarsStore";
import { SharedBoardsStore } from "../data/SharedBoardsStore";
import {
  UserManagementStore,
  type ManagedUserProfile,
  type UserRole,
  type UserStatus,
} from "../data/UserManagementStore";
import { loadFilesFromFirebase, loadFromFirebase } from "../data/firebase";
import { getErrorMessage } from "../errorMessages";
import { formatUnreadCount } from "../hooks/useUnreadComments";
import { useHandleAppTheme } from "../useHandleAppTheme";

import { PageLanguageSelect } from "../app-language/LanguageList";

import { ProfileDialog } from "./ProfileDialog";
import { UserManagementPanel } from "./UserManagementPanel";

import "./Dashboard.scss";

import type { AuthUser } from "../auth/authStore";
import type { DrawingRecord } from "../data/DrawingsStore";
import type { SharedBoard } from "../data/SharedBoardsStore";

// `edited` labels the date as the board's last edit (RD-611)
export const formatDate = (ts: number, edited = false): string => {
  const diff = Date.now() - ts;
  if (diff < 60_000) {
    return t(edited ? "app.editedJustNow" : "app.justNow");
  }
  if (diff < 3_600_000) {
    const count = Math.floor(diff / 60_000);
    return t(edited ? "app.editedMinutesAgo" : "app.minutesAgo", { count });
  }
  if (diff < 86_400_000) {
    const count = Math.floor(diff / 3_600_000);
    return t(edited ? "app.editedHoursAgo" : "app.hoursAgo", { count });
  }
  // always with the year, in the app's language: "14 oct 2026"
  const date = new Date(ts).toLocaleDateString(getLanguage().code, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
  return edited ? t("app.editedOn", { date }) : date;
};

const PencilIcon = () => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.5}
    strokeLinecap="round"
    strokeLinejoin="round"
    style={{ width: "3rem", height: "3rem" }}
  >
    <path d="M12 20h9" />
    <path d="M16.5 3.5a2.121 2.121 0 013 3L7 19l-4 1 1-4L16.5 3.5z" />
  </svg>
);

const loadSharedBoardFiles = async (
  board: SharedBoard,
  elements: DrawingRecord["elements"],
): Promise<BinaryFiles> => {
  const fileIds = elements.reduce((acc, element) => {
    if (isInitializedImageElement(element)) {
      acc.push(element.fileId);
    }
    return acc;
  }, [] as FileId[]);

  if (!fileIds.length) {
    return {};
  }

  const { loadedFiles } = await loadFilesFromFirebase(
    `${FIREBASE_STORAGE_PREFIXES.collabFiles}/${board.roomId}`,
    board.roomKey,
    fileIds,
  );

  return Object.fromEntries(
    loadedFiles.map((file) => [file.id, file]),
  ) as BinaryFiles;
};

const blobToDataURL = async (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });

// shared_boards.updated_at doesn't change when the scene is edited (the scene
// lives in collab_rooms), so previews are keyed by room and regenerated on
// every board-list fetch instead
const getSharedBoardPreviewKey = (board: SharedBoard): string => board.roomId;

const createDashboardThumbnail = async (
  elements: DrawingRecord["elements"],
  files: BinaryFiles,
  viewBackgroundColor = "#ffffff",
): Promise<string | null> => {
  // room scenes keep recently deleted elements (isDeleted) so deletions sync
  // between peers; the exporter doesn't filter them, so drop them here
  const visibleElements = getNonDeletedElements(elements);
  if (!visibleElements.length) {
    return null;
  }

  const blob = await exportToBlob({
    elements: visibleElements,
    appState: { viewBackgroundColor, exportBackground: true },
    files,
    maxWidthOrHeight: 200,
  });

  return blobToDataURL(blob);
};

const createSharedBoardThumbnail = async (
  board: SharedBoard,
): Promise<string | null> => {
  const elements = await loadFromFirebase(board.roomId, board.roomKey, null);
  const visibleElements = getNonDeletedElements(elements ?? []);

  if (!visibleElements.length) {
    return null;
  }

  const files = await loadSharedBoardFiles(board, visibleElements);
  return createDashboardThumbnail(visibleElements, files);
};

interface BoardCardProps {
  board: DrawingRecord;
  onOpen: (board: DrawingRecord) => void | Promise<void>;
  onDelete: (id: string, e: React.MouseEvent) => void;
  onRename: (id: string, newName: string) => Promise<void>;
}

const BoardCard: React.FC<BoardCardProps> = ({
  board,
  onOpen,
  onDelete,
  onRename,
}) => {
  // same modal as "Renombrar tablero" in the editor menu
  const startRename = async (e: React.MouseEvent) => {
    e.stopPropagation();
    const nextName = await appDialog.promptText({
      title: t("app.renameBoard"),
      label: t("app.newName"),
      initialValue: board.name,
      confirmButtonText: t("app.rename"),
      requiredMessage: t("app.enterBoardName"),
    });
    if (nextName && nextName !== board.name) {
      await onRename(board.id, nextName);
    }
  };

  return (
    <div className="dashboard__card" onClick={() => void onOpen(board)}>
      <div className="dashboard__card-thumb">
        {board.thumbnail ? (
          <img src={board.thumbnail} alt={board.name} />
        ) : (
          <div className="dashboard__card-thumb-placeholder">
            <PencilIcon />
          </div>
        )}
      </div>
      <div className="dashboard__card-info">
        <span
          className="dashboard__card-name"
          title={board.name}
          onDoubleClick={startRename}
        >
          {board.name}
        </span>
        <span className="dashboard__card-date">
          {formatDate(board.updatedAt, true)}
        </span>
      </div>
      <div className="dashboard__card-actions">
        <button
          className="dashboard__card-action dashboard__card-rename"
          title={t("app.renameBoard")}
          aria-label={t("app.renameBoard")}
          onClick={startRename}
        >
          <FontAwesomeIcon icon={faPenToSquare} />
        </button>
        <button
          className="dashboard__card-action dashboard__card-delete"
          title={t("app.deleteBoard")}
          aria-label={t("app.deleteBoard")}
          onClick={(e) => onDelete(board.id, e)}
        >
          <FontAwesomeIcon icon={faTrashCan} />
        </button>
      </div>
    </div>
  );
};

interface SharedBoardCardProps {
  board: SharedBoard;
  currentUserId: string;
  currentUserAvatar: string | null;
  thumbnail: string | null;
  onJoin: (board: SharedBoard) => void;
  onLeave: (board: SharedBoard) => void;
  onDelete: (board: SharedBoard) => void;
  onRename: (board: SharedBoard) => void;
}

const SharedBoardCard: React.FC<SharedBoardCardProps> = ({
  board,
  currentUserId,
  currentUserAvatar,
  thumbnail,
  onJoin,
  onLeave,
  onDelete,
  onRename,
}) => {
  const isOwner = board.createdBy === currentUserId;
  const maxAvatars = 4;
  const otherMembers = board.members.filter(
    (member) => member.userId !== currentUserId,
  );
  // the current user goes first, like in the names next to the avatars
  const sortedMembers = [
    ...board.members.filter((member) => member.userId === currentUserId),
    ...otherMembers,
  ];
  const visibleMembers = sortedMembers.slice(0, maxAvatars);
  const overflow = sortedMembers.length - visibleMembers.length;
  const memberNames = [
    t("app.you"),
    ...otherMembers.map((member) => member.username),
  ];
  const membersLabel = memberNames.join(", ");

  return (
    <div className="dashboard__shared-card" onClick={() => onJoin(board)}>
      <div className="dashboard__shared-card-thumb">
        {thumbnail ? (
          <img src={thumbnail} alt={board.name} />
        ) : (
          <div className="dashboard__shared-card-thumb-placeholder">
            <PencilIcon />
          </div>
        )}
      </div>
      {isOwner && (
        <div className="dashboard__shared-card-actions">
          <button
            className="dashboard__card-action dashboard__card-rename"
            title={t("app.renameBoard")}
            aria-label={t("app.renameBoard")}
            onClick={(e) => {
              e.stopPropagation();
              onRename(board);
            }}
          >
            <FontAwesomeIcon icon={faPenToSquare} />
          </button>
          <button
            className="dashboard__card-action dashboard__card-delete"
            title={t("app.deleteBoard")}
            aria-label={t("app.deleteBoard")}
            onClick={(e) => {
              e.stopPropagation();
              onDelete(board);
            }}
          >
            <FontAwesomeIcon icon={faTrashCan} />
          </button>
        </div>
      )}
      <div className="dashboard__shared-card-content">
        <div className="dashboard__shared-card-header">
          <span className="dashboard__shared-card-name" title={board.name}>
            {board.name}
          </span>
          {isOwner && (
            <span className="dashboard__shared-card-owner-badge">
              {t("app.yours")}
            </span>
          )}
        </div>

        <div
          className="dashboard__shared-card-members"
          aria-label={membersLabel}
        >
          {visibleMembers.map((member) => {
            const avatar =
              member.userId === currentUserId
                ? currentUserAvatar
                : MemberAvatarsStore.get(member.userId);
            return (
              <span
                key={member.userId}
                className="dashboard__shared-card-avatar"
                title={member.username}
              >
                {avatar ? (
                  <img src={avatar} alt="" />
                ) : (
                  member.username.trim().charAt(0).toUpperCase() || "?"
                )}
              </span>
            );
          })}
          {overflow > 0 && (
            <span className="dashboard__shared-card-avatar overflow">
              +{overflow}
            </span>
          )}
          <span className="dashboard__shared-card-member-names">
            {membersLabel}
          </span>
          <span
            className="dashboard__shared-card-members-popover"
            aria-hidden="true"
          >
            <span className="dashboard__shared-card-members-popover-content">
              {memberNames.map((name, index) => (
                <span
                  key={`${index}-${name}`}
                  className={`dashboard__shared-card-member-chip${
                    index === 0 ? " current" : ""
                  }`}
                >
                  {name}
                </span>
              ))}
            </span>
          </span>
        </div>

        <div className="dashboard__shared-card-footer">
          <button
            className="dashboard__shared-card-join"
            onClick={(e) => {
              e.stopPropagation();
              onJoin(board);
            }}
          >
            {t("app.open")}
          </button>
          <button
            className="dashboard__shared-card-leave"
            title={
              isOwner ? t("app.finalizeSession") : t("app.leaveSharedBoard")
            }
            onClick={(e) => {
              e.stopPropagation();
              onLeave(board);
            }}
          >
            {isOwner ? t("app.finalizeSession") : t("app.leave")}
          </button>
        </div>
      </div>
    </div>
  );
};

interface DashboardProps {
  user: AuthUser;
  onOpenBoard: (record: DrawingRecord) => void;
  onOpenSharedBoard: (board: SharedBoard) => void | Promise<void>;
  onNewBoard: () => void;
  onLogout: () => void;
}

const RECENT_LIMIT = 4;

type Tab = "all" | "shared" | "users";
type BoardSort = "newest" | "oldest" | "az" | "za";
type RecentItem =
  | { type: "own"; board: DrawingRecord; updatedAt: number }
  | { type: "shared"; board: SharedBoard; updatedAt: number };

// case- and accent-insensitive, so "diseno" finds "Diseño"
export const normalizeSearchText = (text: string) =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();

const getRoomIdFromCollabLink = (link: string | null): string | null => {
  if (!link) {
    return null;
  }
  return getCollaborationLinkData(link)?.roomId ?? null;
};

export const Dashboard: React.FC<DashboardProps> = ({
  user,
  onOpenBoard,
  onOpenSharedBoard,
  onNewBoard,
  onLogout,
}) => {
  const [boards, setBoards] = useState<DrawingRecord[]>([]);
  const [sharedBoards, setSharedBoards] = useState<SharedBoard[]>([]);
  const [loading, setLoading] = useState(true);
  const [sharedError, setSharedError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<Tab>("all");
  const [search, setSearch] = useState("");
  const [boardSort, setBoardSort] = useState<BoardSort>("newest");
  const [managedUsers, setManagedUsers] = useState<ManagedUserProfile[]>([]);
  const [usersLoading, setUsersLoading] = useState(false);
  const [usersError, setUsersError] = useState<string | null>(null);
  const [sharedBoardPreviews, setSharedBoardPreviews] = useState<
    Record<string, string | null>
  >({});
  const sharedBoardPreviewsRef = useRef<Record<string, string | null>>({});
  const sharedPreviewRequestsRef = useRef<Set<string>>(new Set());
  // bumped on every fetch; a preview is stale when generated for an older one
  const previewGenerationRef = useRef(0);
  const previewGenerationByKeyRef = useRef<Record<string, number>>({});
  const isMountedRef = useRef(true);

  const { editorTheme, setAppTheme } = useHandleAppTheme();
  const isDark = editorTheme === THEME.DARK;
  const isAdmin = user.role === "admin";
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  // the cards read the photos from the store; render again when they arrive
  const [, rerenderAvatars] = useReducer((count: number) => count + 1, 0);

  useEffect(() => MemberAvatarsStore.subscribe(rerenderAvatars), []);

  useEffect(() => {
    void MemberAvatarsStore.load(
      sharedBoards
        .flatMap((board) => board.members.map((member) => member.userId))
        .filter((userId) => userId !== user.id),
    );
  }, [sharedBoards, user.id]);
  const userMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!userMenuOpen) {
      return;
    }
    const onPointerDown = (event: PointerEvent) => {
      if (!userMenuRef.current?.contains(event.target as Node)) {
        setUserMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setUserMenuOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [userMenuOpen]);

  useEffect(() => {
    if (!isAdmin && activeTab === "users") {
      setActiveTab("all");
    }
  }, [activeTab, isAdmin]);

  const fetchBoards = useCallback(
    async (silent = false) => {
      if (!silent) {
        setLoading(true);
      }
      setSharedError(null);
      const load = () =>
        Promise.all([
          DrawingsStore.getAllForUser(user.id),
          SharedBoardsStore.getAll().catch((err: unknown) => {
            setSharedError(getErrorMessage(err));
            return [] as SharedBoard[];
          }),
        ]);
      const [all, shared] = silent
        ? await load()
        : await appDialog.withLoading(t("app.loadingBoards"), load);
      previewGenerationRef.current += 1;
      setBoards(all);
      setSharedBoards(shared);
      setLoading(false);
    },
    [user.id],
  );

  const fetchUsers = useCallback(async () => {
    if (!isAdmin) {
      return;
    }
    setUsersLoading(true);
    setUsersError(null);
    try {
      const profiles = await UserManagementStore.getAll();
      setManagedUsers(profiles);
    } catch (error) {
      setUsersError(getErrorMessage(error));
    } finally {
      setUsersLoading(false);
    }
  }, [isAdmin]);

  const { recentItems, myBoardItems, visibleSharedBoards } = useMemo(() => {
    const sharedRoomIds = new Set(sharedBoards.map((board) => board.roomId));
    const canTrustSharedBoardList = !loading && !sharedError;
    const boardsForDisplay = boards.map((board) => {
      const roomId = getRoomIdFromCollabLink(board.collabLink);
      return canTrustSharedBoardList && roomId && !sharedRoomIds.has(roomId)
        ? { ...board, collabLink: null }
        : board;
    });
    const privateBoards = boardsForDisplay.filter(
      (board) => !getRoomIdFromCollabLink(board.collabLink),
    );
    // the full list has every own board; one in an active room shows as its
    // shared card, like in recents (once, even if several link to it)
    const sharedByRoom = new Map(
      sharedBoards.map((board) => [board.roomId, board]),
    );
    const seenRoomIds = new Set<string>();
    const myBoardItems: RecentItem[] = [];
    for (const board of boardsForDisplay) {
      const roomId = getRoomIdFromCollabLink(board.collabLink);
      const shared = roomId ? sharedByRoom.get(roomId) : undefined;
      if (!shared) {
        myBoardItems.push({
          type: "own",
          board,
          updatedAt: board.updatedAt,
        });
      } else if (!seenRoomIds.has(shared.roomId)) {
        seenRoomIds.add(shared.roomId);
        myBoardItems.push({
          type: "shared",
          board: shared,
          updatedAt: shared.updatedAt,
        });
      }
    }
    const recentItems: RecentItem[] = [
      ...privateBoards.map((board) => ({
        type: "own" as const,
        board,
        updatedAt: board.updatedAt,
      })),
      ...sharedBoards.map((board) => ({
        type: "shared" as const,
        board,
        updatedAt: board.updatedAt,
      })),
    ]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, RECENT_LIMIT);
    const visibleSharedBoards =
      activeTab === "shared"
        ? sharedBoards
        : activeTab === "all"
        ? [
            ...new Set(
              [...recentItems, ...myBoardItems]
                .filter(
                  (item): item is Extract<RecentItem, { type: "shared" }> =>
                    item.type === "shared",
                )
                .map((item) => item.board),
            ),
          ]
        : [];

    return { recentItems, myBoardItems, visibleSharedBoards };
  }, [activeTab, boards, loading, sharedBoards, sharedError]);

  const handleProfileSaved = (updatedUser: AuthUser) => {
    setProfileOpen(false);
    setManagedUsers((prev) =>
      prev.map((profile) =>
        profile.id === updatedUser.id
          ? { ...profile, username: updatedUser.username }
          : profile,
      ),
    );
    void appDialog.toast({ title: t("profile.updated") });
  };

  useEffect(() => {
    void fetchBoards();
  }, [fetchBoards]);

  // others may have edited a shared board while this tab was in background
  useEffect(() => {
    const onVisibilityChange = () => {
      if (!document.hidden) {
        void fetchBoards(true);
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [fetchBoards]);

  useEffect(() => {
    const generation = previewGenerationRef.current;
    visibleSharedBoards.forEach((board) => {
      const previewKey = getSharedBoardPreviewKey(board);
      if (
        previewGenerationByKeyRef.current[previewKey] === generation ||
        sharedPreviewRequestsRef.current.has(previewKey)
      ) {
        return;
      }

      previewGenerationByKeyRef.current[previewKey] = generation;
      sharedPreviewRequestsRef.current.add(previewKey);
      createSharedBoardThumbnail(board)
        .then((thumbnail) => {
          if (!isMountedRef.current) {
            return;
          }
          // replace the old preview only once the new one is ready
          setSharedBoardPreviews((prev) => {
            const next = { ...prev, [previewKey]: thumbnail };
            sharedBoardPreviewsRef.current = next;
            return next;
          });
        })
        .catch((error: unknown) => {
          console.error("Failed to generate shared board preview:", error);
          if (!isMountedRef.current) {
            return;
          }
          // keep the last good preview, if any
          setSharedBoardPreviews((prev) => {
            if (Object.prototype.hasOwnProperty.call(prev, previewKey)) {
              return prev;
            }
            const next = { ...prev, [previewKey]: null };
            sharedBoardPreviewsRef.current = next;
            return next;
          });
        })
        .finally(() => {
          sharedPreviewRequestsRef.current.delete(previewKey);
        });
    });
  }, [visibleSharedBoards]);

  useEffect(() => {
    isMountedRef.current = true;

    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (activeTab === "users" && isAdmin) {
      void fetchUsers();
    }
  }, [activeTab, fetchUsers, isAdmin]);

  const syncManagedUser = useCallback((updatedProfile: ManagedUserProfile) => {
    setManagedUsers((prev) =>
      prev.map((profile) =>
        profile.id === updatedProfile.id ? updatedProfile : profile,
      ),
    );
  }, []);

  const ensureUserIsManageable = useCallback(
    async (profile: ManagedUserProfile): Promise<boolean> => {
      if (profile.id !== user.id) {
        return true;
      }
      await appDialog.alert({
        title: t("app.cannotManageCurrentUser"),
        text: t("app.cannotManageCurrentUserText"),
        icon: "warning",
      });
      return false;
    },
    [user.id],
  );

  const handleDelete = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const confirmed = await appDialog.confirm({
      title: t("app.deleteBoard"),
      text: t("app.deleteBoardConfirm"),
      confirmButtonText: t("app.delete"),
      danger: true,
    });
    if (!confirmed) {
      return;
    }
    try {
      await appDialog.withLoading(t("app.deletingBoard"), () =>
        DrawingsStore.delete(id),
      );
    } catch (error) {
      await appDialog.error(t("app.userActionFailed"), getErrorMessage(error));
      return;
    }
    setBoards((prev) => prev.filter((board) => board.id !== id));
    void appDialog.toast({ title: t("app.boardDeletedSuccessfully") });
  };

  const handleRename = async (id: string, newName: string) => {
    const isTaken = await DrawingsStore.isNameTaken(newName, id);
    if (isTaken) {
      await appDialog.alert({
        title: t("app.duplicateName"),
        icon: "warning",
      });
      return;
    }
    await DrawingsStore.rename(id, newName);
    const now = Date.now();
    setBoards((prev) =>
      prev.map((board) =>
        board.id === id ? { ...board, name: newName, updatedAt: now } : board,
      ),
    );
    const active = appJotaiStore.get(activeBoardAtom);
    if (active?.id === id) {
      appJotaiStore.set(activeBoardAtom, { ...active, name: newName });
    }
    void appDialog.toast({ title: t("app.boardRenamedSuccessfully") });
  };

  const handleRenameSharedBoard = async (board: SharedBoard) => {
    const nextName = await appDialog.promptText({
      title: t("app.renameBoard"),
      label: t("app.newName"),
      initialValue: board.name,
      confirmButtonText: t("app.rename"),
      requiredMessage: t("app.fieldRequired"),
    });

    if (!nextName || nextName === board.name) {
      return;
    }

    try {
      await SharedBoardsStore.rename(board.id, nextName);
      const now = Date.now();
      setSharedBoards((prev) =>
        prev.map((item) =>
          item.id === board.id
            ? { ...item, name: nextName, updatedAt: now }
            : item,
        ),
      );
      void appDialog.toast({ title: t("app.boardRenamedSuccessfully") });
    } catch (error: unknown) {
      await appDialog.alert({
        title: getErrorMessage(error),
        icon: "error",
      });
    }
  };

  const handleLeaveSharedBoard = async (board: SharedBoard) => {
    const isOwner = board.createdBy === user.id;
    // owners always keep a copy; deleting is the board's own delete action
    const choice = isOwner
      ? (await appDialog.confirm({
          title: t("roomDialog.button_stopSession"),
          text: t("alerts.collabStopChoicePrompt"),
          confirmButtonText: t("app.stopAndSave"),
          icon: "warning",
        }))
        ? "confirm"
        : "cancel"
      : await appDialog.choose({
          title: t("app.leaveSharedBoard"),
          text: t("app.leaveSharedSaveDraftText"),
          confirmButtonText: t("app.saveDraft"),
          denyButtonText: t("app.leaveWithoutSaving"),
          cancelButtonText: t("app.cancel"),
          icon: "question",
          confirmButtonVariant: "primary",
          denyButtonVariant: "default",
        });
    if (choice === "cancel") {
      return;
    }

    const shouldSaveDraft = choice === "confirm";
    const linkedBoards = isOwner
      ? boards.filter(
          (ownBoard) =>
            getRoomIdFromCollabLink(ownBoard.collabLink) === board.roomId,
        )
      : [];
    const primaryLinkedBoard =
      linkedBoards.length > 0
        ? [...linkedBoards].sort((a, b) => b.updatedAt - a.updatedAt)[0]
        : null;
    const duplicateLinkedBoardIds = primaryLinkedBoard
      ? linkedBoards
          .filter((ownBoard) => ownBoard.id !== primaryLinkedBoard.id)
          .map((ownBoard) => ownBoard.id)
      : [];

    let persistedBoards: DrawingRecord[] = [];
    let deletedDuplicateLinkedBoardIds: string[] = [];
    if (shouldSaveDraft) {
      try {
        const remoteElements = await loadFromFirebase(
          board.roomId,
          board.roomKey,
          null,
        );
        const draftElements = remoteElements ?? [];
        const draftFiles = await loadSharedBoardFiles(board, draftElements);
        let draftThumbnail: string | null = null;

        try {
          draftThumbnail = await createDashboardThumbnail(
            draftElements,
            draftFiles,
            primaryLinkedBoard?.appState.viewBackgroundColor ?? "#ffffff",
          );
        } catch (error) {
          console.error(
            "Failed to generate shared board draft preview:",
            error,
          );
          draftThumbnail = primaryLinkedBoard?.thumbnail ?? null;
        }

        if (isOwner) {
          const persistedBoard = await DrawingsStore.save(
            {
              name: primaryLinkedBoard?.name ?? board.name,
              elements: draftElements,
              files: draftFiles,
              appState: primaryLinkedBoard?.appState ?? {
                viewBackgroundColor: "#ffffff",
              },
              thumbnail: draftThumbnail,
              collabLink: null,
              userId: primaryLinkedBoard?.userId ?? user.id,
            },
            primaryLinkedBoard?.id,
          );
          persistedBoards = [persistedBoard];

          setBoards((prev) =>
            primaryLinkedBoard
              ? prev.map((ownBoard) =>
                  ownBoard.id === persistedBoard.id ? persistedBoard : ownBoard,
                )
              : [persistedBoard, ...prev],
          );
        }

        if (!isOwner) {
          const draftBoard = await DrawingsStore.save({
            name: `${board.name} (${t("app.draft")})`,
            elements: draftElements,
            files: draftFiles,
            appState: { viewBackgroundColor: "#ffffff" },
            thumbnail: draftThumbnail,
            collabLink: null,
            userId: user.id,
          });
          setBoards((prev) => [draftBoard, ...prev]);
        }
      } catch (error) {
        console.error(
          "Failed to persist shared board draft before leaving:",
          error,
        );
      }
    }

    if (isOwner) {
      // closing the shared board deletes its comments: keep them in the board
      // that stays, as when stopping from the editor (RD-667)
      if (persistedBoards[0]) {
        try {
          await CommentsStore.copySharedToBoard(
            board.id,
            persistedBoards[0].id,
          );
        } catch (error) {
          console.error("Failed to keep the comments of the session:", error);
        }
      }
      await SharedBoardsStore.closeByRoom(board.roomId, board.roomKey);
    } else {
      await SharedBoardsStore.leaveByRoom(board.roomId, board.roomKey);
    }

    if (isOwner) {
      if (shouldSaveDraft) {
        const persistedBoard = persistedBoards[0] ?? primaryLinkedBoard;
        if (persistedBoard) {
          await DrawingsStore.setCollabLink(persistedBoard.id, null);
        }
        if (duplicateLinkedBoardIds.length > 0) {
          await Promise.all(
            duplicateLinkedBoardIds.map((id) => DrawingsStore.delete(id)),
          );
          deletedDuplicateLinkedBoardIds = duplicateLinkedBoardIds;
        }
        setBoards((prev) =>
          prev
            .filter(
              (ownBoard) =>
                !deletedDuplicateLinkedBoardIds.includes(ownBoard.id),
            )
            .map((ownBoard) =>
              ownBoard.id === persistedBoard?.id
                ? { ...ownBoard, collabLink: null }
                : ownBoard,
            ),
        );
      } else {
        await Promise.all(
          linkedBoards.map((ownBoard) => DrawingsStore.delete(ownBoard.id)),
        );
        setBoards((prev) =>
          prev.filter(
            (ownBoard) =>
              getRoomIdFromCollabLink(ownBoard.collabLink) !== board.roomId,
          ),
        );
      }
    }

    setSharedBoards((prev) => prev.filter((item) => item.id !== board.id));
    void appDialog.toast({
      title: t(
        isOwner
          ? "app.sharedSessionFinalizedSuccessfully"
          : "app.sharedBoardLeftSuccessfully",
      ),
    });
  };

  const handleDeleteSharedBoard = async (board: SharedBoard) => {
    const confirmed = await appDialog.confirm({
      title: t("app.deleteBoard"),
      text: t("app.deleteBoardConfirm"),
      confirmButtonText: t("app.delete"),
      danger: true,
    });
    if (!confirmed) {
      return;
    }
    const isLinked = (ownBoard: DrawingRecord) =>
      getRoomIdFromCollabLink(ownBoard.collabLink) === board.roomId;
    try {
      await appDialog.withLoading(t("app.deletingBoard"), async () => {
        await SharedBoardsStore.closeByRoom(board.roomId, board.roomKey);
        await Promise.all(
          boards
            .filter(isLinked)
            .map((ownBoard) => DrawingsStore.delete(ownBoard.id)),
        );
      });
    } catch (error) {
      await appDialog.error(t("app.userActionFailed"), getErrorMessage(error));
      return;
    }
    setBoards((prev) => prev.filter((ownBoard) => !isLinked(ownBoard)));
    setSharedBoards((prev) => prev.filter((item) => item.id !== board.id));
    void appDialog.toast({ title: t("app.boardDeletedSuccessfully") });
  };

  const handleOpenBoard = async (board: DrawingRecord) => {
    // a board in an active room reopens the room, not a detached local copy
    const roomId = getRoomIdFromCollabLink(board.collabLink);
    const sharedBoard =
      roomId && sharedBoards.find((item) => item.roomId === roomId);
    if (sharedBoard) {
      await handleOpenSharedBoard(sharedBoard);
      return;
    }
    await onOpenBoard(board);
  };

  const handleOpenSharedBoard = async (board: SharedBoard) => {
    let stillExists: boolean;
    try {
      stillExists = await appDialog.withLoading(t("app.openingBoard"), () =>
        SharedBoardsStore.isVisibleByRoom(board.roomId, board.roomKey),
      );
    } catch (error) {
      // the backend couldn't confirm the state: keep the board in the list
      // and report the connection problem instead of "closed"
      await appDialog.error(
        t("app.collaborationUnreachableTitle"),
        getErrorMessage(error, t("serverErrors.network")),
      );
      return;
    }

    if (!stillExists) {
      setSharedBoards((prev) => prev.filter((item) => item.id !== board.id));
      await appDialog.alert({
        title: t("app.collaborationClosedTitle"),
        text: t("app.collaborationClosedText"),
        icon: "warning",
      });
      return;
    }

    await onOpenSharedBoard(board);
  };

  useEffect(() => {
    if (loading || sharedError) {
      return;
    }

    const liveRoomIds = new Set(sharedBoards.map((board) => board.roomId));
    const staleLinkedBoards = boards.filter((board) => {
      const roomId = getRoomIdFromCollabLink(board.collabLink);
      return roomId && !liveRoomIds.has(roomId);
    });

    if (!staleLinkedBoards.length) {
      return;
    }

    const staleBoardIds = new Set(staleLinkedBoards.map((board) => board.id));
    setBoards((prev) =>
      prev.map((board) =>
        staleBoardIds.has(board.id) ? { ...board, collabLink: null } : board,
      ),
    );

    void Promise.all(
      staleLinkedBoards.map((board) =>
        DrawingsStore.setCollabLink(board.id, null),
      ),
    ).catch((error) => {
      console.error("Failed to clear stale collaboration links:", error);
    });
  }, [boards, loading, sharedBoards, sharedError]);

  const handleEditManagedUsername = async (profile: ManagedUserProfile) => {
    if (!(await ensureUserIsManageable(profile))) {
      return;
    }

    const nextUsername = await appDialog.promptText({
      title: t("app.editUsername"),
      label: t("app.newUsername"),
      initialValue: profile.username,
      confirmButtonText: t("app.save"),
      requiredMessage: t("app.fieldRequired"),
      maxLength: AUTH_FIELD_LIMITS.username.max,
    });

    if (!nextUsername) {
      return;
    }

    const normalizedUsername = normalizeUsername(nextUsername);
    if (normalizedUsername === profile.username) {
      return;
    }

    const validationError = validateUsername(normalizedUsername);
    if (validationError) {
      await appDialog.alert({
        title: t(validationError),
        icon: "warning",
      });
      return;
    }

    try {
      const updated = await UserManagementStore.updateProfile(profile.id, {
        username: normalizedUsername,
      });
      syncManagedUser(updated);
      void appDialog.toast({ title: t("app.userUpdatedSuccessfully") });
    } catch (error) {
      await appDialog.error(t("app.userActionFailed"), getErrorMessage(error));
    }
  };

  const handleManagedRoleChange = async (
    profile: ManagedUserProfile,
    nextRole: UserRole,
  ) => {
    if (!(await ensureUserIsManageable(profile))) {
      return;
    }

    const confirmed = await appDialog.confirm({
      title: nextRole === "admin" ? t("app.makeAdmin") : t("app.makeUser"),
      text: `${t("app.user")}: ${profile.username}`,
      confirmButtonText: t("app.confirm"),
    });

    if (!confirmed) {
      return;
    }

    try {
      const updated = await UserManagementStore.updateProfile(profile.id, {
        role: nextRole,
      });
      syncManagedUser(updated);
      void appDialog.toast({ title: t("app.userUpdatedSuccessfully") });
    } catch (error) {
      await appDialog.error(t("app.userActionFailed"), getErrorMessage(error));
    }
  };

  const handleManagedStatusChange = async (
    profile: ManagedUserProfile,
    nextStatus: UserStatus,
  ) => {
    if (!(await ensureUserIsManageable(profile))) {
      return;
    }

    const titleByStatus: Record<UserStatus, string> = {
      active: t("app.activateUser"),
      disabled: t("app.disableUser"),
      banned: t("app.banUser"),
    };

    const explanation =
      nextStatus === "disabled"
        ? t("app.disableUserConfirm")
        : nextStatus === "banned"
        ? t("app.banUserConfirm", { email: profile.email })
        : profile.status === "banned"
        ? t("app.activateBannedUserConfirm", { email: profile.email })
        : t("app.activateUserConfirm", { email: profile.email });

    const confirmed = await appDialog.confirm({
      title: titleByStatus[nextStatus],
      text: `${t("app.user")}: ${profile.username}. ${explanation}`,
      confirmButtonText: t("app.confirm"),
      danger: nextStatus !== "active",
    });

    if (!confirmed) {
      return;
    }

    try {
      const updated = await UserManagementStore.setStatus(
        profile.id,
        nextStatus,
      );
      syncManagedUser(updated);
      void appDialog.toast({ title: t("app.userUpdatedSuccessfully") });
    } catch (error) {
      await appDialog.error(t("app.userActionFailed"), getErrorMessage(error));
    }
  };

  const searchQuery = normalizeSearchText(search);
  const matchesSearch = (name: string) =>
    normalizeSearchText(name).includes(searchQuery);
  // while searching, recents and the full list merge into one result list;
  // recents can hold others' shared boards that the full list doesn't have
  const searchResults = searchQuery
    ? [
        ...new Map(
          [...myBoardItems, ...recentItems].map((item) => [
            `${item.type}:${item.board.id}`,
            item,
          ]),
        ).values(),
      ].filter((item) => matchesSearch(item.board.name))
    : [];
  const filteredSharedBoards = sharedBoards.filter((board) =>
    matchesSearch(board.name),
  );
  const sortedMyBoardItems = [...myBoardItems].sort((a, b) => {
    if (boardSort === "az" || boardSort === "za") {
      const byName = a.board.name.localeCompare(b.board.name, undefined, {
        sensitivity: "base",
        numeric: true,
      });
      return boardSort === "az" ? byName : -byName;
    }
    return boardSort === "newest"
      ? b.updatedAt - a.updatedAt
      : a.updatedAt - b.updatedAt;
  });
  const isSortedByName = boardSort === "az" || boardSort === "za";

  const noSearchResults = (
    <div className="dashboard__empty">
      <p>{t("app.noSearchResults", { query: search.trim() })}</p>
    </div>
  );

  const renderBoardGrid = (items: RecentItem[]) => (
    <div className="dashboard__grid">
      {items.map((item) =>
        item.type === "own" ? (
          <BoardCard
            key={`own:${item.board.id}`}
            board={item.board}
            onOpen={handleOpenBoard}
            onDelete={handleDelete}
            onRename={handleRename}
          />
        ) : (
          <SharedBoardCard
            key={`shared:${item.board.id}`}
            board={item.board}
            currentUserId={user.id}
            currentUserAvatar={user.avatar}
            thumbnail={
              sharedBoardPreviews[getSharedBoardPreviewKey(item.board)] ?? null
            }
            onJoin={handleOpenSharedBoard}
            onLeave={handleLeaveSharedBoard}
            onDelete={handleDeleteSharedBoard}
            onRename={handleRenameSharedBoard}
          />
        ),
      )}
    </div>
  );

  const mutedColor = isDark ? "#9ca3af" : "#6b7280";

  return (
    <div className={`dashboard${isDark ? " dashboard--dark" : ""}`}>
      <header className="dashboard__header">
        <div className="dashboard__logo">
          <svg
            viewBox="0 0 100 100"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
            style={{ width: "1.75rem", height: "1.75rem" }}
          >
            <rect width="100" height="100" rx="20" fill="#6965db" />
            <path
              d="M20 75 L50 25 L80 75"
              stroke="white"
              strokeWidth="8"
              strokeLinecap="round"
              strokeLinejoin="round"
              fill="none"
            />
            <line
              x1="32"
              y1="58"
              x2="68"
              y2="58"
              stroke="white"
              strokeWidth="8"
              strokeLinecap="round"
            />
          </svg>
          <span>Excalidraw</span>
        </div>

        <nav className="dashboard__tabs">
          <button
            className={`dashboard__tab${activeTab === "all" ? " active" : ""}`}
            onClick={() => setActiveTab("all")}
            title={t("app.myBoards")}
            aria-label={t("app.myBoards")}
          >
            {/* phones show only the icon (RD-594) */}
            <FontAwesomeIcon
              icon={faTableCellsLarge}
              className="dashboard__tab-icon"
            />
            <span className="dashboard__tab-label">{t("app.myBoards")}</span>
          </button>
          <button
            className={`dashboard__tab${
              activeTab === "shared" ? " active" : ""
            }`}
            onClick={() => setActiveTab("shared")}
            title={t("app.shared")}
            aria-label={t("app.shared")}
          >
            <FontAwesomeIcon
              icon={faShareNodes}
              className="dashboard__tab-icon"
            />
            <span className="dashboard__tab-label">{t("app.shared")}</span>
            {sharedBoards.length > 0 && (
              <span className="dashboard__tab-badge">
                {formatUnreadCount(sharedBoards.length)}
              </span>
            )}
          </button>
          {isAdmin && (
            <button
              className={`dashboard__tab${
                activeTab === "users" ? " active" : ""
              }`}
              onClick={() => setActiveTab("users")}
              title={t("app.userManagement")}
              aria-label={t("app.userManagement")}
            >
              <FontAwesomeIcon
                icon={faUsersGear}
                className="dashboard__tab-icon"
              />
              <span className="dashboard__tab-label">
                {t("app.userManagement")}
              </span>
              {managedUsers.length > 0 && (
                <span className="dashboard__tab-badge">
                  {managedUsers.length}
                </span>
              )}
            </button>
          )}
        </nav>

        <div className="dashboard__user" ref={userMenuRef}>
          <span className="dashboard__username" title={user.username}>
            {user.username}
          </span>
          <button
            className="dashboard__avatar"
            onClick={() => setUserMenuOpen((open) => !open)}
            title={user.username}
            aria-label={user.username}
            aria-haspopup="menu"
            aria-expanded={userMenuOpen}
          >
            {user.avatar ? (
              <img src={user.avatar} alt="" />
            ) : (
              <FontAwesomeIcon icon={faUser} />
            )}
          </button>
          {userMenuOpen && (
            <div className="dashboard__user-menu" role="menu">
              <button
                role="menuitem"
                onClick={() => {
                  setUserMenuOpen(false);
                  setProfileOpen(true);
                }}
              >
                <FontAwesomeIcon icon={faUserPen} />
                {t("profile.title")}
              </button>
              <button
                role="menuitem"
                onClick={() => setAppTheme(isDark ? THEME.LIGHT : THEME.DARK)}
              >
                <FontAwesomeIcon icon={isDark ? faSun : faMoon} />
                {isDark ? t("app.switchToLight") : t("app.switchToDark")}
              </button>
              {/* RD-595 */}
              <label className="dashboard__user-menu-language">
                <FontAwesomeIcon icon={faLanguage} />
                <PageLanguageSelect />
              </label>
              <button
                role="menuitem"
                className="dashboard__user-menu-logout"
                onClick={onLogout}
              >
                <FontAwesomeIcon icon={faRightFromBracket} />
                {t("app.logOut")}
              </button>
            </div>
          )}
        </div>
      </header>

      {profileOpen && (
        <ProfileDialog
          user={user}
          onClose={() => setProfileOpen(false)}
          onSaved={handleProfileSaved}
        />
      )}

      <main className="dashboard__main">
        {activeTab !== "users" && (
          <label className="dashboard__search">
            <FontAwesomeIcon
              icon={faMagnifyingGlass}
              className="dashboard__search-icon"
            />
            <input
              type="search"
              placeholder={t("app.searchBoards")}
              aria-label={t("app.searchBoards")}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              maxLength={MAX_FIELD_LENGTH}
            />
          </label>
        )}
        {activeTab === "users" ? (
          <UserManagementPanel
            users={managedUsers}
            loading={usersLoading}
            error={usersError}
            currentUserId={user.id}
            onRefresh={() => {
              void fetchUsers();
            }}
            onEditUsername={(profile) => {
              void handleEditManagedUsername(profile);
            }}
            onRoleChange={(profile, role) => {
              void handleManagedRoleChange(profile, role);
            }}
            onStatusChange={(profile, status) => {
              void handleManagedStatusChange(profile, status);
            }}
          />
        ) : activeTab === "shared" ? (
          <>
            <div className="dashboard__section-header">
              <h2>
                {t("app.sharedBoards")}
                {!loading && filteredSharedBoards.length > 0 && (
                  <span
                    style={{
                      fontSize: "0.875rem",
                      fontWeight: 400,
                      color: mutedColor,
                      marginLeft: "0.5rem",
                    }}
                  >
                    ({filteredSharedBoards.length})
                  </span>
                )}
              </h2>
              <button
                className="dashboard__shared-refresh"
                onClick={() => {
                  void fetchBoards();
                }}
                disabled={loading}
                title={t("app.refreshSharedBoards")}
                aria-label={t("app.refreshSharedBoards")}
              >
                <FontAwesomeIcon
                  icon={faArrowsRotate}
                  className={`dashboard__shared-refresh-icon${
                    loading ? " dashboard__shared-refresh-icon--spinning" : ""
                  }`}
                />
              </button>
            </div>
            {sharedError && (
              <div className="dashboard__shared-error">
                <strong>{t("app.errorLoadingSharedBoards")}</strong>{" "}
                {sharedError}
              </div>
            )}
            {loading ? (
              <div className="dashboard__loading">
                <p>{t("app.loadingSharedBoards")}</p>
              </div>
            ) : sharedBoards.length === 0 ? (
              <div className="dashboard__empty">
                <p>{t("app.noSharedBoards")}</p>
                <p style={{ fontSize: "0.875rem", color: mutedColor }}>
                  {t("app.sharedBoardsHint")}
                </p>
              </div>
            ) : filteredSharedBoards.length === 0 ? (
              noSearchResults
            ) : (
              <div className="dashboard__shared-grid">
                {filteredSharedBoards.map((board) => (
                  <SharedBoardCard
                    key={board.id}
                    board={board}
                    currentUserId={user.id}
                    currentUserAvatar={user.avatar}
                    thumbnail={
                      sharedBoardPreviews[getSharedBoardPreviewKey(board)] ??
                      null
                    }
                    onJoin={handleOpenSharedBoard}
                    onLeave={handleLeaveSharedBoard}
                    onDelete={handleDeleteSharedBoard}
                    onRename={handleRenameSharedBoard}
                  />
                ))}
              </div>
            )}
          </>
        ) : (
          <>
            <div className="dashboard__section-header">
              <h2>
                {searchQuery ? t("app.searchResults") : t("app.recent")}
                {!loading && (searchQuery || recentItems.length > 0) && (
                  <span
                    style={{
                      fontSize: "0.875rem",
                      fontWeight: 400,
                      color: mutedColor,
                      marginLeft: "0.5rem",
                    }}
                  >
                    ({searchQuery ? searchResults.length : recentItems.length})
                  </span>
                )}
              </h2>
              <button className="dashboard__new-btn" onClick={onNewBoard}>
                {t("app.newBoard")}
              </button>
            </div>

            {loading ? (
              <div className="dashboard__loading">
                <p>{t("app.loadingBoards")}</p>
              </div>
            ) : recentItems.length === 0 ? (
              <div className="dashboard__empty">
                <PencilIcon />
                <p>{t("app.noBoards")}</p>
                <button className="dashboard__new-btn" onClick={onNewBoard}>
                  {t("app.createFirstBoard")}
                </button>
              </div>
            ) : searchQuery ? (
              searchResults.length > 0 ? (
                renderBoardGrid(searchResults)
              ) : (
                noSearchResults
              )
            ) : (
              <>
                {renderBoardGrid(recentItems)}
                <div className="dashboard__section-header dashboard__section-header--spaced">
                  <h2>
                    {t("app.myBoards")}
                    <span
                      style={{
                        fontSize: "0.875rem",
                        fontWeight: 400,
                        color: mutedColor,
                        marginLeft: "0.5rem",
                      }}
                    >
                      ({myBoardItems.length})
                    </span>
                  </h2>
                  <div className="dashboard__sort">
                    <button
                      type="button"
                      className={`dashboard__shared-refresh dashboard__sort-btn${
                        isSortedByName ? " active" : ""
                      }`}
                      onClick={() =>
                        setBoardSort(boardSort === "az" ? "za" : "az")
                      }
                      title={t("app.sortByName")}
                      aria-label={t("app.sortByName")}
                      aria-pressed={isSortedByName}
                    >
                      <FontAwesomeIcon
                        icon={
                          boardSort === "za" ? faArrowDownZA : faArrowDownAZ
                        }
                      />
                      <span>
                        {boardSort === "za" ? t("app.sortZA") : t("app.sortAZ")}
                      </span>
                    </button>
                    <button
                      type="button"
                      className={`dashboard__shared-refresh dashboard__sort-btn${
                        isSortedByName ? "" : " active"
                      }`}
                      onClick={() =>
                        setBoardSort(
                          boardSort === "newest" ? "oldest" : "newest",
                        )
                      }
                      title={t("app.sortByDate")}
                      aria-label={t("app.sortByDate")}
                      aria-pressed={!isSortedByName}
                    >
                      <FontAwesomeIcon
                        icon={
                          boardSort === "oldest"
                            ? faArrowUpWideShort
                            : faArrowDownWideShort
                        }
                      />
                      <span>
                        {boardSort === "oldest"
                          ? t("app.sortOldest")
                          : t("app.sortNewest")}
                      </span>
                    </button>
                  </div>
                </div>
                {myBoardItems.length > 0 ? (
                  renderBoardGrid(sortedMyBoardItems)
                ) : (
                  <div className="dashboard__empty">
                    <p>{t("app.noSavedBoards")}</p>
                  </div>
                )}
              </>
            )}
          </>
        )}
      </main>
    </div>
  );
};
