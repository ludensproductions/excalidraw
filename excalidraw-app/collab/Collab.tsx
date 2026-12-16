import {
  CaptureUpdateAction,
  getSceneVersion,
  restoreElements,
  zoomToFitBounds,
  reconcileElements,
} from "@excalidraw/excalidraw";
import { ErrorDialog } from "@excalidraw/excalidraw/components/ErrorDialog";
import { APP_NAME, cloneJSON, EVENT, toBrandedType } from "@excalidraw/common";
import {
  IDLE_THRESHOLD,
  ACTIVE_THRESHOLD,
  UserIdleState,
  assertNever,
  isDevEnv,
  isTestEnv,
  preventUnload,
  resolvablePromise,
  throttleRAF,
} from "@excalidraw/common";
import { decryptData } from "@excalidraw/excalidraw/data/encryption";
import { getVisibleSceneBounds } from "@excalidraw/element";
import { newElementWith } from "@excalidraw/element";
import { isImageElement, isInitializedImageElement } from "@excalidraw/element";
import { AbortError } from "@excalidraw/excalidraw/errors";
import { t } from "@excalidraw/excalidraw/i18n";
import { withBatchedUpdates } from "@excalidraw/excalidraw/reactUtils";

import throttle from "lodash.throttle";
import { PureComponent } from "react";

import { bumpElementVersions } from "@excalidraw/excalidraw/data/restore";

import type {
  ReconciledExcalidrawElement,
  RemoteExcalidrawElement,
} from "@excalidraw/excalidraw/data/reconcile";
import type { ImportedDataState } from "@excalidraw/excalidraw/data/types";
import type {
  ExcalidrawElement,
  FileId,
  InitializedExcalidrawImageElement,
  OrderedExcalidrawElement,
} from "@excalidraw/element/types";
import type {
  BinaryFileData,
  BinaryFiles,
  ExcalidrawImperativeAPI,
  SocketId,
  Collaborator,
  Gesture,
} from "@excalidraw/excalidraw/types";
import type { Mutable, ValueOf } from "@excalidraw/common/utility-types";

import {
  activeBoardAtom,
  appJotaiStore,
  atom,
  isReadOnlySessionAtom,
} from "../app-jotai";
import { appDialog } from "../appDialog";
import {
  CURSOR_SYNC_TIMEOUT,
  FILE_UPLOAD_MAX_BYTES,
  FIREBASE_STORAGE_PREFIXES,
  INITIAL_SCENE_UPDATE_TIMEOUT,
  LOAD_IMAGES_TIMEOUT,
  WS_SUBTYPES,
  SYNC_FULL_SCENE_INTERVAL_MS,
  WS_EVENTS,
} from "../app_constants";
import {
  generateCollaborationLinkData,
  getCollaborationLink,
  getSyncableElements,
  isCollaborationLink,
} from "../data";
import {
  encodeFilesForUpload,
  FileManager,
  updateStaleImageStatuses,
} from "../data/FileManager";
import { FileStatusStore } from "../data/fileStatusStore";
import { LocalData } from "../data/LocalData";
import {
  CollaborationClosedError,
  isSavedToFirebase,
  loadFilesFromFirebase,
  loadFromFirebase,
  saveFilesToFirebase,
  saveToFirebase,
} from "../data/firebase";
import {
  importUsernameFromLocalStorage,
  saveUsernameToLocalStorage,
} from "../data/localStorage";
import { resetBrowserStateVersions } from "../data/tabSync";
import { SharedBoardsStore } from "../data/SharedBoardsStore";
import { CommentsStore } from "../data/CommentsStore";
import { getCurrentUser } from "../auth/authStore";
import { MemberAvatarsStore } from "../data/MemberAvatarsStore";
import { DrawingsStore } from "../data/DrawingsStore";
import { dashboardState } from "../dashboardState";
import { getErrorMessage } from "../errorMessages";

import { collabErrorIndicatorAtom } from "./CollabError";
import { watchInactivity } from "./inactivity";
import Portal from "./Portal";

import type {
  SocketUpdateDataSource,
  SyncableExcalidrawElement,
} from "../data";
import type { SharedRoomStatus } from "../data/SharedBoardsStore";

import type { InactivityWatch } from "./inactivity";

const ROOM_STATUS_CHECK_INTERVAL = 15_000;

export const collabAPIAtom = atom<CollabAPI | null>(null);
export const isCollaboratingAtom = atom(false);
export const isOfflineAtom = atom(false);
export const isOwnerAtom = atom(false);

// per user: another account signed in on the same browser was taken for the
// owner and skipped the read-only of its membership (RD-572). Rooms saved
// under the old shared key are confirmed again by isOwnedByCurrentUser.
const ownedRoomsKey = () =>
  `excalidraw_owned_rooms:${getCurrentUser()?.id ?? ""}`;

const getOwnedRooms = (): Set<string> => {
  try {
    const stored = localStorage.getItem(ownedRoomsKey());
    return new Set(stored ? (JSON.parse(stored) as string[]) : []);
  } catch {
    return new Set();
  }
};

const addOwnedRoom = (roomId: string): void => {
  const rooms = getOwnedRooms();
  rooms.add(roomId);
  localStorage.setItem(ownedRoomsKey(), JSON.stringify([...rooms]));
};

const removeOwnedRoom = (roomId: string): void => {
  const rooms = getOwnedRooms();
  rooms.delete(roomId);
  localStorage.setItem(ownedRoomsKey(), JSON.stringify([...rooms]));
};

const clearCollaborationUrl = (): void => {
  const localRoute = `${window.location.pathname}${window.location.search}`;
  window.history.replaceState({}, APP_NAME, localRoute || "/");
};

interface CollabState {
  errorMessage: string | null;
  /** errors related to saving */
  dialogNotifiedErrors: Record<string, boolean>;
  username: string;
  activeRoomLink: string | null;
}

export const activeRoomLinkAtom = atom<string | null>(null);
/** last time another member said the comments changed (RD-570) */
export const commentsChangedAtAtom = atom(0);
/** last time another member said the access changed (RD-658) */
export const membersChangedAtAtom = atom(0);

type CollabInstance = InstanceType<typeof Collab>;

export interface CollabAPI {
  /** function so that we can access the latest value from stale callbacks */
  isCollaborating: () => boolean;
  /**
   * true only while a room socket is actually open. `isCollaborating` is also
   * true as soon as the editor mounts on a `#room=` URL (App.tsx seeds the
   * atom from the URL), before any socket exists.
   */
  hasActiveRoomSession: () => boolean;
  isOwner: () => boolean;
  onPointerUpdate: CollabInstance["onPointerUpdate"];
  startCollaboration: CollabInstance["startCollaboration"];
  stopCollaboration: CollabInstance["stopCollaboration"];
  deleteSharedBoard: CollabInstance["deleteSharedBoard"];
  leaveCollaboration: CollabInstance["leaveCollaboration"];
  flushCollaboration: CollabInstance["flushCollaboration"];
  syncElements: CollabInstance["syncElements"];
  syncImageFiles: CollabInstance["syncImageFiles"];
  fetchImageFilesFromFirebase: CollabInstance["fetchImageFilesFromFirebase"];
  setUsername: CollabInstance["setUsername"];
  setBoardUsername: CollabInstance["setBoardUsername"];
  notifyMembersChanged: CollabInstance["notifyMembersChanged"];
  notifyCommentsChanged: CollabInstance["notifyCommentsChanged"];
  getUsername: CollabInstance["getUsername"];
  getActiveRoomLink: CollabInstance["getActiveRoomLink"];
  setCollabError: CollabInstance["setErrorDialog"];
}

interface CollabProps {
  excalidrawAPI: ExcalidrawImperativeAPI;
}

class Collab extends PureComponent<CollabProps, CollabState> {
  portal: Portal;
  fileManager: FileManager;
  excalidrawAPI: CollabProps["excalidrawAPI"];
  activeIntervalId: number | null;
  idleTimeoutId: number | null;
  private imageRetryTimeoutId: number | null = null;

  private socketInitializationTimer?: number;
  private roomStatusIntervalId: number | null = null;
  private lastBroadcastedOrReceivedSceneVersion: number = -1;
  private collaborators = new Map<SocketId, Collaborator>();
  private isReadOnly = false;
  private isOwnerSession = false;
  private isHandlingClosedCollaboration = false;
  private inactivityWatch: InactivityWatch | null = null;

