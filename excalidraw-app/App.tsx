import {
  Excalidraw,
  LiveCollaborationTrigger,
  CaptureUpdateAction,
  reconcileElements,
  useEditorInterface,
  ExcalidrawAPIProvider,
  useExcalidrawAPI,
} from "@excalidraw/excalidraw";
import { trackEvent } from "@excalidraw/excalidraw/analytics";
import { getDefaultAppState } from "@excalidraw/excalidraw/appState";
import {
  CommandPalette,
  DEFAULT_CATEGORIES,
} from "@excalidraw/excalidraw/components/CommandPalette/CommandPalette";
import { ErrorDialog } from "@excalidraw/excalidraw/components/ErrorDialog";
import { OverwriteConfirmDialog } from "@excalidraw/excalidraw/components/OverwriteConfirm/OverwriteConfirm";
import { openConfirmModal } from "@excalidraw/excalidraw/components/OverwriteConfirm/OverwriteConfirmState";
import { ShareableLinkDialog } from "@excalidraw/excalidraw/components/ShareableLinkDialog";
import Trans from "@excalidraw/excalidraw/components/Trans";
import {
  APP_NAME,
  EVENT,
  THEME,
  VERSION_TIMEOUT,
  debounce,
  getVersion,
  getFrame,
  isTestEnv,
  preventUnload,
  resolvablePromise,
  isRunningInIframe,
  getFormFactor,
} from "@excalidraw/common";
import polyfill from "@excalidraw/excalidraw/polyfill";
import { useCallback, useEffect, useRef, useState } from "react";
import { loadFromBlob } from "@excalidraw/excalidraw/data/blob";
import { t } from "@excalidraw/excalidraw/i18n";

import {
  usersIcon,
  share,
  sendIcon,
} from "@excalidraw/excalidraw/components/icons";
import { isElementLink } from "@excalidraw/element";
import {
  bumpElementVersions,
  restoreAppState,
  restoreElements,
} from "@excalidraw/excalidraw/data/restore";
import { newElementWith } from "@excalidraw/element";
import { isInitializedImageElement } from "@excalidraw/element";
import clsx from "clsx";
import {
  parseLibraryTokensFromUrl,
  useHandleLibrary,
} from "@excalidraw/excalidraw/data/library";

import type { RemoteExcalidrawElement } from "@excalidraw/excalidraw/data/reconcile";
import type {
  FileId,
  NonDeletedExcalidrawElement,
  OrderedExcalidrawElement,
} from "@excalidraw/element/types";
import type {
  AppState,
  ExcalidrawImperativeAPI,
  BinaryFileData,
  BinaryFiles,
  ExcalidrawInitialDataState,
  UIAppState,
  ExcalidrawProps,
} from "@excalidraw/excalidraw/types";
import type { ResolutionType } from "@excalidraw/common/utility-types";
import type { ResolvablePromise } from "@excalidraw/common/utils";

import CustomStats from "./CustomStats";
import {
  Provider,
  useAtom,
  useAtomValue,
  useAtomWithInitialValue,
  appJotaiStore,
  activeBoardAtom,
  hasDashboardBackAtom,
  isReadOnlySessionAtom,
} from "./app-jotai";
import {
  FIREBASE_STORAGE_PREFIXES,
  STORAGE_KEYS,
  SYNC_BROWSER_TABS_TIMEOUT,
} from "./app_constants";
import { appDialog } from "./appDialog";
import { getErrorMessage } from "./errorMessages";
import Collab, {
  collabAPIAtom,
  isCollaboratingAtom,
  isOfflineAtom,
  isOwnerAtom,
} from "./collab/Collab";
import { useAutoSaveBoard } from "./hooks/useAutoSaveBoard";
import { AutoSaveIndicator, BoardTitle } from "./components/BoardSaveButton";
import { AppFooter } from "./components/AppFooter";
import { AppMainMenu } from "./components/AppMainMenu";
import { AppWelcomeScreen } from "./components/AppWelcomeScreen";
import { TopErrorBoundary } from "./components/TopErrorBoundary";

import {
  exportToBackend,
  getCollaborationLinkData,
  getViewLinkToken,
  importFromBackend,
  isCollaborationLink,
} from "./data";
import { getCurrentUser, waitForAuthHydration } from "./auth/authStore";
import { DrawingsStore } from "./data/DrawingsStore";

import { updateStaleImageStatuses } from "./data/FileManager";
import { FileStatusStore } from "./data/fileStatusStore";
import {
  importFromLocalStorage,
  importUsernameFromLocalStorage,
} from "./data/localStorage";

import { loadFilesFromFirebase } from "./data/firebase";
import {
  LibraryIndexedDBAdapter,
  LibraryLocalStorageMigrationAdapter,
  LocalData,
  localStorageQuotaExceededAtom,
} from "./data/LocalData";
import { isBrowserStorageStateNewer } from "./data/tabSync";
import { ShareDialog, shareDialogStateAtom } from "./share/ShareDialog";
import CollabError, { collabErrorIndicatorAtom } from "./collab/CollabError";
import { useHandleAppTheme } from "./useHandleAppTheme";
import { getPreferredLanguage } from "./app-language/language-detector";
import { useAppLangCode } from "./app-language/language-state";

