import { preventUnload } from "@excalidraw/common";
import { exportToBlob } from "@excalidraw/excalidraw";
import { hashElementsVersion } from "@excalidraw/element";
import { useCallback, useEffect, useRef } from "react";

import type { OrderedExcalidrawElement } from "@excalidraw/element/types";

import type { AppState, BinaryFiles } from "@excalidraw/excalidraw/types";

import {
  activeBoardAtom,
  appJotaiStore,
  autoSaveStatusAtom,
  isReadOnlySessionAtom,
  offlineSyncStatusAtom,
  useAtomValue,
} from "../app-jotai";
import { getCurrentUser } from "../auth/authStore";
import {
  activeRoomLinkAtom,
  isCollaboratingAtom,
  isOwnerAtom,
} from "../collab/Collab";
import { dashboardState } from "../dashboardState";
import { DrawingsStore } from "../data/DrawingsStore";
import {
  getRetryDelay,
  OfflineBoardChangesStore,
} from "../data/offlineBoardChanges";

import type { AutoSaveStatus, OfflineSyncStatus } from "../app-jotai";

const AUTO_SAVE_DELAY = 3000; // ms after last change
// while the user keeps editing without pausing, save at least this often (RD-589)
const AUTO_SAVE_MAX_WAIT = 15000;

// What a save persists; used to tell real changes from scroll/selection ones.
const getSceneKey = (snapshot: AutoSaveSnapshot) =>
  `${hashElementsVersion(snapshot.elements)}:${
    snapshot.appState.viewBackgroundColor
  }:${Object.keys(snapshot.files).length}`;

// Debounce with a ceiling: 3 s after the last change, but never later than
// AUTO_SAVE_MAX_WAIT after the first change of the batch.
export const getAutoSaveDelay = (pendingSince: number, now: number) =>
  Math.max(
    0,
    Math.min(AUTO_SAVE_DELAY, pendingSince + AUTO_SAVE_MAX_WAIT - now),
  );

export type AutoSaveSnapshot = {
  elements: readonly OrderedExcalidrawElement[];
  appState: AppState;
  files: BinaryFiles;
};

// What the autosave persists: the last scene the editor reported through
// onChange. It's never read back from the editor at save time because a save
// that runs late (queued behind a slow one, or flushed on unmount) would find
// the editor already unmounted, with an empty scene and no files, and wipe the
// board (RD-512, mostly on mobile where saves are slower).
export const getAutoSaveSceneData = (
  snapshot: AutoSaveSnapshot | null,
): {
  elements: OrderedExcalidrawElement[];
  appState: AppState;
  files: BinaryFiles;
} | null => {
  if (!snapshot || snapshot.appState.isLoading) {
    return null;
  }
  return {
    elements: snapshot.elements.filter((element) => !element.isDeleted),
    appState: snapshot.appState,
    files: snapshot.files,
  };
};

export const resolveAutoSaveTargetBoardId = (params: {
  activeBoardId: string | null;
  storeBoardId: string | null;
  ensuredBoardId: string | null;
  isCollaborating: boolean;
  isCollaborationOwner: boolean;
  isReadOnlySession: boolean;
  createId: () => string;
}): { id: string; created: boolean } | null => {
  const existingId =
    params.activeBoardId ?? params.storeBoardId ?? params.ensuredBoardId;

  if (params.isCollaborating) {
    if (
      !params.isCollaborationOwner ||
      params.isReadOnlySession ||
      !existingId
    ) {
      return null;
    }
    return { id: existingId, created: false };
  }

  return existingId
    ? { id: existingId, created: false }
    : { id: params.createId(), created: true };
};