  constructor(props: CollabProps) {
    super(props);
    this.state = {
      errorMessage: null,
      dialogNotifiedErrors: {},
      username:
        getCurrentUser()?.username || importUsernameFromLocalStorage() || "",
      activeRoomLink: null,
    };
    this.portal = new Portal(this);
    this.fileManager = new FileManager({
      onFileStatusChange: FileStatusStore.updateStatuses.bind(FileStatusStore),
      getFiles: async (fileIds) => {
        const { roomId, roomKey } = this.portal;
        if (!roomId || !roomKey) {
          throw new AbortError();
        }

        return loadFilesFromFirebase(`files/rooms/${roomId}`, roomKey, fileIds);
      },
      saveFiles: async ({ addedFiles }) => {
        const { roomId, roomKey } = this.portal;
        if (!roomId || !roomKey) {
          throw new AbortError();
        }

        const { savedFiles, erroredFiles } = await saveFilesToFirebase({
          prefix: `${FIREBASE_STORAGE_PREFIXES.collabFiles}/${roomId}`,
          files: await encodeFilesForUpload({
            files: addedFiles,
            encryptionKey: roomKey,
            maxBytes: FILE_UPLOAD_MAX_BYTES,
          }),
        });

        return {
          savedFiles: savedFiles.reduce(
            (acc: Map<FileId, BinaryFileData>, id) => {
              const fileData = addedFiles.get(id);
              if (fileData) {
                acc.set(id, fileData);
              }
              return acc;
            },
            new Map(),
          ),
          erroredFiles: erroredFiles.reduce(
            (acc: Map<FileId, BinaryFileData>, id) => {
              const fileData = addedFiles.get(id);
              if (fileData) {
                acc.set(id, fileData);
              }
              return acc;
            },
            new Map(),
          ),
        };
      },
    });
    this.excalidrawAPI = props.excalidrawAPI;
    this.activeIntervalId = null;
    this.idleTimeoutId = null;
  }

  private onUmmount: (() => void) | null = null;

  componentDidMount() {
    window.addEventListener(EVENT.BEFORE_UNLOAD, this.beforeUnload);
    window.addEventListener("online", this.onOfflineStatusToggle);
    window.addEventListener("offline", this.onOfflineStatusToggle);
    window.addEventListener(EVENT.UNLOAD, this.onUnload);

    const unsubOnUserFollow = this.excalidrawAPI.onUserFollow((payload) => {
      this.portal.socket && this.portal.broadcastUserFollowed(payload);
    });
    const throttledRelayUserViewportBounds = throttleRAF(
      this.relayVisibleSceneBounds,
    );
    const unsubOnScrollChange = this.excalidrawAPI.onScrollChange(() =>
      throttledRelayUserViewportBounds(),
    );
    const unsubFromAvatars = MemberAvatarsStore.subscribe(this.refreshAvatars);
    this.onUmmount = () => {
      unsubFromAvatars();
      unsubOnUserFollow();
      unsubOnScrollChange();
    };

    this.onOfflineStatusToggle();

    const collabAPI: CollabAPI = {
      isCollaborating: this.isCollaborating,
      hasActiveRoomSession: this.hasActiveRoomSession,
      isOwner: this.getIsOwner,
      onPointerUpdate: this.onPointerUpdate,
      startCollaboration: this.startCollaboration,
      syncElements: this.syncElements,
      syncImageFiles: this.syncImageFiles,
      fetchImageFilesFromFirebase: this.fetchImageFilesFromFirebase,
      stopCollaboration: this.stopCollaboration,
      deleteSharedBoard: this.deleteSharedBoard,
      leaveCollaboration: this.leaveCollaboration,
      flushCollaboration: this.flushCollaboration,
      setUsername: this.setUsername,
      setBoardUsername: this.setBoardUsername,
      notifyMembersChanged: this.notifyMembersChanged,
      notifyCommentsChanged: this.notifyCommentsChanged,
      getUsername: this.getUsername,
      getActiveRoomLink: this.getActiveRoomLink,
      setCollabError: this.setErrorDialog,
    };

    appJotaiStore.set(collabAPIAtom, collabAPI);

    if (isTestEnv() || isDevEnv()) {
      window.collab = window.collab || ({} as Window["collab"]);
      Object.defineProperties(window, {
        collab: {
          configurable: true,
          value: this,
        },
      });
    }
  }

  onOfflineStatusToggle = () => {
    appJotaiStore.set(isOfflineAtom, !window.navigator.onLine);
  };

  componentWillUnmount() {
    // Clear the atom so a stale reference doesn't trigger initializeScene
    // on the next ExcalidrawApp mount before the new Collab instance is ready.
    appJotaiStore.set(collabAPIAtom, null);
    this.destroySocketClient({ skipStateUpdate: true });
    window.removeEventListener("online", this.onOfflineStatusToggle);
    window.removeEventListener("offline", this.onOfflineStatusToggle);
    window.removeEventListener(EVENT.BEFORE_UNLOAD, this.beforeUnload);
    window.removeEventListener(EVENT.UNLOAD, this.onUnload);
    this.disposeIdleDetector();
    if (this.imageRetryTimeoutId) {
      window.clearTimeout(this.imageRetryTimeoutId);
      this.imageRetryTimeoutId = null;
    }
    this.onUmmount?.();
  }

  isCollaborating = () => appJotaiStore.get(isCollaboratingAtom)!;

  hasActiveRoomSession = () => !!this.portal.socket;

  private setIsCollaborating = (isCollaborating: boolean) => {
    appJotaiStore.set(isCollaboratingAtom, isCollaborating);
  };

  private onUnload = () => {
    this.destroySocketClient({ isUnload: true });
  };

  private beforeUnload = withBatchedUpdates((event: BeforeUnloadEvent) => {
    const syncableElements = getSyncableElements(
      this.getSceneElementsIncludingDeleted(),
    );

    // a read-only member never saves the room, so its scene never counts as
    // saved: asking "leave site?" blocked the reload that opens the edit
    // link in the same tab (RD-658), and nothing of theirs can be lost
    if (
      this.isCollaborating() &&
      !this.isReadOnly &&
      (this.fileManager.shouldPreventUnload(syncableElements) ||
        !isSavedToFirebase(this.portal, syncableElements))
    ) {
      // this won't run in time if user decides to leave the site, but
      //  the purpose is to run in immediately after user decides to stay
      this.saveCollabRoomToFirebase(syncableElements);

      if (import.meta.env.VITE_APP_DISABLE_PREVENT_UNLOAD !== "true") {
        preventUnload(event);
      } else {
        console.warn(
          "preventing unload disabled (VITE_APP_DISABLE_PREVENT_UNLOAD)",
        );
      }
    }
  });

  /** Returns whether the given scene is stored in the room. */
  saveCollabRoomToFirebase = async (
    syncableElements: readonly SyncableExcalidrawElement[],
  ): Promise<boolean> => {
    syncableElements = cloneJSON(syncableElements);
    try {
      const storedElements = await saveToFirebase(
        this.portal,
        syncableElements,
        this.excalidrawAPI.getAppState(),
      );
      // null means either "already stored" or "the write was rejected"
      const isStored =
        !!storedElements || isSavedToFirebase(this.portal, syncableElements);

      this.resetErrorIndicator();

      if (this.isCollaborating() && storedElements) {
        this.handleRemoteSceneUpdate(this._reconcileElements(storedElements));
      }
      return isStored;
    } catch (error: any) {
      if (error instanceof CollaborationClosedError) {
        if (this.isCollaborating()) {
          await this.handleClosedCollaboration();
        }
        return false;
      }

      const errorMessage = /is longer than.*?bytes/.test(error.message)
        ? t("errors.collabSaveFailed_sizeExceeded")
        : t("errors.collabSaveFailed");

      if (
        !this.state.dialogNotifiedErrors[errorMessage] ||
        !this.isCollaborating()
      ) {
        this.setErrorDialog(errorMessage);
        this.setState({
          dialogNotifiedErrors: {
            ...this.state.dialogNotifiedErrors,
            [errorMessage]: true,
          },
        });
      }

      if (this.isCollaborating()) {
        this.setErrorIndicator(errorMessage);
      }

      console.error(error);
      return false;
    }
  };

