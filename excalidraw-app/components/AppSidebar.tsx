import { DefaultSidebar, Sidebar, useI18n } from "@excalidraw/excalidraw";
import { messageCircleIcon } from "@excalidraw/excalidraw/components/icons";
import { useEffect } from "react";

import { CommentsPanel } from "./CommentsPanel";

export const AppSidebar = () => {
  const { t, langCode } = useI18n();

  // index.tsx only sets it on load: keep the tab title in the language picked
  // in the editor (RD-581)
  useEffect(() => {
    document.title = t("app.documentTitle");
  }, [t, langCode]);

  return (
    <DefaultSidebar>
      <DefaultSidebar.TabTriggers>
        <Sidebar.TabTrigger tab="comments" title={t("app.comments")}>
          {messageCircleIcon}
        </Sidebar.TabTrigger>
      </DefaultSidebar.TabTriggers>
      <Sidebar.Tab tab="comments">
        <CommentsPanel />
      </Sidebar.Tab>
    </DefaultSidebar>
  );
};
