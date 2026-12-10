import { StrictMode, useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { registerSW } from "virtual:pwa-register";
import { t, setLanguage } from "@excalidraw/excalidraw/i18n";
import { installTitleTooltips } from "@excalidraw/excalidraw/components/Tooltip";

import ExcalidrawApp from "./App";
import {
  activeBoardAtom,
  appJotaiStore,
  hasDashboardBackAtom,
  useAtomValue,
} from "./app-jotai";
import { appLangCodeAtom } from "./app-language/language-state";
import { appDialog } from "./appDialog";
import { AuthPage } from "./auth/AuthPage";
import {
  getCurrentUser,
  isAuthHydrated,
  logoutUser,
  subscribeToAuth,
  waitForAuthHydration,
} from "./auth/authStore";
import { Dashboard } from "./components/Dashboard";
import { dashboardState } from "./dashboardState";
import { getViewLinkToken } from "./data";
import { DrawingsStore } from "./data/DrawingsStore";
import { withOfflineChanges } from "./data/offlineBoardChanges";
import { SharedBoardsStore } from "./data/SharedBoardsStore";
import { getErrorMessage } from "./errorMessages";
import {
  hasExternalLinkInUrl,
  useExternalLinkNavigation,
} from "./hooks/useExternalLinkNavigation";
import { getPreferredLanguage } from "./app-language/language-detector";
import { shouldInitializeSentry } from "./sentryConfig";

import type { AuthUser } from "./auth/authStore";
import type { DrawingRecord } from "./data/DrawingsStore";
import type { SharedBoard } from "./data/SharedBoardsStore";

type AppView =
  | { type: "auth" }
  | { type: "dashboard" }
  | { type: "editor"; boardId: string | null; key: number };

// Where a signed-in user lands: a shared/copy link, the board in the URL
// (a reload while editing it), or the dashboard. Used after logging in and
// when the page loads with a session already open.
// RD-572: a view-only link (#view=<token>) is swapped for the room it points
// to once the server has registered this user as a read-only member; the
// editor then opens it like any read-only room link
const resolveViewLinkInUrl = async () => {
  const token = getViewLinkToken(window.location.hash);
  if (!token) {
    return;
  }
  const room = await appDialog
    .withLoading(t("app.openingBoard"), () =>
      SharedBoardsStore.joinByViewToken(
        token,
        getCurrentUser()?.username || "",
      ),
    )
    .catch((error) => {
      console.error("Failed to open view-only link:", error);
      return null;
    });
  if (!room) {
    window.history.replaceState({}, "", "/");
    await appDialog.error(
      t("app.couldNotOpenBoard"),
      t("app.viewLinkUnavailable"),
    );
    return;
  }
  window.history.replaceState(
    {},
    "",
    `/#room=${room.roomId},${room.roomKey},ro`,
  );
};

const resolveSignedInView = async (): Promise<AppView> => {
  await resolveViewLinkInUrl();
  if (hasExternalLinkInUrl()) {
    return { type: "editor", boardId: null, key: Date.now() };
  }

  const boardMatch = window.location.pathname.match(
    /^\/board\/([a-zA-Z0-9_-]+)$/,
  );
  if (boardMatch) {
    const record = await DrawingsStore.get(boardMatch[1])
      .then((r) => r && withOfflineChanges(r))
      .catch(() => null);
    if (record) {
      appJotaiStore.set(hasDashboardBackAtom, true);
      appJotaiStore.set(activeBoardAtom, { id: record.id, name: record.name });
      dashboardState.setPendingBoard(record);
      return { type: "editor", boardId: record.id, key: Date.now() };
    }
    window.history.replaceState({}, "", "/");
  }

  return { type: "dashboard" };
};

const AppRoot: React.FC = () => {
  // re-render login and dashboard when the language changes (RD-595)
  useAtomValue(appLangCodeAtom, { store: appJotaiStore });
  const [user, setUser] = useState<AuthUser | null>(getCurrentUser);
  const [authReady, setAuthReady] = useState<boolean>(isAuthHydrated);
  const [view, setView] = useState<AppView>(() => {
    if (!getCurrentUser()) {
      return { type: "auth" };
    }
    if (hasExternalLinkInUrl()) {
      return { type: "editor", boardId: null, key: Date.now() };
    }
    return { type: "dashboard" };
  });
  const [isCreatingBoard, setIsCreatingBoard] = useState(false);

  useEffect(() => {
    if (view.type === "dashboard") {
      dashboardState.setAutoSaveSuppressed(false);
    }
  }, [view.type]);

  useEffect(() => {
    let cancelled = false;
    waitForAuthHydration()
      .catch((error) => {
        console.error("Initial auth hydration failed:", error);
      })
      .finally(async () => {
        if (cancelled) {
          return;
        }
        const u = getCurrentUser();
        // ready only once the view is known, so a reload on /board/{id}
        // doesn't flash the dashboard before reopening the board
        const nextView: AppView = u
          ? await resolveSignedInView()
          : { type: "auth" };
        if (cancelled) {
          return;
        }
        setUser(u);
        setView(nextView);
        setAuthReady(true);
      });
    const unsub = subscribeToAuth((u) => {
      setUser(u);
      if (!u) {
        setView({ type: "auth" });
      }
    });
    return () => {
      cancelled = true;
      unsub();
    };
  }, []);

  // open it the same way a fresh load with that link does
  useExternalLinkNavigation(view.type === "dashboard", async () => {
    await resolveViewLinkInUrl();
    if (!hasExternalLinkInUrl()) {
      return;
    }
    dashboardState.setAutoSaveSuppressed(false);
    dashboardState.setPendingBoard(null);
    // the link isn't one of the user's boards: don't let the autosave
    // write it into the last board opened from the dashboard
    appJotaiStore.set(activeBoardAtom, { id: null, name: null });
    appJotaiStore.set(hasDashboardBackAtom, true);
    setView({ type: "editor", boardId: null, key: Date.now() });
  });

  // Register back-to-dashboard callback whenever we're in the editor
  useEffect(() => {
    if (view.type === "editor") {
      appJotaiStore.set(hasDashboardBackAtom, true);
      dashboardState.setOnBack(() => {
        appJotaiStore.set(hasDashboardBackAtom, false);
        window.history.replaceState({}, "", "/");
        setView({ type: "dashboard" });
      });
      return () => {
        dashboardState.setOnBack(null);
        appJotaiStore.set(hasDashboardBackAtom, false);
      };
    }
    return undefined;
  }, [view.type]);

  // stable: the auth page reads the URL again when it changes
  const handleAuthenticated = useCallback((u: AuthUser) => {
    setUser(u);
    void resolveSignedInView().then(setView);
  }, []);

  const handleLogout = () => {
    logoutUser();
    setUser(null);
    dashboardState.setOnBack(null);
    setView({ type: "auth" });
  };

  const openBoard = async (record: DrawingRecord) => {
    dashboardState.setAutoSaveSuppressed(false);
    let latestRecord: DrawingRecord | undefined;
    try {
      latestRecord = await appDialog.withLoading(
        t("app.openingBoard"),
        async () => {
          // a save of the board just closed may still be running; reading
          // before it finishes would reopen an older version
          await dashboardState.waitForPendingSaves();
          const stored = await DrawingsStore.get(record.id);
          // changes left on the device while offline (RD-620)
          return stored && withOfflineChanges(stored);
        },
      );
    } catch (error) {
      // don't open the dashboard's copy instead: it has no files and may be
      // outdated, and the autosave would write it over the stored board
      await appDialog.error(
        t("app.couldNotOpenBoard"),
        getErrorMessage(error, t("serverErrors.network")),
      );
      return;
    }
    if (!latestRecord) {
      await appDialog.error(
        t("app.couldNotOpenBoard"),
        t("app.boardUnavailable"),
      );
      return;
    }

    appJotaiStore.set(hasDashboardBackAtom, true);
    appJotaiStore.set(activeBoardAtom, {
      id: latestRecord.id,
      name: latestRecord.name,
    });
    dashboardState.setPendingBoard(latestRecord);
    window.history.replaceState({}, "", `/board/${latestRecord.id}`);
    setView({ type: "editor", boardId: latestRecord.id, key: Date.now() });
  };

  const newBoard = async () => {
    dashboardState.setAutoSaveSuppressed(false);

    if (isCreatingBoard) {
      return;
    }

    const name = await appDialog.promptText({
      title: t("app.createBoard"),
      label: t("app.boardName"),
      placeholder: t("app.boardNamePlaceholder"),
      confirmButtonText: t("app.createBoardConfirm"),
      requiredMessage: t("app.enterBoardNameCreate"),
    });
    if (!name) {
      return;
    }

    const trimmed = name.trim();
    const isTaken = await DrawingsStore.isNameTaken(trimmed);
    if (isTaken) {
      await appDialog.alert({
        title: t("app.duplicateName"),
        icon: "warning",
      });
      return;
    }

    setIsCreatingBoard(true);
    try {
      const record = await DrawingsStore.save({
        name: trimmed,
        elements: [],
        appState: { viewBackgroundColor: "#ffffff" },
        thumbnail: null,
        collabLink: null,
        userId: getCurrentUser()?.id,
      });

      appJotaiStore.set(hasDashboardBackAtom, true);
      appJotaiStore.set(activeBoardAtom, { id: record.id, name: record.name });
      dashboardState.setPendingBoard(record);
      window.history.replaceState({}, "", `/board/${record.id}`);
      setView({ type: "editor", boardId: record.id, key: Date.now() });
    } catch (error) {
      await appDialog.error(
        t("app.couldNotCreateBoard"),
        error instanceof Error
          ? error.message
          : t("app.couldNotCreateBoardText"),
      );
    } finally {
      setIsCreatingBoard(false);
    }
  };

  const openSharedBoard = async (board: SharedBoard) => {
    dashboardState.setAutoSaveSuppressed(false);
    appJotaiStore.set(hasDashboardBackAtom, true);
    // the owner's private board linked to this room keeps receiving the
    // autosave (elements + thumbnail); without it "Mis tableros" showed the
    // shared board with an empty/stale preview
    const linkedBoardId =
      board.createdBy === user?.id
        ? (
            await DrawingsStore.getIdsByRoom(board.roomId).catch((error) => {
              console.error("Failed to resolve board linked to room:", error);
              return [] as string[];
            })
          )[0] ?? null
        : null;
    appJotaiStore.set(activeBoardAtom, {
      id: linkedBoardId,
      name: board.name,
    });
    // Restore the read-only suffix if this user only has read-only access.
    const currentMember = board.members.find((m) => m.userId === user!.id);
    const isReadOnly = currentMember?.readOnly ?? false;
    const suffix = isReadOnly ? ",ro" : "";
    const roomUrl = `${window.location.origin}/#room=${board.roomId},${board.roomKey}${suffix}`;
    window.history.pushState({}, "", roomUrl);
    setView({ type: "editor", boardId: null, key: Date.now() });
  };

  if (!authReady) {
    return null;
  }

  if (view.type === "auth" || !user) {
    return <AuthPage onAuthenticated={handleAuthenticated} />;
  }

  if (view.type === "dashboard") {
    return (
      <Dashboard
        user={user}
        onOpenBoard={openBoard}
        onOpenSharedBoard={openSharedBoard}
        onNewBoard={newBoard}
        onLogout={handleLogout}
      />
    );
  }

  // editor
  return <ExcalidrawApp key={view.key} />;
};

window.__EXCALIDRAW_SHA__ = import.meta.env.VITE_APP_GIT_SHA;

const rootElement = document.getElementById("root")!;
const root = createRoot(rootElement);

const SW_CLEARED_KEY = "__excalidraw_sw_cleared__";

const bootstrap = async () => {
  if (shouldInitializeSentry()) {
    void import("./sentry").catch((error) => {
      console.error("Failed to initialize Sentry:", error);
    });
  }

  // Limpiar caches viejos del service worker una sola vez
  if ("serviceWorker" in navigator && !sessionStorage.getItem(SW_CLEARED_KEY)) {
    const registrations = await navigator.serviceWorker.getRegistrations();
    for (const reg of registrations) {
      await reg.unregister();
    }
    const cacheNames = await caches.keys();
    for (const name of cacheNames) {
      await caches.delete(name);
    }
    sessionStorage.setItem(SW_CLEARED_KEY, "1");
  }

  await setLanguage({ code: getPreferredLanguage(), label: "" });
  document.title = t("app.documentTitle");
  registerSW();
  installTitleTooltips();
  root.render(
    <StrictMode>
      <AppRoot />
    </StrictMode>,
  );
};

bootstrap();