  private saveCurrentSceneAsDraft = async (
    preferredBoardId?: string | null,
  ) => {
    const activeBoard = appJotaiStore.get(activeBoardAtom);
    const appState = this.excalidrawAPI.getAppState();
    const record = await DrawingsStore.save(
      {
        name:
          activeBoard?.name ||
          (preferredBoardId ? null : t("app.sharedDraftName")),
        elements: this.excalidrawAPI.getSceneElements(),
        files: this.excalidrawAPI.getFiles(),
        appState: {
          viewBackgroundColor: appState.viewBackgroundColor,
        },
        thumbnail: null,
        collabLink: null,
        userId: getCurrentUser()?.id,
      },
      preferredBoardId ?? undefined,
    );

    appJotaiStore.set(activeBoardAtom, {
      id: record.id,
      name: record.name,
    });

    return record;
  };

  private notifyCollaboratorsCollaborationClosed = async () => {
    if (!this.isOwnerSession || !this.portal.roomId || !this.portal.roomKey) {
      return;
    }

    try {
      await this.portal.broadcastCollaborationClosed();
    } catch (error) {
      console.error("Failed to notify collaborators about closed room:", error);
    }
  };

  stopCollaboration = async (keepRemoteState = true, saveDraft = false) => {
    if (keepRemoteState) {
      // deleting lives in the main menu ("Eliminar tablero") with its own
      // confirmation, so stopping always keeps a copy
      const confirmed = await appDialog.confirm({
        title: t("roomDialog.button_stopSession"),
        text: t("alerts.collabStopChoicePrompt"),
        confirmButtonText: t("app.stopAndSave"),
        icon: "warning",
      });
      if (!confirmed) {
        return false;
      }
      saveDraft = true;
    }

    const closeLoading = keepRemoteState
      ? appDialog.loading(
          t(this.isOwnerSession ? "app.stoppingSession" : "app.leavingSession"),
        )
      : undefined;
    try {
      return await this.performStopCollaboration(
        keepRemoteState,
        saveDraft,
        false,
      );
    } finally {
      closeLoading?.();
    }
  };

  // owner only: closes the room for everyone and deletes the board.
  // The caller confirms first.
  deleteSharedBoard = async () => {
    const closeLoading = appDialog.loading(t("app.stoppingSession"));
    try {
      return await this.performStopCollaboration(true, false, true);
    } finally {
      closeLoading();
    }
  };

  private performStopCollaboration = async (
    keepRemoteState: boolean,
    saveDraft: boolean,
    discardBoard: boolean,
  ) => {
    const roomId = this.portal.roomId;
    const roomKey = this.portal.roomKey;
    const activeBoard = appJotaiStore.get(activeBoardAtom);
    const wasOwnerSession = this.isOwnerSession;
    let didStop = false;
    let didCloseSharedBoard = false;

    this.queueBroadcastAllElements.cancel();
    this.queueSaveToFirebase.cancel();
    this.loadImageFiles.cancel();
    this.resetErrorIndicator(true);

    const saveRemoteStateBeforeStop = async (): Promise<boolean> => {
      // close_shared_board deletes the owner's room right after, so saving it
      // first only delays everyone leaving
      if (wasOwnerSession) {
        return true;
      }
      await this.saveCollabRoomToFirebase(
        getSyncableElements(
          this.excalidrawAPI.getSceneElementsIncludingDeleted(),
        ),
      );
      return !this.isHandlingClosedCollaboration;
    };

    // closing the shared board deletes its comments: keep them in the board
    // that stays (RD-588)
    const keepCommentsIn = async (boardId: string | null | undefined) => {
      if (!boardId || !roomId || !roomKey || discardBoard || !saveDraft) {
        return;
      }
      try {
        const sharedBoard = await SharedBoardsStore.getByRoom(roomId, roomKey);
        if (sharedBoard) {
          await CommentsStore.copySharedToBoard(sharedBoard.id, boardId);
        }
      } catch (error) {
        console.error("Failed to keep the comments of the session:", error);
      }
    };

    const closeSharedBoardBeforeStop = async (): Promise<boolean> => {
      if (!wasOwnerSession || !roomId || !roomKey || didCloseSharedBoard) {
        return true;
      }

      try {
        await keepCommentsIn(activeBoard?.id);
        await SharedBoardsStore.closeByRoom(roomId, roomKey);
        removeOwnedRoom(roomId);
        didCloseSharedBoard = true;
        return true;
      } catch (error) {
        console.error("Failed to close shared board on stop:", error);
        this.setErrorDialog(
          getErrorMessage(error, t("errors.collabSaveFailed")),
        );
        return false;
      }
    };

    if (this.portal.socket && this.fallbackInitializationHandler) {
      this.portal.socket.off(
        "connect_error",
        this.fallbackInitializationHandler,
      );
    }

    if (!keepRemoteState) {
      if (!(await saveRemoteStateBeforeStop())) {
        return true;
      }
      if (!(await closeSharedBoardBeforeStop())) {
        return false;
      }
      if (!this.isOwnerSession && !saveDraft) {
        dashboardState.setAutoSaveSuppressed(true);
      }
      LocalData.fileStorage.reset();
      await this.notifyCollaboratorsCollaborationClosed();
      this.destroySocketClient();
      didStop = true;
    } else {
      // hack to ensure that we prefer we disregard any new browser state
      // that could have been saved in other tabs while we were collaborating
      resetBrowserStateVersions();

      // keep autosave off until the draft below has a board id, otherwise it
      // can race us and create a second board
      dashboardState.setAutoSaveSuppressed(true);
      if (!(await saveRemoteStateBeforeStop())) {
        return true;
      }
      if (!(await closeSharedBoardBeforeStop())) {
        return false;
      }
      clearCollaborationUrl();
      await this.notifyCollaboratorsCollaborationClosed();
      this.destroySocketClient();

      LocalData.fileStorage.reset();

      const elements = this.excalidrawAPI
        .getSceneElementsIncludingDeleted()
        .map((element) => {
          if (isImageElement(element) && element.status === "saved") {
            return newElementWith(element, { status: "pending" });
          }
          return element;
        });

      this.excalidrawAPI.updateScene({
        elements,
        captureUpdate: CaptureUpdateAction.NEVER,
      });
      didStop = true;
    }

    let draftRecordId: string | null = null;
    if (didStop && saveDraft) {
      await LocalData.saveImmediate(
        this.excalidrawAPI.getSceneElementsIncludingDeleted(),
        this.excalidrawAPI.getAppState(),
        this.excalidrawAPI.getFiles(),
      );

      try {
        const draftRecord = await this.saveCurrentSceneAsDraft(activeBoard?.id);
        draftRecordId = draftRecord.id;
        if (keepRemoteState) {
          dashboardState.setAutoSaveSuppressed(false);
          // regular autosave also regenerates the dashboard thumbnail
          void dashboardState.flushAutoSave();
        }
      } catch (error) {
        console.error("Failed to save shared board draft on stop:", error);
      }
    }

    // Convert the current board back to local-only:
    // - remove membership/publication from shared boards
    // - clear persisted collaboration link from the private board record
    if (didStop && roomId && roomKey) {
      try {
        if (wasOwnerSession && !didCloseSharedBoard) {
          await keepCommentsIn(draftRecordId ?? activeBoard?.id);
          await SharedBoardsStore.closeByRoom(roomId, roomKey);
          removeOwnedRoom(roomId);
        } else if (!wasOwnerSession) {
          // a guest's own copy keeps the comments too
          await keepCommentsIn(draftRecordId);
          await SharedBoardsStore.leaveByRoom(roomId, roomKey);
          removeOwnedRoom(roomId);
        }
      } catch (error) {
        console.error("Failed to close shared board on stop:", error);
      }
    }
    if (didStop && discardBoard) {
      // "stop and delete": drop every private copy of this session and leave
      // the editor, since there's no board left to keep working on
      const boardIdsToDelete = new Set<string>();
      if (wasOwnerSession) {
        if (roomId) {
          const linkedIds = await DrawingsStore.getIdsByRoom(roomId).catch(
            (error) => {
              console.error("Failed to resolve boards linked to room:", error);
              return [];
            },
          );
          linkedIds.forEach((id) => boardIdsToDelete.add(id));
        }
        if (activeBoard?.id) {
          boardIdsToDelete.add(activeBoard.id);
        }
      }
      await Promise.all(
        [...boardIdsToDelete].map((id) =>
          DrawingsStore.delete(id).catch((error) => {
            console.error("Failed to delete board on stop:", error);
          }),
        ),
      );
      appJotaiStore.set(activeBoardAtom, { id: null, name: null });
      dashboardState.getOnBack()?.();
      return didStop;
    }

    if (didStop && saveDraft && roomId) {
      DrawingsStore.normalizeAfterStoppingRoom(
        roomId,
        draftRecordId ?? activeBoard?.id,
      )
        .catch((error) => {
          console.error(
            "Failed to normalize local board after stopping collaboration:",
            error,
          );
        })
        .then((keptBoardId) => {
          if (!keptBoardId) {
            return;
          }
          const current = appJotaiStore.get(activeBoardAtom);
          if (current?.id !== keptBoardId) {
            appJotaiStore.set(activeBoardAtom, {
              id: keptBoardId,
              name: current?.name ?? activeBoard?.name ?? null,
            });
          }
        });
    } else if (didStop && activeBoard?.id) {
      DrawingsStore.setCollabLink(activeBoard.id, null).catch((error) => {
        console.error(
          "Failed to clear board collaboration link on stop:",
          error,
        );
      });
    }
    return didStop;
  };