import { dashboardState } from "./dashboardState";

import "./index.scss";

import { AppSidebar, ViewModeCommentsTrigger } from "./components/AppSidebar";
import "./components/BoardSaveButton.scss";

import type { CollabAPI } from "./collab/Collab";

polyfill();

window.EXCALIDRAW_THROTTLE_RENDER = true;

declare global {
  interface BeforeInstallPromptEventChoiceResult {
    outcome: "accepted" | "dismissed";
  }

  interface BeforeInstallPromptEvent extends Event {
    prompt(): Promise<void>;
    userChoice: Promise<BeforeInstallPromptEventChoiceResult>;
  }

  interface WindowEventMap {
    beforeinstallprompt: BeforeInstallPromptEvent;
  }
}

let pwaEvent: BeforeInstallPromptEvent | null = null;

// Adding a listener outside of the component as it may (?) need to be
// subscribed early to catch the event.
//
// Also note that it will fire only if certain heuristics are met (user has
// used the app for some time, etc.)
window.addEventListener(
  "beforeinstallprompt",
  (event: BeforeInstallPromptEvent) => {
    // prevent Chrome <= 67 from automatically showing the prompt
    event.preventDefault();
    // cache for later use
    pwaEvent = event;
  },
);

let isSelfEmbedding = false;

if (window.self !== window.top) {
  try {
    const parentUrl = new URL(document.referrer);
    const currentUrl = new URL(window.location.href);
    if (parentUrl.origin === currentUrl.origin) {
      isSelfEmbedding = true;
    }
  } catch (error) {
    // ignore
  }
}

// built lazily so t() runs after the language has loaded
const getShareableLinkConfirmDialog = () =>
  ({
    title: t("overwriteConfirm.modal.shareableLink.title"),
    description: (
      <Trans
        i18nKey="overwriteConfirm.modal.shareableLink.description"
        bold={(text) => <strong>{text}</strong>}
        br={() => <br />}
      />
    ),
    actionLabel: t("overwriteConfirm.modal.shareableLink.button"),
    color: "danger",
  } as const);

const COPY_IMPORT_DEDUP_WINDOW_MS = 5000;
const importedCopyTokenTimes = new Map<string, number>();

const buildCopiedBoardName = (
  sourceName: string | null,
  creatorName: string | null,
) => {
  const normalizedSource =
    (sourceName || "").trim() || t("app.defaultBoardName");
  const normalizedCreator =
    (creatorName || "").trim() || t("app.defaultCreatorName");
  return t("app.copiedBoardName", {
    name: normalizedSource,
    creator: normalizedCreator,
  });
};

const initializeScene = async (opts: {
  collabAPI: CollabAPI | null;
  excalidrawAPI: ExcalidrawImperativeAPI;
}): Promise<
  { scene: ExcalidrawInitialDataState | null } & (
    | { isExternalScene: true; id: string; key: string }
    | { isExternalScene: false; id?: null; key?: null }
  )
