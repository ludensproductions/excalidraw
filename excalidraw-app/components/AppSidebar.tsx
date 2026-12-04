import {
  DefaultSidebar,
  Sidebar,
  useExcalidrawAPI,
  useI18n,
} from "@excalidraw/excalidraw";
import {
  messageCircleIcon,
  sidebarRightIcon,
} from "@excalidraw/excalidraw/components/icons";
import { useUIAppState } from "@excalidraw/excalidraw/context/ui-appState";
import {
  capitalizeString,
  DEFAULT_SIDEBAR,
  LIBRARY_SIDEBAR_TAB,
} from "@excalidraw/common";
import { useEffect } from "react";

import { useAtomValue } from "../app-jotai";
import {
  formatUnreadCount,
  unreadCommentsAtom,
  useUnreadComments,
} from "../hooks/useUnreadComments";

import { CommentsPanel } from "./CommentsPanel";

import "./AppSidebar.scss";

const COMMENTS_TAB = "comments";

/** New comments since the panel was last open (RD-570). */
const UnreadCommentsBadge = () => {
  const { t } = useI18n();
  const count = useAtomValue(unreadCommentsAtom);
  if (!count) {
    return null;
  }
  return (
    <span
      className="comments-unread-badge"
      role="status"
      aria-label={t("app.unreadComments", { count })}
    >
      {formatUnreadCount(count)}
    </span>
  );
};

const withUnreadBadge = (icon: React.ReactNode) => (
  <span className="comments-unread-anchor">
    {icon}
    <UnreadCommentsBadge />
  </span>
);

/** The editor hides its sidebar button in view mode; read-only collaborators
 *  still need to open the comments (RD-596). */
export const ViewModeCommentsTrigger = () => {
  const { t } = useI18n();
  return (
    <Sidebar.Trigger
      name={DEFAULT_SIDEBAR.name}
      tab={COMMENTS_TAB}
      icon={withUnreadBadge(messageCircleIcon)}
      title={t("app.comments")}
    />
  );
};

export const AppSidebar = () => {
  const { t, langCode } = useI18n();
  const { viewModeEnabled, openSidebar } = useUIAppState();
  const excalidrawAPI = useExcalidrawAPI();
  const unreadComments = useAtomValue(unreadCommentsAtom);
  useUnreadComments(
    openSidebar?.name === DEFAULT_SIDEBAR.name &&
      openSidebar.tab === COMMENTS_TAB,
  );

  // index.tsx only sets it on load: keep the tab title in the language picked
  // in the editor (RD-581)
  useEffect(() => {
    document.title = t("app.documentTitle");
  }, [t, langCode]);

  // the library tab is hidden in view mode: if it was open when the owner
  // switched this person to read-only, show the comments instead (RD-596)
  useEffect(() => {
    if (
      viewModeEnabled &&
      openSidebar?.name === DEFAULT_SIDEBAR.name &&
      (!openSidebar.tab || openSidebar.tab === LIBRARY_SIDEBAR_TAB)
    ) {
      excalidrawAPI?.updateScene({
        appState: {
          openSidebar: { name: DEFAULT_SIDEBAR.name, tab: COMMENTS_TAB },
        },
      });
    }
  }, [viewModeEnabled, openSidebar, excalidrawAPI]);

  return (
    <>
      {/* same as the editor's own trigger, plus the unread badge; with
          unread comments it opens straight on the comments tab */}
      <DefaultSidebar.Trigger
        icon={withUnreadBadge(sidebarRightIcon)}
        title={capitalizeString(t("toolBar.library"))}
        tab={unreadComments ? COMMENTS_TAB : DEFAULT_SIDEBAR.defaultTab}
      />
      <DefaultSidebar>
        <DefaultSidebar.TabTriggers>
          <Sidebar.TabTrigger tab={COMMENTS_TAB} title={t("app.comments")}>
            {withUnreadBadge(messageCircleIcon)}
          </Sidebar.TabTrigger>
        </DefaultSidebar.TabTriggers>
        <Sidebar.Tab tab={COMMENTS_TAB}>
          <CommentsPanel />
        </Sidebar.Tab>
      </DefaultSidebar>
    </>
  );
};