  flushCollaboration = async (): Promise<boolean> => {
    await this.queueBroadcastAllElements.flush();
    this.queueSaveToFirebase.cancel();
    return this.saveCollabRoomToFirebase(
      getSyncableElements(
        this.excalidrawAPI.getSceneElementsIncludingDeleted(),
      ),
    );
  };

  /**
   * The owner can close the room (or remove a member) from the dashboard,
   * where there's no socket to broadcast COLLABORATION_CLOSED, so an idle
   * participant would never find out. Check the room state periodically and
   * whenever the tab becomes visible again. Errors are ignored: only a
   * confirmed closed/no_access status ends the session.
   */
  private startRoomStatusWatch = () => {
    this.stopRoomStatusWatch();
    this.roomStatusIntervalId = window.setInterval(
      this.checkRoomStatus,
      ROOM_STATUS_CHECK_INTERVAL,
    );
    document.addEventListener(
      EVENT.VISIBILITY_CHANGE,
      this.onRoomStatusVisibilityChange,
    );
  };

  private stopRoomStatusWatch = () => {
    if (this.roomStatusIntervalId) {
      window.clearInterval(this.roomStatusIntervalId);
      this.roomStatusIntervalId = null;
    }
    document.removeEventListener(
      EVENT.VISIBILITY_CHANGE,
      this.onRoomStatusVisibilityChange,
    );
  };

  private onRoomStatusVisibilityChange = () => {
    if (!document.hidden) {
      void this.checkRoomStatus();
    }
  };

  notifyMembersChanged = () => {
    if (this.portal.socket) {
      void this.portal.broadcastMembersChanged();
    }
  };

  private membersChangedPending = false;

  /** Sends the MEMBERS_CHANGED queued while joining, once the socket can
   *  broadcast (RD-658). */
  private flushMembersChanged = () => {
    if (this.membersChangedPending && this.portal.isOpen()) {
      this.membersChangedPending = false;
      this.notifyMembersChanged();
    }
  };

  notifyCommentsChanged = () => {
    if (this.portal.socket) {
      void this.portal.broadcastCommentsChanged();
    }
  };

  private roomStatusCheckRunning = false;
  private roomStatusRecheck = false;

  // one check at a time; a request that arrives meanwhile (e.g. the owner's
  // MEMBERS_CHANGED) runs once more after it, so it never reads stale access
  private checkRoomStatus = async () => {
    if (this.roomStatusCheckRunning) {
      this.roomStatusRecheck = true;
      return;
    }
    this.roomStatusCheckRunning = true;
    try {
      do {
        this.roomStatusRecheck = false;
        await this.checkRoomStatusOnce();
      } while (this.roomStatusRecheck);
    } finally {
      this.roomStatusCheckRunning = false;
    }
  };

  private checkRoomStatusOnce = async () => {
    const { roomId, roomKey } = this.portal;
    if (
      !roomId ||
      !roomKey ||
      document.hidden ||
      !window.navigator.onLine ||
      this.isHandlingClosedCollaboration
    ) {
      return;
    }
    try {
      const status = await SharedBoardsStore.getRoomStatus(roomId, roomKey);
      if (status !== "active" && this.portal.roomId === roomId) {
        await this.handleClosedCollaboration();
        return;
      }
      await this.syncReadOnlyWithOwner(roomId, roomKey, { notify: true });
    } catch (error) {
      console.warn("Shared room status check failed:", error);
    }
  };

  /** The owner can switch a member between editing and view only from the
   *  share dialog (RD-602); the member's stored permission wins over the
   *  link they joined with. */
  private syncReadOnlyWithOwner = async (
    roomId: string,
    roomKey: string,
    opts?: { notify?: boolean },
  ) => {
    if (this.isOwnerSession) {
      return;
    }
    const member = await SharedBoardsStore.getCurrentMemberByRoom(
      roomId,
      roomKey,
    );
    if (
      !member ||
      member.readOnly === this.isReadOnly ||
      this.portal.roomId !== roomId
    ) {
      return;
    }
    this.isReadOnly = member.readOnly;
    appJotaiStore.set(isReadOnlySessionAtom, member.readOnly);
    this.excalidrawAPI.updateScene({
      appState: { viewModeEnabled: member.readOnly },
      captureUpdate: CaptureUpdateAction.NEVER,
    });
    if (opts?.notify) {
      void appDialog.toast({
        title: t(
          member.readOnly
            ? "app.permissionChangedToViewOnly"
            : "app.permissionChangedToEdit",
        ),
      });
    }
  };

  private handleClosedCollaboration = async () => {
    if (this.isHandlingClosedCollaboration) {
      return;
    }

    this.isHandlingClosedCollaboration = true;
    const roomId = this.portal.roomId;
    const roomKey = this.portal.roomKey;
    let wasRemoved = false;

    // Every "closed" signal is confirmed with the backend first: a failed
    // request (expired session after the tab slept, network blip, 5xx) used
    // to be read as a closed room, which showed this modal at random and
    // removed the user from a board that was still live.
    if (roomId && roomKey) {
      let status: SharedRoomStatus | null = null;
      try {
        status = await SharedBoardsStore.getRoomStatus(roomId, roomKey);
      } catch (error) {
        console.warn(
          "Could not confirm the shared room state; keeping the session:",
          error,
        );
      }
      if (status === null || status === "active") {
        this.isHandlingClosedCollaboration = false;
        return;
      }
      wasRemoved = status === "no_access";
    }

    dashboardState.setAutoSaveSuppressed(true);
    this.queueBroadcastAllElements.cancel();
    this.queueSaveToFirebase.cancel();
    this.loadImageFiles.cancel();
    this.resetErrorIndicator(true);

    resetBrowserStateVersions();
    clearCollaborationUrl();
    LocalData.fileStorage.reset();
    this.destroySocketClient();
    appJotaiStore.set(activeBoardAtom, { id: null, name: null });
    await appDialog.alert({
      title: t(
        wasRemoved
          ? "app.removedFromBoardTitle"
          : "app.collaborationClosedTitle",
      ),
      text: t(
        wasRemoved ? "app.removedFromBoardText" : "app.collaborationClosedText",
      ),
      icon: "warning",
    });
    if (roomId) {
      removeOwnedRoom(roomId);
    }
    dashboardState.getOnBack()?.();
  };

  private handleUnavailableCollaborationLink = async (opts?: {
    /** the backend couldn't be reached, so the room state is unknown */
    unreachable?: boolean;
    /** the owner removed the user from the board (RD-602) */
    removed?: boolean;
  }) => {
    if (this.isHandlingClosedCollaboration) {
      return;
    }

    this.isHandlingClosedCollaboration = true;
    dashboardState.setAutoSaveSuppressed(true);
    resetBrowserStateVersions();
    clearCollaborationUrl();
    LocalData.fileStorage.reset();
    this.destroySocketClient();
    appJotaiStore.set(activeBoardAtom, { id: null, name: null });
    await appDialog.alert(
      opts?.unreachable
        ? {
            title: t("app.collaborationUnreachableTitle"),
            text: t("serverErrors.network"),
            icon: "error",
          }
        : opts?.removed
        ? {
            title: t("app.removedFromBoardTitle"),
            text: t("app.removedFromBoardText"),
            icon: "warning",
          }
        : {
            title: t("app.collaborationClosedTitle"),
            text: t("app.collaborationClosedText"),
            icon: "warning",
          },
    );
    dashboardState.getOnBack()?.();
  };