export const useAutoSaveBoard = () => {
  const activeBoard = useAtomValue(activeBoardAtom);
  const isCollaborating = useAtomValue(isCollaboratingAtom);
  const isCollaborationOwner = useAtomValue(isOwnerAtom);
  const isReadOnlySession = useAtomValue(isReadOnlySessionAtom);
  const activeRoomLink = useAtomValue(activeRoomLinkAtom);

  // Refs so the debounced async callback always sees latest values
  const activeBoardRef = useRef(activeBoard);
  const ensuredBoardIdRef = useRef<string | null>(activeBoard.id);
  const isCollaboratingRef = useRef(isCollaborating);
  const isCollaborationOwnerRef = useRef(isCollaborationOwner);
  const isReadOnlySessionRef = useRef(isReadOnlySession);
  const activeRoomLinkRef = useRef(activeRoomLink);
  const snapshotRef = useRef<AutoSaveSnapshot | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlightSaveRef = useRef<Promise<void> | null>(null);
  const queuedSaveRef = useRef(false);
  const pendingSinceRef = useRef<number | null>(null);
  // scene key of what is already persisted (the loaded scene, then each save)
  const savedKeyRef = useRef<string | null>(null);
  // what the last successful save of this session sent, and to which board.
  // Unlike savedKeyRef it ignores the loaded scene: a room's scene can be
  // newer than the owner's private copy, so the first save always runs.
  const lastSentKeyRef = useRef<string | null>(null);
  const lastSaveFailedRef = useRef(false);
  // RD-620: the scene of a personal board is kept on the device while it
  // can't reach the server, and retried with a growing wait until it does
  const hasOfflineChangesRef = useRef(false);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryAttemptRef = useRef(0);

  const setStatus = (status: AutoSaveStatus) =>
    appJotaiStore.set(autoSaveStatusAtom, status);
  const setSyncStatus = (status: OfflineSyncStatus) =>
    appJotaiStore.set(offlineSyncStatusAtom, status);
  // shared and collaboration boards are out of RD-620's scope
  const isPersonalBoard = () => !isCollaboratingRef.current;

  useEffect(() => {
    setStatus("idle");
    setSyncStatus(window.navigator.onLine ? "online" : "offline");
    return () => {
      setStatus("idle");
      setSyncStatus("online");
    };
  }, []);

  useEffect(() => {
    activeBoardRef.current = activeBoard;
    if (activeBoard.id) {
      ensuredBoardIdRef.current = activeBoard.id;
    } else {
      ensuredBoardIdRef.current = null;
    }
  }, [activeBoard]);
  useEffect(() => {
    isCollaboratingRef.current = isCollaborating;
  }, [isCollaborating]);
  useEffect(() => {
    isCollaborationOwnerRef.current = isCollaborationOwner;
  }, [isCollaborationOwner]);
  useEffect(() => {
    isReadOnlySessionRef.current = isReadOnlySession;
  }, [isReadOnlySession]);
  useEffect(() => {
    activeRoomLinkRef.current = activeRoomLink;
  }, [activeRoomLink]);

  // Same rules runSave applies: guests and read-only sessions don't own a
  // private board, so nothing of theirs is "unsaved".
  const hasUnsavedChanges = useCallback(
    () =>
      !!snapshotRef.current &&
      !snapshotRef.current.appState.isLoading &&
      savedKeyRef.current !== null &&
      getSceneKey(snapshotRef.current) !== savedKeyRef.current &&
      !dashboardState.isAutoSaveSuppressed() &&
      !(
        isCollaboratingRef.current &&
        (!isCollaborationOwnerRef.current || isReadOnlySessionRef.current)
      ),
    [],
  );

  const runSave = useCallback(async () => {
    if (dashboardState.isAutoSaveSuppressed()) {
      return;
    }

    const board = activeBoardRef.current;
    const storeBoard = appJotaiStore.get(activeBoardAtom);
    const scene = getAutoSaveSceneData(snapshotRef.current);
    if (!scene) {
      return;
    }

    const { elements, appState, files } = scene;
    const sceneKey = getSceneKey(snapshotRef.current!);

    // Don't auto-create an empty new board
    if (!board.id && elements.length === 0) {
      return;
    }

    // A collaboration room opened by a non-owner doesn't represent a private
    // board record. Persist it through the collab pipeline only.
    if (
      isCollaboratingRef.current &&
      (!isCollaborationOwnerRef.current || isReadOnlySessionRef.current)
    ) {
      return;
    }

    const target = resolveAutoSaveTargetBoardId({
      activeBoardId: board.id,
      storeBoardId: storeBoard.id,
      ensuredBoardId: ensuredBoardIdRef.current,
      isCollaborating: isCollaboratingRef.current,
      isCollaborationOwner: isCollaborationOwnerRef.current,
      isReadOnlySession: isReadOnlySessionRef.current,
      createId: () => crypto.randomUUID(),
    });

    if (!target) {
      return;
    }

    const collabLink =
      isCollaboratingRef.current && activeRoomLinkRef.current
        ? activeRoomLinkRef.current
        : null;
    // scrolling, selecting or going back without changes: the board is already
    // stored, and sending it again means uploading all its images
    const getSentKey = (name: string | null) =>
      JSON.stringify([target.id, name, collabLink, sceneKey]);
    if (
      getSentKey(board.name) === lastSentKeyRef.current &&
      !hasOfflineChangesRef.current &&
      !lastSaveFailedRef.current
    ) {
      return;
    }

    if (target.created) {
      activeBoardRef.current = { id: target.id, name: board.name };
      appJotaiStore.set(activeBoardAtom, { id: target.id, name: board.name });
    }

    const keepOnDevice = () =>
      OfflineBoardChangesStore.set(target.id, {
        elements,
        files,
        appState: { viewBackgroundColor: appState.viewBackgroundColor },
        savedAt: Date.now(),
      })
        .then(() => {
          hasOfflineChangesRef.current = true;
        })
        .catch((error) => {
          console.error("Couldn't keep the board on the device:", error);
        });

    // offline the save below can't succeed, and the tab may close before it
    // fails: keep the scene first (RD-620)
    const keptOnDevice = isPersonalBoard() && !window.navigator.onLine;
    if (keptOnDevice) {
      await keepOnDevice();
    }

    let thumbnail: string | null = null;
    if (elements.length) {
      try {
        const blob = await exportToBlob({
          elements,
          appState: { ...appState, exportBackground: true },
          files,
          maxWidthOrHeight: 200,
        });
        thumbnail = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onloadend = () => resolve(reader.result as string);
          reader.onerror = reject;
          reader.readAsDataURL(blob);
        });
      } catch {
        // thumbnail is optional
      }
    }

    try {
      const record = await DrawingsStore.save(
        {
          name: board.name ?? null,
          elements,
          files,
          appState: { viewBackgroundColor: appState.viewBackgroundColor },
          thumbnail,
          collabLink,
          userId: getCurrentUser()?.id,
        },
        target.id,
      );
      ensuredBoardIdRef.current = record.id;
      savedKeyRef.current = sceneKey;
      // a brand-new board takes the name of its record below
      lastSentKeyRef.current = getSentKey(board.id ? board.name : record.name);
      lastSaveFailedRef.current = false;
      retryAttemptRef.current = 0;
      if (hasOfflineChangesRef.current) {
        hasOfflineChangesRef.current = false;
        await OfflineBoardChangesStore.delete(record.id);
        setSyncStatus("synced");
      }
      if (!board.id) {
        // First autosave for a brand-new board: remember the id so subsequent
        // saves update the same record instead of creating new ones.
        const next = { id: record.id, name: record.name };
        activeBoardRef.current = next;
        appJotaiStore.set(activeBoardAtom, next);
      }
    } catch {
      // shown by the status indicator; doSave retries personal boards
      lastSaveFailedRef.current = true;
      if (isPersonalBoard()) {
        if (!keptOnDevice) {
          await keepOnDevice();
        }
        setSyncStatus(window.navigator.onLine ? "reconnecting" : "offline");
      }
    }
  }, []);

  const doSave = useCallback(async () => {
    if (inFlightSaveRef.current) {
      // whoever asked waits for this save too, not only for the running one
      queuedSaveRef.current = true;
      return inFlightSaveRef.current;
    }

    const saves = (async () => {
      let showedSaving = false;
      try {
        do {
          queuedSaveRef.current = false;
          if (hasUnsavedChanges()) {
            showedSaving = true;
            setStatus("saving");
          }
          await runSave();
        } while (queuedSaveRef.current);
      } finally {
        inFlightSaveRef.current = null;
        // offline, the "online" event retries instead
        if (
          lastSaveFailedRef.current &&
          hasOfflineChangesRef.current &&
          window.navigator.onLine &&
          !retryTimerRef.current
        ) {
          retryTimerRef.current = setTimeout(() => {
            retryTimerRef.current = null;
            void doSaveRef.current();
          }, getRetryDelay(retryAttemptRef.current++));
        }
        if (hasUnsavedChanges()) {
          setStatus(lastSaveFailedRef.current ? "error" : "unsaved");
        } else if (showedSaving) {
          setStatus("saved");
        }
      }
    })();
    inFlightSaveRef.current = saves;
    // opening a board from the dashboard waits for this, so it never loads a
    // version older than the one still being saved
    dashboardState.trackPendingSave(saves);
    return saves;
  }, [runSave, hasUnsavedChanges]);
  const doSaveRef = useRef(doSave);
  doSaveRef.current = doSave;

  const scheduleAutoSave = useCallback(
    (snapshot?: AutoSaveSnapshot) => {
      if (snapshot) {
        snapshotRef.current = snapshot;
        if (savedKeyRef.current === null && !snapshot.appState.isLoading) {
          // the first scene the editor reports is the one loaded from the server
          savedKeyRef.current = getSceneKey(snapshot);
        }
      }
      if (hasUnsavedChanges() && !inFlightSaveRef.current) {
        setStatus(lastSaveFailedRef.current ? "error" : "unsaved");
      }
      if (timerRef.current) {
        clearTimeout(timerRef.current);
      }
      const now = Date.now();
      pendingSinceRef.current ??= now;
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        pendingSinceRef.current = null;
        void doSave();
      }, getAutoSaveDelay(pendingSinceRef.current, now));
    },
    [doSave, hasUnsavedChanges],
  );

  // Flush any pending debounced save immediately and await completion.
  const flushAutoSave = useCallback(async () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    pendingSinceRef.current = null;
    await doSave();
  }, [doSave]);

  useEffect(() => {
    const onOffline = () => {
      if (isPersonalBoard()) {
        setSyncStatus("offline");
      }
    };
    const onOnline = () => {
      if (!isPersonalBoard()) {
        return;
      }
      if (retryTimerRef.current) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
      retryAttemptRef.current = 0;
      if (hasOfflineChangesRef.current) {
        setSyncStatus("reconnecting");
        void doSave();
      } else {
        setSyncStatus("synced");
      }
    };
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    return () => {
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
      if (retryTimerRef.current) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
    };
  }, [doSave]);

  // The board was opened with changes left on the device (tab closed while
  // offline, RD-620): send them as soon as possible
  useEffect(() => {
    const boardId =
      activeBoardRef.current.id ?? appJotaiStore.get(activeBoardAtom).id;
    if (!boardId) {
      return;
    }
    let cancelled = false;
    void OfflineBoardChangesStore.get(boardId).then((pending) => {
      if (cancelled || !pending || !isPersonalBoard()) {
        return;
      }
      hasOfflineChangesRef.current = true;
      // whatever the editor loaded isn't on the server yet
      savedKeyRef.current = "offline-changes";
      if (window.navigator.onLine) {
        setSyncStatus("reconnecting");
        scheduleAutoSave();
      }
    });
    return () => {
      cancelled = true;
    };
  }, [scheduleAutoSave]);

  // Flush immediately when the tab hides or the page unloads
  useEffect(() => {
    const flush = () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
        pendingSinceRef.current = null;
        void doSave();
      }
    };
    const onVisibilityChange = () => {
      if (document.hidden) {
        flush();
      }
    };
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      flush();
      // the save above may not finish before the page goes away (RD-589)
      if (
        hasUnsavedChanges() &&
        import.meta.env.VITE_APP_DISABLE_PREVENT_UNLOAD !== "true"
      ) {
        preventUnload(event);
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [doSave, hasUnsavedChanges]);

  // Flush pending save on unmount (e.g. when navigating back to the dashboard)
  useEffect(() => {
    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
        void doSave();
      }
    };
  }, [doSave]);

  return { scheduleAutoSave, flushAutoSave };
};