> => {
  const searchParams = new URLSearchParams(window.location.search);
  const id = searchParams.get("id");
  const copyFrom = searchParams.get("copyFrom");
  const copyBoard = searchParams.get("copyBoard");
  const jsonBackendMatch = window.location.hash.match(
    /^#json=([a-zA-Z0-9_-]+),([a-zA-Z0-9_-]+)$/,
  );
  const externalUrlMatch = window.location.hash.match(/^#url=(.*)$/);

  const localDataState = importFromLocalStorage();

  let scene: ExcalidrawInitialDataState & {
    scrollToContent?: boolean;
  } = {
    elements: restoreElements(localDataState?.elements, null, {
      repairBindings: true,
      deleteInvisibleElements: true,
    }),
    appState: restoreAppState(localDataState?.appState, null),
  };

  let roomLinkData = getCollaborationLinkData(window.location.href);
  const isExternalScene = !!(id || jsonBackendMatch || roomLinkData);

  // Override local scene with a board selected from the dashboard
  if (!isExternalScene) {
    const pending = dashboardState.consumePendingBoard();
    if (pending) {
      scene = {
        elements: restoreElements(pending.elements as any, null, {
          repairBindings: true,
          deleteInvisibleElements: true,
        }),
        files: pending.files,
        appState: restoreAppState(
          {
            ...localDataState?.appState,
            viewBackgroundColor: pending.appState.viewBackgroundColor,
          },
          null,
        ),
        scrollToContent: true,
      };
    }
  }
  if (isExternalScene) {
    // copy links are saved as a new board, so only prompt when a board with
    // the same name already exists (it gets overwritten)
    let currentUser: ReturnType<typeof getCurrentUser> = null;
    let copiedName = "";
    let existingCopyId: string | undefined;
    let imported: Awaited<ReturnType<typeof importFromBackend>> | null = null;
    if (jsonBackendMatch) {
      imported = await importFromBackend(
        jsonBackendMatch[1],
        jsonBackendMatch[2],
      );
      await waitForAuthHydration();
      currentUser = getCurrentUser();
      // RD-574: names come from the payload; query params = links made before
      copiedName = buildCopiedBoardName(
        imported.copyBoard ?? copyBoard,
        imported.copyFrom ?? copyFrom,
      );
      if (currentUser) {
        existingCopyId = await DrawingsStore.findIdByName(copiedName).catch(
          () => undefined,
        );
      }
    }
    if (
      // don't prompt if scene is empty
      !(scene.elements?.length ?? 0) ||
      // don't prompt for collab scenes because we don't override local storage
      roomLinkData ||
      (currentUser && !existingCopyId) ||
      // otherwise, prompt whether user wants to override current scene
      (await openConfirmModal(getShareableLinkConfirmDialog()))
    ) {
      if (jsonBackendMatch && imported) {
        const importedElements = bumpElementVersions(
          restoreElements(imported.elements, null, {
            repairBindings: true,
            deleteInvisibleElements: true,
          }),
          localDataState?.elements,
        );

        scene = {
          elements: importedElements,
          files: imported.files ?? undefined,
          appState: restoreAppState(
            imported.appState,
            // local appState when importing from backend to ensure we restore
            // localStorage user settings which we do not persist on server.
            localDataState?.appState,
          ),
        };

        if (currentUser) {
          const token = `${currentUser.id}:${jsonBackendMatch[1]}:${jsonBackendMatch[2]}`;
          const lastImportTs = importedCopyTokenTimes.get(token) ?? 0;
          if (Date.now() - lastImportTs > COPY_IMPORT_DEDUP_WINDOW_MS) {
            importedCopyTokenTimes.set(token, Date.now());
            try {
              const copiedBoard = await DrawingsStore.save(
                {
                  name: copiedName,
                  elements: importedElements,
                  files: imported.files ?? {},
                  appState: {
                    viewBackgroundColor: scene.appState?.viewBackgroundColor,
                  },
                  thumbnail: null,
                  collabLink: null,
                  userId: currentUser.id,
                },
                existingCopyId,
              );
              appJotaiStore.set(activeBoardAtom, {
                id: copiedBoard.id,
                name: copiedBoard.name,
              });
            } catch (error) {
              // allow retrying if persisting the copy fails
              importedCopyTokenTimes.delete(token);
              console.error("Failed to persist copied board from link:", error);
            }
          }
        }
      }
      scene.scrollToContent = true;
      if (!roomLinkData) {
        window.history.replaceState({}, APP_NAME, window.location.origin);
      }
    } else {
      // https://github.com/excalidraw/excalidraw/issues/1919
      if (document.hidden) {
        return new Promise((resolve, reject) => {
          window.addEventListener(
            "focus",
            () => initializeScene(opts).then(resolve).catch(reject),
            {
              once: true,
            },
          );
        });
      }

      roomLinkData = null;
      window.history.replaceState({}, APP_NAME, window.location.origin);
    }
  } else if (externalUrlMatch) {
    window.history.replaceState({}, APP_NAME, window.location.origin);

    const url = externalUrlMatch[1];
    try {
      const request = await fetch(window.decodeURIComponent(url));
      const data = await loadFromBlob(await request.blob(), null, null);
      if (
        !(scene.elements?.length ?? 0) ||
        (await openConfirmModal(getShareableLinkConfirmDialog()))
      ) {
        return { scene: data, isExternalScene };
      }
    } catch (error: any) {
      return {
        scene: {
          appState: {
            errorMessage: t("alerts.invalidSceneUrl"),
          },
        },
        isExternalScene,
      };
    }
  }

  if (roomLinkData && opts.collabAPI) {
    const { excalidrawAPI } = opts;

    // already in a room (hash change, effect re-run): a second
    // startCollaboration bails out on the open socket, which was reported as
    // a closed room and wiped the canvas while the session was still live.
    // Check the real socket, not isCollaborating(): that atom is seeded to
    // true from the #room URL on mount (useAtomWithInitialValue), so on a
    // fresh load or when opening a shared board from the dashboard it is
    // already true and the room was never joined (blank board in prod; in
    // dev StrictMode's extra unmount reset the atom and hid the bug).
    if (opts.collabAPI.hasActiveRoomSession()) {
      return {
        scene: null,
        isExternalScene: true,
        id: roomLinkData.roomId,
        key: roomLinkData.roomKey,
      };
    }

    const collabScene = await opts.collabAPI.startCollaboration(roomLinkData);

    if (!collabScene) {
      return {
        scene: {
          appState: {
            errorMessage: t("app.collaborationClosedText"),
          },
        },
        isExternalScene: true,
        id: roomLinkData.roomId,
        key: roomLinkData.roomKey,
      };
    }

    return {
      // when collaborating, the state may have already been updated at this
      // point (we may have received updates from other clients), so reconcile
      // elements and appState with existing state
      scene: {
        ...collabScene,
        appState: {
          ...restoreAppState(
            {
              ...collabScene.appState,
              theme:
                localDataState?.appState?.theme || collabScene.appState?.theme,
            },
            excalidrawAPI.getAppState(),
          ),
          // necessary if we're invoking from a hashchange handler which doesn't
          // go through App.initializeScene() that resets this flag
          isLoading: false,
          // enforce view-only mode for read-only links — resetScene() inside
          // initializeRoom clears the flag that startCollaboration set earlier
          ...(roomLinkData.readOnly ? { viewModeEnabled: true } : {}),
        },
        elements: reconcileElements(
          collabScene.elements || [],
          excalidrawAPI.getSceneElementsIncludingDeleted() as RemoteExcalidrawElement[],
          excalidrawAPI.getAppState(),
        ),
      },
      isExternalScene: true,
      id: roomLinkData.roomId,
      key: roomLinkData.roomKey,
    };
  } else if (scene) {
    return isExternalScene && jsonBackendMatch
      ? {
          scene,
          isExternalScene,
          id: jsonBackendMatch[1],
          key: jsonBackendMatch[2],
        }
      : { scene, isExternalScene: false };
  }
  return { scene: null, isExternalScene: false };
};

const ExcalidrawWrapper = () => {
  const excalidrawAPI = useExcalidrawAPI();

  const [errorMessage, setErrorMessage] = useState("");
  const isCollabDisabled = isRunningInIframe();

  const { editorTheme, appTheme, setAppTheme } = useHandleAppTheme();

  const [langCode, setLangCode] = useAppLangCode();

  const editorInterface = useEditorInterface();

  // initial state
  // ---------------------------------------------------------------------------

  const initialStatePromiseRef = useRef<{
    promise: ResolvablePromise<ExcalidrawInitialDataState | null>;
  }>({ promise: null! });
  if (!initialStatePromiseRef.current.promise) {
    initialStatePromiseRef.current.promise =
      resolvablePromise<ExcalidrawInitialDataState | null>();
  }

  useEffect(() => {
    trackEvent("load", "frame", getFrame());
    // Delayed so that the app has a time to load the latest SW
    setTimeout(() => {
      trackEvent("load", "version", getVersion());
    }, VERSION_TIMEOUT);
  }, []);

  const [, setShareDialogState] = useAtom(shareDialogStateAtom);
  const [collabAPI] = useAtom(collabAPIAtom);
  const activeBoard = useAtomValue(activeBoardAtom);
  const [isCollaborating] = useAtomWithInitialValue(isCollaboratingAtom, () => {
    return isCollaborationLink(window.location.href);
  });
  const collabError = useAtomValue(collabErrorIndicatorAtom);
  const hasDashboardBack = useAtomValue(hasDashboardBackAtom);
  const isReadOnlySession = useAtomValue(isReadOnlySessionAtom);
  const isCollaborationOwner = useAtomValue(isOwnerAtom);

  useHandleLibrary({
    excalidrawAPI,
    adapter: LibraryIndexedDBAdapter,
    // TODO maybe remove this in several months (shipped: 24-03-11)
    migrationAdapter: LibraryLocalStorageMigrationAdapter,
  });

  const [, forceRefresh] = useState(false);

  // ---------------------------------------------------------------------------
  // Hoisted loadImages
  // ---------------------------------------------------------------------------
  const loadImages = useCallback(
    (data: ResolutionType<typeof initializeScene>, isInitialLoad = false) => {
      if (!data.scene || !excalidrawAPI) {
        return;
      }

      if (collabAPI?.isCollaborating()) {
        if (data.scene.elements) {
          collabAPI
            .fetchImageFilesFromFirebase({
              elements: data.scene.elements,
              forceFetchFiles: true,
            })
            .then(({ loadedFiles, erroredFiles }) => {
              excalidrawAPI.addFiles(loadedFiles);
              updateStaleImageStatuses({
                excalidrawAPI,
                erroredFiles,
                elements: excalidrawAPI.getSceneElementsIncludingDeleted(),
              });
            });
        }
      } else {
        const fileIds =
          data.scene.elements?.reduce((acc, element) => {
            if (isInitializedImageElement(element)) {
              return acc.concat(element.fileId);
            }
            return acc;
          }, [] as FileId[]) || [];
        const sceneFiles = data.scene.files ?? {};
        const loadedSceneFiles = fileIds
          .map((id) => sceneFiles[id])
          .filter((file): file is BinaryFileData => !!file);
        const missingFileIds = fileIds.filter((id) => !sceneFiles[id]);

        if (loadedSceneFiles.length) {
          excalidrawAPI.addFiles(loadedSceneFiles);
          FileStatusStore.updateStatuses(
            loadedSceneFiles.map(
              (file) => [file.id, "loaded"] as [FileId, "loaded"],
            ),
          );
        }

        if (data.isExternalScene) {
          if (missingFileIds.length) {
            // Direct Firebase call (not through FileManager), so track manually
            FileStatusStore.updateStatuses(
              missingFileIds.map((id) => [id, "loading"]),
            );
          }
          loadFilesFromFirebase(
            `${FIREBASE_STORAGE_PREFIXES.shareLinkFiles}/${data.id}`,
            data.key,
            missingFileIds,
          ).then(({ loadedFiles, erroredFiles }) => {
            excalidrawAPI.addFiles(loadedFiles);
            updateStaleImageStatuses({
              excalidrawAPI,
              erroredFiles,
              elements: excalidrawAPI.getSceneElementsIncludingDeleted(),
            });
            FileStatusStore.updateStatuses([
              ...loadedFiles.map((f) => [f.id, "loaded"] as [FileId, "loaded"]),
              ...[...erroredFiles.keys()].map(
                (id) => [id, "error"] as [FileId, "error"],
              ),
            ]);
          });
        } else if (isInitialLoad) {
          if (missingFileIds.length) {
            LocalData.fileStorage
              .getFiles(missingFileIds)
              .then(async ({ loadedFiles, erroredFiles }) => {
                if (loadedFiles.length) {
                  excalidrawAPI.addFiles(loadedFiles);
                }
                updateStaleImageStatuses({
                  excalidrawAPI,
                  erroredFiles,
                  elements: excalidrawAPI.getSceneElementsIncludingDeleted(),
                });
              });
          }
          // on fresh load, clear unused files from IDB (from previous
          // session)
          LocalData.fileStorage.clearObsoleteFiles({
            currentFileIds: fileIds,
          });
        }
      }
    },
    [collabAPI, excalidrawAPI],
  );

  useEffect(() => {
    if (!excalidrawAPI || (!isCollabDisabled && !collabAPI)) {
      return;
    }

    initializeScene({ collabAPI, excalidrawAPI }).then(async (data) => {
      loadImages(data, /* isInitialLoad */ true);
      initialStatePromiseRef.current.promise.resolve(data.scene);
    });

    const onHashChange = async (event: HashChangeEvent) => {
      event.preventDefault();
      const libraryUrlTokens = parseLibraryTokensFromUrl();
      // a view-only link is resolved at page load (index.tsx); never treat it
      // as "left the room", which would close the owner's shared board
      if (getViewLinkToken(window.location.hash)) {
        window.location.reload();
        return;
      }
      if (!libraryUrlTokens) {
        if (
          collabAPI?.isCollaborating() &&
          isCollaborationLink(window.location.href)
        ) {
          // same room and mode: nothing to do. another room, or the same
          // room with other permissions (read-only <-> edit link): rejoin
          // clean, like opening the link in a new tab
          const nextRoom = getCollaborationLinkData(window.location.href);
          const currentRoom = getCollaborationLinkData(
            collabAPI.getActiveRoomLink(),
          );
          if (
            nextRoom?.roomId !== currentRoom?.roomId ||
            nextRoom?.readOnly !== appJotaiStore.get(isReadOnlySessionAtom)
          ) {
            window.location.reload();
          }
          return;
        }
        if (
          collabAPI?.isCollaborating() &&
          !isCollaborationLink(window.location.href)
        ) {
          await collabAPI.stopCollaboration(false);
        }
        excalidrawAPI.updateScene({ appState: { isLoading: true } });

        initializeScene({ collabAPI, excalidrawAPI }).then((data) => {
          loadImages(data);
          if (data.scene) {
            excalidrawAPI.updateScene({
              elements: restoreElements(data.scene.elements, null, {
                repairBindings: true,
              }),
              appState: restoreAppState(data.scene.appState, null),
              captureUpdate: CaptureUpdateAction.IMMEDIATELY,
            });
          }
        });
      }
    };

    const syncData = debounce(() => {
      if (isTestEnv()) {
        return;
      }
      if (
        !document.hidden &&
        ((collabAPI && !collabAPI.isCollaborating()) || isCollabDisabled)
      ) {
        // don't sync if local state is newer or identical to browser state
        if (isBrowserStorageStateNewer(STORAGE_KEYS.VERSION_DATA_STATE)) {
          const localDataState = importFromLocalStorage();
          const username = importUsernameFromLocalStorage();
          setLangCode(getPreferredLanguage());
          excalidrawAPI.updateScene({
            ...localDataState,
            captureUpdate: CaptureUpdateAction.NEVER,
          });
          LibraryIndexedDBAdapter.load().then((data) => {
            if (data) {
              excalidrawAPI.updateLibrary({
                libraryItems: data.libraryItems,
              });
            }
          });
          collabAPI?.setUsername(username || "");
        }

        if (isBrowserStorageStateNewer(STORAGE_KEYS.VERSION_FILES)) {
          const elements = excalidrawAPI.getSceneElementsIncludingDeleted();
          const currFiles = excalidrawAPI.getFiles();
          const fileIds =
            elements?.reduce((acc, element) => {
              if (
                isInitializedImageElement(element) &&
                // only load and update images that aren't already loaded
                !currFiles[element.fileId]
              ) {
                return acc.concat(element.fileId);
              }
              return acc;
            }, [] as FileId[]) || [];
          if (fileIds.length) {
            LocalData.fileStorage
              .getFiles(fileIds)
              .then(({ loadedFiles, erroredFiles }) => {
                if (loadedFiles.length) {
                  excalidrawAPI.addFiles(loadedFiles);
                }
                updateStaleImageStatuses({
                  excalidrawAPI,
                  erroredFiles,
                  elements: excalidrawAPI.getSceneElementsIncludingDeleted(),
                });
              });
          }
        }
      }
    }, SYNC_BROWSER_TABS_TIMEOUT);

    const onUnload = () => {
      LocalData.flushSave();
    };

    const visibilityChange = (event: FocusEvent | Event) => {
      if (event.type === EVENT.BLUR || document.hidden) {
        LocalData.flushSave();
      }
      if (
        event.type === EVENT.VISIBILITY_CHANGE ||
        event.type === EVENT.FOCUS
      ) {
        syncData();
      }
    };

    window.addEventListener(EVENT.HASHCHANGE, onHashChange, false);
    window.addEventListener(EVENT.UNLOAD, onUnload, false);
    window.addEventListener(EVENT.BLUR, visibilityChange, false);
    document.addEventListener(EVENT.VISIBILITY_CHANGE, visibilityChange, false);
    window.addEventListener(EVENT.FOCUS, visibilityChange, false);
    return () => {
      window.removeEventListener(EVENT.HASHCHANGE, onHashChange, false);
      window.removeEventListener(EVENT.UNLOAD, onUnload, false);
      window.removeEventListener(EVENT.BLUR, visibilityChange, false);
      window.removeEventListener(EVENT.FOCUS, visibilityChange, false);
      document.removeEventListener(
        EVENT.VISIBILITY_CHANGE,
        visibilityChange,
        false,
      );
    };
  }, [isCollabDisabled, collabAPI, excalidrawAPI, setLangCode, loadImages]);

  useEffect(() => {
    const unloadHandler = (event: BeforeUnloadEvent) => {
      LocalData.flushSave();

      if (
        excalidrawAPI &&
        LocalData.fileStorage.shouldPreventUnload(
          excalidrawAPI.getSceneElements(),
        )
      ) {
        if (import.meta.env.VITE_APP_DISABLE_PREVENT_UNLOAD !== "true") {
          preventUnload(event);
        } else {
          console.warn(
            "preventing unload disabled (VITE_APP_DISABLE_PREVENT_UNLOAD)",
          );
        }
      }
    };
    window.addEventListener(EVENT.BEFORE_UNLOAD, unloadHandler);
    return () => {
      window.removeEventListener(EVENT.BEFORE_UNLOAD, unloadHandler);
    };
  }, [excalidrawAPI]);

  const onChange = (
    elements: readonly OrderedExcalidrawElement[],
    appState: AppState,
    files: BinaryFiles,
  ) => {
    if (collabAPI?.isCollaborating()) {
      collabAPI.syncElements(elements);
      collabAPI.syncImageFiles(elements, files);
    }

    scheduleAutoSave({ elements, appState, files });

    // this check is redundant, but since this is a hot path, it's best
    // not to evaludate the nested expression every time
    if (!LocalData.isSavePaused()) {
      LocalData.save(elements, appState, files, () => {
        if (excalidrawAPI) {
          let didChange = false;

          const elements = excalidrawAPI
            .getSceneElementsIncludingDeleted()
            .map((element) => {
              if (
                LocalData.fileStorage.shouldUpdateImageElementStatus(element)
              ) {
                const newElement = newElementWith(element, { status: "saved" });
                if (newElement !== element) {
                  didChange = true;
                }
                return newElement;
              }
              return element;
            });

          if (didChange) {
            excalidrawAPI.updateScene({
              elements,
              captureUpdate: CaptureUpdateAction.NEVER,
            });
          }
        }
      });
    }
  };

  const [latestShareableLink, setLatestShareableLink] = useState<string | null>(
    null,
  );

  const onExportToBackend = async (
    exportedElements: readonly NonDeletedExcalidrawElement[],
    appState: Partial<AppState>,
    files: BinaryFiles,
  ) => {
    if (exportedElements.length === 0) {
      throw new Error(t("alerts.cannotExportEmptyCanvas"));
    }
    try {
      const { url, errorMessage } = await exportToBackend(
        exportedElements,
        {
          ...appState,
          viewBackgroundColor: appState.exportBackground
            ? appState.viewBackgroundColor
            : getDefaultAppState().viewBackgroundColor,
        },
        files,
        {
          creatorName: getCurrentUser()?.username || null,
          boardName: activeBoard.name || "Tablero",
        },
      );

      if (errorMessage) {
        throw new Error(errorMessage);
      }

      if (url) {
        setLatestShareableLink(url);
      }
    } catch (error: any) {
      if (error.name !== "AbortError") {
        const { width, height } = appState;
        console.error(error, {
          width,
          height,
          devicePixelRatio: window.devicePixelRatio,
        });
        throw new Error(getErrorMessage(error));
      }
    }
  };

  const renderCustomStats = (
    elements: readonly NonDeletedExcalidrawElement[],
    appState: UIAppState,
  ) => {
    return (
      <CustomStats
        setToast={(message) => excalidrawAPI!.setToast({ message })}
        appState={appState}
        elements={elements}
      />
    );
  };

  const isOffline = useAtomValue(isOfflineAtom);

  const { scheduleAutoSave, flushAutoSave } = useAutoSaveBoard();

  useEffect(() => {
    dashboardState.setFlushAutoSave(async () => {
      if (collabAPI?.isCollaborating()) {
        await collabAPI.flushCollaboration();
      }
      await flushAutoSave();
    });
    return () => {
      dashboardState.setFlushAutoSave(null);
    };
  }, [collabAPI, flushAutoSave]);

  const localStorageQuotaExceeded = useAtomValue(localStorageQuotaExceededAtom);

  const onCollabDialogOpen = useCallback(
    () => setShareDialogState({ isOpen: true, type: "collaborationOnly" }),
    [setShareDialogState],
  );

  const navigateBackToDashboard = useCallback(
    () => dashboardState.goBack(),
    [],
  );

  // ---------------------------------------------------------------------------
  // onExport — intercepts file save to wait for pending image loads
  // ---------------------------------------------------------------------------
  const onExport: Required<ExcalidrawProps>["onExport"] = useCallback(
    async function* () {
      let snapshot = FileStatusStore.getSnapshot();
      const { pending, total } = FileStatusStore.getPendingCount(
        snapshot.value,
      );
      if (pending === 0) {
        return;
      }

      // Yield initial progress
      yield {
        type: "progress",
        progress: (total - pending) / total,
        message: t("app.loadingImages", {
          loaded: total - pending,
          total,
        }),
      };

      // Wait for all pending images to finish
      while (true) {
        snapshot = await FileStatusStore.pull(snapshot.version);
        const { pending: nowPending, total: nowTotal } =
          FileStatusStore.getPendingCount(snapshot.value);

        yield {
          type: "progress",
          progress: (nowTotal - nowPending) / nowTotal,
          message: t("app.loadingImages", {
            loaded: nowTotal - nowPending,
            total: nowTotal,
          }),
        };

        if (nowPending === 0) {
          await new Promise((r) => setTimeout(r, 500));
          yield {
            type: "progress",
            message: t("app.preparingExport"),
          };
          return;
        }
      }
    },
    [],
  );

  // browsers generally prevent infinite self-embedding, there are
  // cases where it still happens, and while we disallow self-embedding
  // by not whitelisting our own origin, this serves as an additional guard
  if (isSelfEmbedding) {
    return (
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          textAlign: "center",
          height: "100%",
        }}
      >
        <h1>{t("app.notAPretzel")}</h1>
      </div>
    );
  }

  return (
    <div
      style={{ height: "100%" }}
      className={clsx("excalidraw-app", {
        "is-collaborating": isCollaborating,
      })}
    >
      <Excalidraw
        onChange={onChange}
        onExport={onExport}
        onLibraryItemsRenamed={() =>
          appDialog.toast({ title: t("app.libraryItemsRenamedSuccessfully") })
        }
        initialData={initialStatePromiseRef.current.promise}
        isCollaborating={isCollaborating}
        onPointerUpdate={collabAPI?.onPointerUpdate}
        viewModeEnabled={isReadOnlySession ? true : undefined}
        // RD-596: read-only collaborators select elements to reference them
        viewModeSelectionEnabled={isReadOnlySession}
        UIOptions={{
          // the desktop top bar (back + toolbar + share buttons) needs ~930px,
          // below that switch to the phone layout instead of overflowing
          getFormFactor: (width, height) =>
            width < 960 ? "phone" : getFormFactor(width, height),
          canvasActions: {
            toggleTheme: true,
            export: {
              onExportToBackend,
            },
          },
        }}
        langCode={langCode}
        renderCustomStats={renderCustomStats}
        detectScroll={false}
        handleKeyboardGlobally={true}
        autoFocus={true}
        theme={editorTheme}
        renderTopLeftUI={(isMobile) => {
          if (!hasDashboardBack) {
            return null;
          }
          return (
            <div className="dashboard-back-row">
              <button
                className="dashboard-back-btn"
                onClick={() => {
                  void navigateBackToDashboard();
                }}
                title={t("app.backToHome")}
              >
                {t("app.back")}
              </button>
              <BoardTitle
                isCollaborating={isCollaborating}
                isCollabEnabled={!isCollabDisabled}
              />
              <AutoSaveIndicator />
            </div>
          );
        }}
        renderTopRightUI={(isMobile, appState) => {
          return (
            <div className="excalidraw-ui-top-right">
              <button
                // RD-573: icon-only on every screen size, like the share button
                className="board-copy-btn board-copy-btn--icon"
                onClick={() =>
                  setShareDialogState({ isOpen: true, type: "copyOnly" })
                }
                // RD-620: copying and sharing need the server
                disabled={isOffline}
                title={
                  isOffline
                    ? t("app.offlineActionUnavailable")
                    : t("app.sendCopyTitle")
                }
                aria-label={t("app.sendCopy")}
              >
                {sendIcon}
              </button>
              {!isCollabDisabled && collabAPI && (
                <>
                  {collabError.message && (
                    <CollabError collabError={collabError} />
                  )}
                  <LiveCollaborationTrigger
                    isCollaborating={isCollaborating}
                    disabled={isOffline}
                    title={
                      isOffline ? t("app.offlineActionUnavailable") : undefined
                    }
                    onSelect={() =>
                      setShareDialogState({
                        isOpen: true,
                        type: "collaborationOnly",
                      })
                    }
                    editorInterface={editorInterface}
                  />
                </>
              )}
              {appState.viewModeEnabled && <ViewModeCommentsTrigger />}
            </div>
          );
        }}
        onLinkOpen={(element, event) => {
          if (element.link && isElementLink(element.link)) {
            event.preventDefault();
            excalidrawAPI?.scrollToContent(element.link, { animate: true });
          }
        }}
      >
        <AppMainMenu
          isCollaborating={isCollaborating}
          isCollabEnabled={!isCollabDisabled}
          theme={appTheme}
          setTheme={(theme) => setAppTheme(theme)}
          refresh={() => forceRefresh((prev) => !prev)}
        />
        <AppWelcomeScreen
          onCollabDialogOpen={onCollabDialogOpen}
          isCollabEnabled={!isCollabDisabled}
        />
        <OverwriteConfirmDialog>
          <OverwriteConfirmDialog.Actions.ExportToImage />
          <OverwriteConfirmDialog.Actions.SaveToDisk />
        </OverwriteConfirmDialog>
        <AppFooter />
        {isCollaborating && isOffline && (
          <div className="alertalert--warning">
            {t("alerts.collabOfflineWarning")}
          </div>
        )}
        {localStorageQuotaExceeded && (
          <div className="alert alert--danger">
            {t("alerts.localStorageQuotaExceeded")}
          </div>
        )}
        {latestShareableLink && (
          <ShareableLinkDialog
            link={latestShareableLink}
            onCloseRequest={() => setLatestShareableLink(null)}
            setErrorMessage={setErrorMessage}
          />
        )}
        {excalidrawAPI && !isCollabDisabled && (
          <Collab excalidrawAPI={excalidrawAPI} />
        )}

        <ShareDialog
          collabAPI={collabAPI}
          onExportToBackend={async () => {
            if (excalidrawAPI) {
              try {
                await onExportToBackend(
                  excalidrawAPI.getSceneElements(),
                  excalidrawAPI.getAppState(),
                  excalidrawAPI.getFiles(),
                );
              } catch (error: any) {
                setErrorMessage(getErrorMessage(error));
              }
            }
          }}
        />

        <AppSidebar />

        {errorMessage && (
          <ErrorDialog onClose={() => setErrorMessage("")}>
            {errorMessage}
          </ErrorDialog>
        )}

        <CommandPalette
          customCommandPaletteItems={[
            {
              label: t("labels.liveCollaboration"),
              category: DEFAULT_CATEGORIES.app,
              keywords: [
                "team",
                "multiplayer",
                "share",
                "public",
                "session",
                "invite",
              ],
              icon: usersIcon,
              perform: () => {
                setShareDialogState({
                  isOpen: true,
                  type: "collaborationOnly",
                });
              },
            },
            {
              label: t("roomDialog.button_stopSession"),
              category: DEFAULT_CATEGORIES.app,
              predicate: () => !!collabAPI?.isCollaborating(),
              keywords: [
                "stop",
                "session",
                "end",
                "leave",
                "close",
                "exit",
                "collaboration",
              ],
              perform: async () => {
                if (collabAPI) {
                  const wasOwner = isCollaborationOwner;
                  const didStop = await collabAPI.stopCollaboration();
                  if (didStop) {
                    setShareDialogState({ isOpen: false });
                    void appDialog.toast({
                      title: t(
                        wasOwner
                          ? "app.sharedSessionFinalizedSuccessfully"
                          : "app.sharedBoardLeftSuccessfully",
                      ),
                    });
                  }
                }
              },
            },
            {
              label: t("app.sendCopy"),
              category: DEFAULT_CATEGORIES.app,
              predicate: true,
              icon: share,
              keywords: [
                "copy",
                "copia",
                "duplicate",
                "duplicar",
                "link",
                "export",
                "url",
              ],
              perform: async () => {
                setShareDialogState({ isOpen: true, type: "copyOnly" });
              },
            },
            {
              ...CommandPalette.defaultItems.toggleTheme,
              perform: () => {
                setAppTheme(
                  editorTheme === THEME.DARK ? THEME.LIGHT : THEME.DARK,
                );
              },
            },
            {
              label: t("labels.installPWA"),
              category: DEFAULT_CATEGORIES.app,
              predicate: () => !!pwaEvent,
              perform: () => {
                if (pwaEvent) {
                  pwaEvent.prompt();
                  pwaEvent.userChoice.then(() => {
                    // event cannot be reused, but we'll hopefully
                    // grab new one as the event should be fired again
                    pwaEvent = null;
                  });
                }
              },
            },
          ]}
        />
      </Excalidraw>
    </div>
  );
};

const ExcalidrawApp = () => {
  return (
    <TopErrorBoundary>
      <Provider store={appJotaiStore}>
        <ExcalidrawAPIProvider>
          <ExcalidrawWrapper />
        </ExcalidrawAPIProvider>
      </Provider>
    </TopErrorBoundary>
  );
};

export default ExcalidrawApp;