  private destroySocketClient = (opts?: {
    isUnload?: boolean;
    skipStateUpdate?: boolean;
  }) => {
    this.lastBroadcastedOrReceivedSceneVersion = -1;
    this.isReadOnly = false;
    this.isOwnerSession = false;
    appJotaiStore.set(isOwnerAtom, false);
    appJotaiStore.set(isReadOnlySessionAtom, false);
    this.portal.close();
    this.fileManager.reset();
    this.disposeIdleDetector();
    this.stopInactivityWatch();
    this.stopRoomStatusWatch();
    if (!opts?.isUnload) {
      this.setIsCollaborating(false);
      if (opts?.skipStateUpdate) {
        appJotaiStore.set(activeRoomLinkAtom, null);
      } else {
        this.setActiveRoomLink(null);
      }
      this.collaborators = new Map();
      this.excalidrawAPI.updateScene({
        collaborators: this.collaborators,
      });
      LocalData.resumeSave("collaboration");
    }
  };

  private fetchImageFilesFromFirebase = async (opts: {
    elements: readonly ExcalidrawElement[];
    /**
     * Indicates whether to fetch files that are errored or pending and older
     * than 10 seconds.
     *
     * Use this as a mechanism to fetch files which may be ok but for some
     * reason their status was not updated correctly.
     */
    forceFetchFiles?: boolean;
  }) => {
    const unfetchedImages = opts.elements
      .filter((element) => {
        if (!isInitializedImageElement(element) || element.isDeleted) {
          return false;
        }

        if (opts.forceFetchFiles) {
          return (
            !this.fileManager.isFileSaved(element.fileId) &&
            !this.fileManager.isFileFetching(element.fileId) &&
            (element.status !== "pending" ||
              Date.now() - element.updated > 10000)
          );
        }

        return (
          !this.fileManager.isFileTracked(element.fileId) &&
          element.status === "saved"
        );
      })
      .map((element) => (element as InitializedExcalidrawImageElement).fileId);

    return await this.fileManager.getFiles(unfetchedImages);
  };

  private decryptPayload = async (
    iv: Uint8Array<ArrayBuffer>,
    encryptedData: ArrayBuffer,
    decryptionKey: string,
  ): Promise<ValueOf<SocketUpdateDataSource>> => {
    try {
      const decrypted = await decryptData(iv, encryptedData, decryptionKey);

      const decodedData = new TextDecoder("utf-8").decode(
        new Uint8Array(decrypted),
      );
      return JSON.parse(decodedData);
    } catch (error) {
      await appDialog.error(t("alerts.decryptFailed"));
      console.error(error);
      return {
        type: WS_SUBTYPES.INVALID_RESPONSE,
      };
    }
  };

  private fallbackInitializationHandler: null | (() => any) = null;

  startCollaboration = async (
    existingRoomLinkData: null | {
      roomId: string;
      roomKey: string;
      readOnly?: boolean;
      editToken?: string | null;
    },
  ) => {
    if (!getCurrentUser()?.username && !this.getUsername()) {
      import("@excalidraw/random-username").then(({ getRandomUsername }) => {
        const username = getRandomUsername();
        this.setUsername(username);
      });
    }

    if (this.portal.socket) {
      return null;
    }

    let roomId;
    let roomKey;

    if (existingRoomLinkData) {
      ({ roomId, roomKey } = existingRoomLinkData);
    } else {
      ({ roomId, roomKey } = await generateCollaborationLinkData());
      window.history.pushState(
        {},
        APP_NAME,
        getCollaborationLink({ roomId, roomKey }),
      );
    }

    // TODO: `ImportedDataState` type here seems abused
    const scenePromise = resolvablePromise<
      | (ImportedDataState & { elements: readonly OrderedExcalidrawElement[] })
      | null
    >();

    this.isReadOnly = existingRoomLinkData?.readOnly ?? false;
    if (existingRoomLinkData === null) {
      addOwnedRoom(roomId);
      this.isOwnerSession = true;
    } else {
      this.isOwnerSession = getOwnedRooms().has(roomId);
    }
    appJotaiStore.set(isOwnerAtom, this.isOwnerSession);
    appJotaiStore.set(isReadOnlySessionAtom, this.isReadOnly);

    this.setIsCollaborating(true);
    LocalData.pauseSave("collaboration");

    const activeBoard = appJotaiStore.get(activeBoardAtom);
    const defaultUsername =
      getCurrentUser()?.username || this.getUsername() || "Usuario";
    let username = defaultUsername;

    if (existingRoomLinkData) {
      const roomUsername =
        await SharedBoardsStore.getCurrentMemberUsernameByRoom(
          roomId,
          roomKey,
        ).catch((error) => {
          console.warn("Failed to load shared board username:", error);
          return null;
        });
      username = roomUsername || defaultUsername;
    }
    this.setUsername(username);

    // Publish/join the shared-board record before any first save or room
    // initialization check runs, so a newly-created room isn't mistaken for a
    // previously-closed one while backend records are still being created.
    if (existingRoomLinkData) {
      let joined: boolean;
      try {
        joined = await SharedBoardsStore.joinExisting({
          roomId,
          roomKey,
          username,
          readOnly: this.isReadOnly,
          editToken: existingRoomLinkData.editToken,
        });
      } catch (error) {
        // couldn't reach the backend: the room may well be open, so say so
        // instead of reporting it as closed
        console.error("Failed to join shared board:", error);
        await this.handleUnavailableCollaborationLink({ unreachable: true });
        return null;
      }
      if (!joined) {
        const status = await SharedBoardsStore.getRoomStatus(
          roomId,
          roomKey,
        ).catch(() => null);
        // only call it closed when the backend says so: a room that is still
        // active (the join request failed) or whose state is unknown gets the
        // connection error instead
        await this.handleUnavailableCollaborationLink(
          status === "closed" || status === "no_access"
            ? { removed: status === "no_access" }
            : { unreachable: true },
        );
        return null;
      }
      // a permission set by the owner wins over the link used (RD-602)
      if (!this.isOwnerSession) {
        const member = await SharedBoardsStore.getCurrentMemberByRoom(
          roomId,
          roomKey,
        ).catch(() => null);
        if (member) {
          this.isReadOnly = member.readOnly;
          appJotaiStore.set(isReadOnlySessionAtom, member.readOnly);
        }
        // RD-658: the edit link may have lifted a read-only; tell the room
        // so the owner's "People on the board" and this user's other tabs
        // read the access again
        this.membersChangedPending = !!existingRoomLinkData.editToken;
      }
    } else {
      const isPublished = await SharedBoardsStore.joinOrCreate({
        roomId,
        roomKey,
        name: activeBoard?.name || t("app.sharedBoardName"),
        username,
      }).catch((error) => {
        console.error("Failed to publish shared board:", error);
        return false;
      });
      if (activeBoard?.id) {
        // the board's comments move along with it into the room (RD-646)
        if (isPublished) {
          await SharedBoardsStore.getByRoom(roomId, roomKey)
            .then(
              (sharedBoard) =>
                sharedBoard &&
                CommentsStore.copyBoardToShared(
                  activeBoard.id!,
                  sharedBoard.id,
                ),
            )
            .catch((error) => {
              console.error("Failed to copy board comments:", error);
            });
        }
        DrawingsStore.setCollabLink(
          activeBoard.id,
          getCollaborationLink({ roomId, roomKey }),
        ).catch((error) => {
          console.error("Failed to persist collaboration link:", error);
        });
      }
    }

    const { default: socketIOClient } = await import(
      /* webpackChunkName: "socketIoClient" */ "socket.io-client"
    );

    const fallbackInitializationHandler = () => {
      this.initializeRoom({
        roomLinkData: existingRoomLinkData,
        fetchScene: true,
      }).then((scene) => {
        scenePromise.resolve(scene);
      });
    };
    this.fallbackInitializationHandler = fallbackInitializationHandler;

    try {
      this.portal.socket = this.portal.open(
        socketIOClient(import.meta.env.VITE_APP_WS_SERVER_URL, {
          transports: ["websocket", "polling"],
        }),
        roomId,
        roomKey,
      );

      this.portal.socket.once("connect_error", fallbackInitializationHandler);
    } catch (error: any) {
      console.error(error);
      this.setErrorDialog(getErrorMessage(error));
      return null;
    }

    if (existingRoomLinkData) {
      // when joining existing room, don't merge it with current scene data
      this.excalidrawAPI.resetScene();
    } else {
      const elements = this.excalidrawAPI.getSceneElements().map((element) => {
        if (isImageElement(element) && element.status === "saved") {
          return newElementWith(element, { status: "pending" });
        }
        return element;
      });
      // remove deleted elements from elements array to ensure we don't
      // expose potentially sensitive user data in case user manually deletes
      // existing elements (or clears scene), which would otherwise be persisted
      // to database even if deleted before creating the room.
      this.excalidrawAPI.updateScene({
        elements,
        captureUpdate: CaptureUpdateAction.NEVER,
      });

      this.saveCollabRoomToFirebase(getSyncableElements(elements));
    }

    // fallback in case you're not alone in the room but still don't receive
    // initial SCENE_INIT message
    this.socketInitializationTimer = window.setTimeout(
      fallbackInitializationHandler,
      INITIAL_SCENE_UPDATE_TIMEOUT,
    );

    // All socket listeners are moving to Portal
    this.portal.socket.on(
      "client-broadcast",
      async (encryptedData: ArrayBuffer, iv: Uint8Array<ArrayBuffer>) => {
        if (!this.portal.roomKey) {
          return;
        }

        const decryptedData = await this.decryptPayload(
          iv,
          encryptedData,
          this.portal.roomKey,
        );

        switch (decryptedData.type) {
          case WS_SUBTYPES.INVALID_RESPONSE:
            return;
          case WS_SUBTYPES.INIT: {
            if (!this.portal.socketInitialized) {
              this.initializeRoom({ fetchScene: false });
              const remoteElements = toBrandedType<
                readonly RemoteExcalidrawElement[]
              >(decryptedData.payload.elements);
              const reconciledElements =
                this._reconcileElements(remoteElements);
              this.handleRemoteSceneUpdate(reconciledElements);
              // noop if already resolved via init from firebase
              scenePromise.resolve({
                elements: reconciledElements,
                scrollToContent: true,
              });
            }
            break;
          }
          case WS_SUBTYPES.UPDATE:
            this.handleRemoteSceneUpdate(
              this._reconcileElements(
                toBrandedType<readonly RemoteExcalidrawElement[]>(
                  decryptedData.payload.elements,
                ),
              ),
            );
            break;
          case WS_SUBTYPES.COLLABORATION_CLOSED:
            await this.handleClosedCollaboration();
            break;
          case WS_SUBTYPES.COMMENTS_CHANGED:
            // only a hint: the comments are read again from the backend
            appJotaiStore.set(commentsChangedAtAtom, Date.now());
            break;
          case WS_SUBTYPES.MEMBERS_CHANGED:
            // only a hint: the access is read again from the backend
            appJotaiStore.set(membersChangedAtAtom, Date.now());
            await this.checkRoomStatus();
            break;
          case WS_SUBTYPES.MOUSE_LOCATION: {
            const { id, pointer, button, username, selectedElementIds } =
              decryptedData.payload;

            const socketId: SocketUpdateDataSource["MOUSE_LOCATION"]["payload"]["socketId"] =
              decryptedData.payload.socketId ||
              // @ts-ignore legacy, see #2094 (#2097)
              decryptedData.payload.socketID;

            this.updateCollaborator(socketId, {
              id,
              pointer,
              button,
              selectedElementIds,
              username,
            });

            break;
          }

          case WS_SUBTYPES.USER_VISIBLE_SCENE_BOUNDS: {
            const { sceneBounds, socketId } = decryptedData.payload;

            const appState = this.excalidrawAPI.getAppState();

            // we're not following the user
            // (shouldn't happen, but could be late message or bug upstream)
            if (appState.userToFollow?.socketId !== socketId) {
              console.warn(
                `receiving remote client's (from ${socketId}) viewport bounds even though we're not subscribed to it!`,
              );
              return;
            }

            // cross-follow case, ignore updates in this case
            if (
              appState.userToFollow &&
              appState.followedBy.has(appState.userToFollow.socketId)
            ) {
              return;
            }

            this.excalidrawAPI.updateScene({
              appState: zoomToFitBounds({
                appState,
                bounds: sceneBounds,
                fitToViewport: true,
                viewportZoomFactor: 1,
              }).appState,
            });

            break;
          }

          case WS_SUBTYPES.IDLE_STATUS: {
            const { id, userState, socketId, username } = decryptedData.payload;
            this.updateCollaborator(socketId, {
              id,
              userState,
              username,
            });
            break;
          }
          case WS_SUBTYPES.USERNAME_UPDATE: {
            const { id, socketId, username } = decryptedData.payload;
            this.updateCollaborator(socketId, {
              id,
              username,
            });
            break;
          }

          default: {
            assertNever(decryptedData, null);
          }
        }
      },
    );

    this.startRoomStatusWatch();

    this.portal.socket.on("first-in-room", async () => {
      if (this.portal.socket) {
        this.portal.socket.off("first-in-room");
      }
      const sceneData = await this.initializeRoom({
        fetchScene: true,
        roomLinkData: existingRoomLinkData,
      });
      scenePromise.resolve(sceneData);
    });

    this.portal.socket.on(
      WS_EVENTS.USER_FOLLOW_ROOM_CHANGE,
      (followedBy: SocketId[]) => {
        this.excalidrawAPI.updateScene({
          appState: { followedBy: new Set(followedBy) },
        });

        this.relayVisibleSceneBounds({ force: true });
      },
    );

    this.initializeIdleDetector();
    this.startInactivityWatch();

    // If joining an existing room and localStorage didn't confirm ownership,
    // do a fast server check so the Share dialog shows the correct buttons.
    if (existingRoomLinkData !== null && !this.isOwnerSession) {
      try {
        const owned = await SharedBoardsStore.isOwnedByCurrentUser(
          roomId,
          roomKey,
        );
        if (owned) {
          this.isOwnerSession = true;
          addOwnedRoom(roomId);
          appJotaiStore.set(isOwnerAtom, true);
        }
      } catch {
        // keep non-owner state on error
      }
    }

    // Owner reopening their room from the dashboard arrives without a board
    // id. Re-attach the private board linked to this room, otherwise autosave
    // creates a second board once the session is stopped.
    const currentBoard = appJotaiStore.get(activeBoardAtom);
    if (this.isOwnerSession && !currentBoard.id) {
      const [linkedBoardId] = await DrawingsStore.getIdsByRoom(roomId).catch(
        (error) => {
          console.error("Failed to resolve board linked to room:", error);
          return [];
        },
      );
      if (linkedBoardId && !appJotaiStore.get(activeBoardAtom).id) {
        appJotaiStore.set(activeBoardAtom, {
          id: linkedBoardId,
          name: appJotaiStore.get(activeBoardAtom).name,
        });
      }
    }

    this.setActiveRoomLink(window.location.href);

    if (this.isReadOnly) {
      this.excalidrawAPI.updateScene({
        appState: { viewModeEnabled: true },
        captureUpdate: CaptureUpdateAction.NEVER,
      });
    }

    return scenePromise;
  };

  private initializeRoom = async ({
    fetchScene,
    roomLinkData,
  }:
    | {
        fetchScene: true;
        roomLinkData: { roomId: string; roomKey: string } | null;
      }
    | { fetchScene: false; roomLinkData?: null }) => {
    clearTimeout(this.socketInitializationTimer!);
    if (this.portal.socket && this.fallbackInitializationHandler) {
      this.portal.socket.off(
        "connect_error",
        this.fallbackInitializationHandler,
      );
    }
    if (fetchScene && roomLinkData && this.portal.socket) {
      this.excalidrawAPI.resetScene();

      try {
        const elements = await loadFromFirebase(
          roomLinkData.roomId,
          roomLinkData.roomKey,
          this.portal.socket,
        );
        if (elements !== null) {
          this.setLastBroadcastedOrReceivedSceneVersion(
            getSceneVersion(elements),
          );

          return {
            elements,
            scrollToContent: true,
          };
        }

        // no saved scene yet: only end the session when the backend
        // confirms the room is gone (handleClosedCollaboration re-checks)
        const status = await SharedBoardsStore.getRoomStatus(
          roomLinkData.roomId,
          roomLinkData.roomKey,
        );
        if (status !== "active") {
          await this.handleClosedCollaboration();
        }
      } catch (error: any) {
        if (error instanceof CollaborationClosedError) {
          await this.handleClosedCollaboration();
          return null;
        }
        // log the error and move on. other peers will sync us the scene.
        console.error(error);
      } finally {
        this.portal.socketInitialized = true;
        this.flushMembersChanged();
      }
    } else {
      this.portal.socketInitialized = true;
      this.flushMembersChanged();
    }
    return null;
  };

  private _reconcileElements = (
    remoteElements: readonly RemoteExcalidrawElement[],
  ): ReconciledExcalidrawElement[] => {
    const appState = this.excalidrawAPI.getAppState();

    const existingElements = this.getSceneElementsIncludingDeleted();

    // NOTE ideally we restore _after_ reconciliation but we can't do that
    // as we'd regenerate even elements such as appState.newElement which would
    // break the state
    remoteElements = restoreElements(remoteElements, existingElements);

    let reconciledElements = reconcileElements(
      existingElements,
      remoteElements,
      appState,
    );

    reconciledElements = bumpElementVersions(
      reconciledElements,
      existingElements,
    );

    // Avoid broadcasting to the rest of the collaborators the scene
    // we just received!
    // Note: this needs to be set before updating the scene as it
    // synchronously calls render.
    this.setLastBroadcastedOrReceivedSceneVersion(
      getSceneVersion(reconciledElements),
    );

    return reconciledElements;
  };

  private loadImageFiles = throttle(async () => {
    const { loadedFiles, erroredFiles } =
      await this.fetchImageFilesFromFirebase({
        elements: this.excalidrawAPI.getSceneElementsIncludingDeleted(),
      });

    this.excalidrawAPI.addFiles(loadedFiles);

    updateStaleImageStatuses({
      excalidrawAPI: this.excalidrawAPI,
      erroredFiles,
      elements: this.excalidrawAPI.getSceneElementsIncludingDeleted(),
    });

    if (erroredFiles.size) {
      if (this.imageRetryTimeoutId) {
        window.clearTimeout(this.imageRetryTimeoutId);
      }
      // A collaborator may receive the image element before the uploader has
      // finished persisting the binary payload. Retry shortly after.
      this.imageRetryTimeoutId = window.setTimeout(() => {
        this.imageRetryTimeoutId = null;
        void this.fetchImageFilesFromFirebase({
          elements: this.excalidrawAPI.getSceneElementsIncludingDeleted(),
          forceFetchFiles: true,
        }).then(({ loadedFiles, erroredFiles }) => {
          this.excalidrawAPI.addFiles(loadedFiles);
          updateStaleImageStatuses({
            excalidrawAPI: this.excalidrawAPI,
            erroredFiles,
            elements: this.excalidrawAPI.getSceneElementsIncludingDeleted(),
          });
        });
      }, 1500);
    }
  }, LOAD_IMAGES_TIMEOUT);

  private handleRemoteSceneUpdate = (
    elements: ReconciledExcalidrawElement[],
  ) => {
    this.excalidrawAPI.updateScene({
      elements,
      captureUpdate: CaptureUpdateAction.NEVER,
    });

    this.loadImageFiles();
  };

  private onPointerMove = () => {
    if (this.idleTimeoutId) {
      window.clearTimeout(this.idleTimeoutId);
      this.idleTimeoutId = null;
    }

    this.idleTimeoutId = window.setTimeout(this.reportIdle, IDLE_THRESHOLD);

    if (!this.activeIntervalId) {
      this.activeIntervalId = window.setInterval(
        this.reportActive,
        ACTIVE_THRESHOLD,
      );
    }
  };

  private onVisibilityChange = () => {
    if (document.hidden) {
      if (this.idleTimeoutId) {
        window.clearTimeout(this.idleTimeoutId);
        this.idleTimeoutId = null;
      }
      if (this.activeIntervalId) {
        window.clearInterval(this.activeIntervalId);
        this.activeIntervalId = null;
      }
      this.onIdleStateChange(UserIdleState.AWAY);
    } else {
      this.idleTimeoutId = window.setTimeout(this.reportIdle, IDLE_THRESHOLD);
      this.activeIntervalId = window.setInterval(
        this.reportActive,
        ACTIVE_THRESHOLD,
      );
      this.onIdleStateChange(UserIdleState.ACTIVE);
    }
  };

  private reportIdle = () => {
    this.onIdleStateChange(UserIdleState.IDLE);
    if (this.activeIntervalId) {
      window.clearInterval(this.activeIntervalId);
      this.activeIntervalId = null;
    }
  };

  private reportActive = () => {
    this.onIdleStateChange(UserIdleState.ACTIVE);
  };

  private initializeIdleDetector = () => {
    document.addEventListener(EVENT.POINTER_MOVE, this.onPointerMove);
    document.addEventListener(EVENT.VISIBILITY_CHANGE, this.onVisibilityChange);
  };

  private disposeIdleDetector = () => {
    document.removeEventListener(EVENT.POINTER_MOVE, this.onPointerMove);
    document.removeEventListener(
      EVENT.VISIBILITY_CHANGE,
      this.onVisibilityChange,
    );
    if (this.activeIntervalId) {
      window.clearInterval(this.activeIntervalId);
      this.activeIntervalId = null;
    }
    if (this.idleTimeoutId) {
      window.clearTimeout(this.idleTimeoutId);
      this.idleTimeoutId = null;
    }
  };

  private startInactivityWatch = () => {
    this.stopInactivityWatch();
    this.inactivityWatch = watchInactivity({
      getUserId: this.getUserId,
      onInactive: this.disconnectForInactivity,
    });
  };

  private stopInactivityWatch = () => {
    this.inactivityWatch?.stop();
    this.inactivityWatch = null;
  };

  /**
   * RD-678: after 30 minutes without activity the user leaves the room (the
   * others stop seeing them in the list and on the board) and gets a notice
   * with "Reconnect". Returns false, to try again later, when the user isn't
   * really gone or the scene couldn't be saved yet: no change may be lost.
   */
  private disconnectForInactivity = async (): Promise<boolean> => {
    if (!this.portal.socket || this.isHandlingClosedCollaboration) {
      return false;
    }

    // a read-only member never saves the room, so there's nothing to keep
    if (!this.isReadOnly) {
      // ask whether this save went through, not whether the current scene is
      // stored: while others draw, their changes keep arriving and the scene
      // never matches the last save, so the user was never disconnected
      const isStored = await this.flushCollaboration();
      if (
        !isStored ||
        this.fileManager.shouldPreventUnload(
          getSyncableElements(this.getSceneElementsIncludingDeleted()),
        )
      ) {
        return false;
      }
    }
    // the user may have come back while saving
    if (!this.portal.socket || !this.inactivityWatch?.isInactive()) {
      return false;
    }

    const roomLink = this.state.activeRoomLink;

    // keep the session flags (isCollaborating, owner, read-only) so nothing
    // treats the board as a personal one; only the connection goes away
    dashboardState.setAutoSaveSuppressed(true);
    this.queueBroadcastAllElements.cancel();
    this.queueSaveToFirebase.cancel();
    this.loadImageFiles.cancel();
    clearTimeout(this.socketInitializationTimer!);
    this.portal.close();
    this.disposeIdleDetector();
    this.stopRoomStatusWatch();
    this.collaborators = new Map();
    this.excalidrawAPI.updateScene({ collaborators: this.collaborators });

    await appDialog.blockingNotice({
      title: t("app.inactivityDisconnectedTitle"),
      text: t("app.inactivityDisconnectedText"),
      icon: "info",
      confirmButtonText: t("app.reconnect"),
    });

    // reopening the room link joins again through the usual path: role and
    // permissions are read from the server, the scene from the room
    if (roomLink && !isCollaborationLink(window.location.href)) {
      window.history.replaceState({}, APP_NAME, roomLink);
    }
    window.location.reload();
    return true;
  };

  getUserId = () => getCurrentUser()?.id;

  setCollaborators(sockets: SocketId[]) {
    const collaborators: InstanceType<typeof Collab>["collaborators"] =
      new Map();
    for (const socketId of sockets) {
      const isCurrentUser = socketId === this.portal.socket?.id;
      const currentUser = isCurrentUser ? getCurrentUser() : null;
      collaborators.set(
        socketId,
        Object.assign({}, this.collaborators.get(socketId), {
          id: currentUser?.id || this.collaborators.get(socketId)?.id,
          username:
            this.collaborators.get(socketId)?.username ||
            (isCurrentUser
              ? this.getUsername() || currentUser?.username
              : undefined),
          avatarUrl: isCurrentUser
            ? currentUser?.avatar ?? undefined
            : this.collaborators.get(socketId)?.avatarUrl,
          isCurrentUser,
        }),
      );
    }
    this.collaborators = collaborators;
    this.excalidrawAPI.updateScene({ collaborators });
  }

  // photos arrive after the collaborators do
  private refreshAvatars = () => {
    if (!this.collaborators.size) {
      return;
    }
    const collaborators = new Map(this.collaborators);
    for (const [socketId, collaborator] of collaborators) {
      if (collaborator.id && !collaborator.isCurrentUser) {
        collaborators.set(socketId, {
          ...collaborator,
          avatarUrl: MemberAvatarsStore.get(collaborator.id) ?? undefined,
        });
      }
    }
    this.collaborators = collaborators;
    this.excalidrawAPI.updateScene({ collaborators });
  };

  private collaboratorsRenderFrame: number | null = null;

  /** every participant sends ~30 positions a second: render them once per
   *  frame instead of once per message (RD-631) */
  private queueCollaboratorsRender = () => {
    if (this.collaboratorsRenderFrame !== null) {
      return;
    }
    this.collaboratorsRenderFrame = window.requestAnimationFrame(() => {
      this.collaboratorsRenderFrame = null;
      this.excalidrawAPI.updateScene({ collaborators: this.collaborators });
    });
  };

  updateCollaborator = (socketId: SocketId, updates: Partial<Collaborator>) => {
    // room-user-change is the source of truth for who has the board open; a
    // late pointer/idle message from someone who already left must not re-add
    // them (the share button's counter kept counting them)
    if (!this.collaborators.has(socketId)) {
      return;
    }
    const collaborators = new Map(this.collaborators);
    const user: Mutable<Collaborator> = Object.assign(
      {},
      collaborators.get(socketId),
      updates,
      {
        id:
          updates.id ||
          collaborators.get(socketId)?.id ||
          (socketId === this.portal.socket?.id ? this.getUserId() : undefined),
        isCurrentUser: socketId === this.portal.socket?.id,
      },
    );
    // guests without an account have no profile, and can't read anyone's
    if (user.id && !user.isCurrentUser && getCurrentUser()) {
      user.avatarUrl = MemberAvatarsStore.get(user.id) ?? undefined;
      void MemberAvatarsStore.load([user.id]);
    }
    collaborators.set(socketId, user);
    this.collaborators = collaborators;
    this.queueCollaboratorsRender();
  };

  public setLastBroadcastedOrReceivedSceneVersion = (version: number) => {
    this.lastBroadcastedOrReceivedSceneVersion = version;
  };

  public getLastBroadcastedOrReceivedSceneVersion = () => {
    return this.lastBroadcastedOrReceivedSceneVersion;
  };

  public getSceneElementsIncludingDeleted = () => {
    return this.excalidrawAPI.getSceneElementsIncludingDeleted();
  };

  onPointerUpdate = throttle(
    (payload: {
      pointer: SocketUpdateDataSource["MOUSE_LOCATION"]["payload"]["pointer"];
      button: SocketUpdateDataSource["MOUSE_LOCATION"]["payload"]["button"];
      pointersMap: Gesture["pointers"];
    }) => {
      payload.pointersMap.size < 2 &&
        this.portal.socket &&
        this.portal.broadcastMouseLocation(payload);
    },
    CURSOR_SYNC_TIMEOUT,
  );

  relayVisibleSceneBounds = (props?: { force: boolean }) => {
    const appState = this.excalidrawAPI.getAppState();

    if (this.portal.socket && (appState.followedBy.size > 0 || props?.force)) {
      this.portal.broadcastVisibleSceneBounds(
        {
          sceneBounds: getVisibleSceneBounds(appState),
        },
        `follow@${this.portal.socket.id}`,
      );
    }
  };

  onIdleStateChange = (userState: UserIdleState) => {
    this.portal.broadcastIdleChange(userState);
  };

  broadcastElements = (elements: readonly OrderedExcalidrawElement[]) => {
    if (
      getSceneVersion(elements) >
      this.getLastBroadcastedOrReceivedSceneVersion()
    ) {
      this.portal.broadcastScene(WS_SUBTYPES.UPDATE, elements, false);
      this.lastBroadcastedOrReceivedSceneVersion = getSceneVersion(elements);
      this.queueBroadcastAllElements();
    }
  };

  syncElements = (elements: readonly OrderedExcalidrawElement[]) => {
    if (this.isReadOnly) {
      return;
    }
    this.broadcastElements(elements);
    this.queueSaveToFirebase();
  };

  syncImageFiles = (
    elements: readonly OrderedExcalidrawElement[],
    files: BinaryFiles,
  ) => {
    if (this.isReadOnly) {
      return;
    }
    void this.portal.uploadFiles(elements, files);
  };

  queueBroadcastAllElements = throttle(() => {
    this.portal.broadcastScene(
      WS_SUBTYPES.UPDATE,
      this.excalidrawAPI.getSceneElementsIncludingDeleted(),
      true,
    );
    const currentVersion = this.getLastBroadcastedOrReceivedSceneVersion();
    const newVersion = Math.max(
      currentVersion,
      getSceneVersion(this.getSceneElementsIncludingDeleted()),
    );
    this.setLastBroadcastedOrReceivedSceneVersion(newVersion);
  }, SYNC_FULL_SCENE_INTERVAL_MS);

  queueSaveToFirebase = throttle(
    () => {
      if (this.portal.socketInitialized) {
        this.saveCollabRoomToFirebase(
          getSyncableElements(
            this.excalidrawAPI.getSceneElementsIncludingDeleted(),
          ),
        );
      }
    },
    SYNC_FULL_SCENE_INTERVAL_MS,
    { leading: false },
  );

  setUsername = (username: string) => {
    this.setState({ username });
    if (!getCurrentUser()) {
      saveUsernameToLocalStorage(username);
    }
  };

  setBoardUsername = async (username: string) => {
    const roomId = this.portal.roomId;
    const roomKey = this.portal.roomKey;

    if (roomId && roomKey && getCurrentUser()) {
      await SharedBoardsStore.updateCurrentMemberUsernameByRoom(
        roomId,
        roomKey,
        username,
      );
    }

    this.setUsername(username);

    const socketId = this.portal.socket?.id as SocketId | undefined;
    if (socketId) {
      this.updateCollaborator(socketId, {
        id: this.getUserId(),
        username,
      });
      void this.portal.broadcastUsername(username);
      // the owner's open "People on the board" reads the new name too (RD-588)
      this.notifyMembersChanged();
    }
  };

  getUsername = () => this.state.username || getCurrentUser()?.username || "";

  getIsOwner = () => this.isOwnerSession;

  leaveCollaboration = async (saveDraft = false): Promise<boolean> => {
    const roomId = this.portal.roomId;
    const roomKey = this.portal.roomKey;

    if (!saveDraft) {
      dashboardState.setAutoSaveSuppressed(true);
    }

    this.queueBroadcastAllElements.cancel();
    this.queueSaveToFirebase.cancel();
    this.loadImageFiles.cancel();
    this.resetErrorIndicator(true);

    if (this.portal.socket && this.fallbackInitializationHandler) {
      this.portal.socket.off(
        "connect_error",
        this.fallbackInitializationHandler,
      );
    }

    resetBrowserStateVersions();
    clearCollaborationUrl();
    LocalData.fileStorage.reset();
    this.destroySocketClient();

    // Remove the guest's membership so the board disappears from their dashboard.
    // Await so callers can navigate after the delete completes.
    if (roomId && roomKey) {
      await SharedBoardsStore.leaveByRoom(roomId, roomKey).catch((error) => {
        console.error("Failed to leave shared board on guest leave:", error);
      });
    }

    return true;
  };

  setActiveRoomLink = (activeRoomLink: string | null) => {
    this.setState({ activeRoomLink });
    appJotaiStore.set(activeRoomLinkAtom, activeRoomLink);
  };

  getActiveRoomLink = () => this.state.activeRoomLink;

  setErrorIndicator = (errorMessage: string | null) => {
    appJotaiStore.set(collabErrorIndicatorAtom, {
      message: errorMessage,
      nonce: Date.now(),
    });
  };

  resetErrorIndicator = (resetDialogNotifiedErrors = false) => {
    appJotaiStore.set(collabErrorIndicatorAtom, { message: null, nonce: 0 });
    if (resetDialogNotifiedErrors) {
      this.setState({
        dialogNotifiedErrors: {},
      });
    }
  };

  setErrorDialog = (errorMessage: string | null) => {
    this.setState({
      errorMessage,
    });
  };

  render() {
    const { errorMessage } = this.state;

    return (
      <>
        {errorMessage != null && (
          <ErrorDialog onClose={() => this.setErrorDialog(null)}>
            {errorMessage}
          </ErrorDialog>
        )}
      </>
    );
  }
}

declare global {
  interface Window {
    collab: InstanceType<typeof Collab>;
  }
}

if (isTestEnv() || isDevEnv()) {
  window.collab = window.collab || ({} as Window["collab"]);
}

export default Collab;

export type TCollabClass = Collab;
