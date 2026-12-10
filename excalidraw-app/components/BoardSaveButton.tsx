import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "@excalidraw/excalidraw";

import {
  activeBoardAtom,
  appJotaiStore,
  autoSaveStatusAtom,
  offlineSyncStatusAtom,
  useAtomValue,
} from "../app-jotai";
import { activeRoomLinkAtom, isCollaboratingAtom } from "../collab/Collab";
import { getCollaborationLinkData } from "../data";
import { SharedBoardsStore } from "../data/SharedBoardsStore";
import { useRenameBoard } from "../hooks/useRenameBoard";
import { useSaveBoard } from "../hooks/useSaveBoard";

import "./BoardSaveButton.scss";

const SaveIcon = () => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M19 21H5a2 2 0 01-2-2V5a2 2 0 012-2h11l5 5v11a2 2 0 01-2 2z" />
    <polyline points="17 21 17 13 7 13 7 21" />
    <polyline points="7 3 7 8 15 8" />
  </svg>
);

const AUTO_SAVE_LABELS = {
  unsaved: "app.autoSaveUnsaved",
  saving: "app.autoSaveSaving",
  saved: "app.autoSaveSaved",
  error: "app.autoSaveError",
} as const;

/** Name of the open board next to "Volver"; its owner clicks it to rename
 *  (RD-580). Guests of a shared board have no board of their own, so the
 *  name comes from the shared board. */
export const BoardTitle: React.FC<{
  isCollaborating: boolean;
  isCollabEnabled: boolean;
}> = (props) => {
  const { t } = useI18n();
  const activeBoard = useAtomValue(activeBoardAtom);
  const activeRoomLink = useAtomValue(activeRoomLinkAtom);
  const [sharedName, setSharedName] = useState<string | null>(null);
  const { canRename, renameBoard } = useRenameBoard(props);

  useEffect(() => {
    const linkData = activeRoomLink
      ? getCollaborationLinkData(activeRoomLink)
      : null;
    if (activeBoard.name || !linkData) {
      return;
    }
    let isCancelled = false;
    SharedBoardsStore.getByRoom(linkData.roomId, linkData.roomKey)
      .then((board) => !isCancelled && setSharedName(board?.name ?? null))
      .catch(() => {
        // the name is a nicety: no error dialog for it
      });
    return () => {
      isCancelled = true;
    };
  }, [activeBoard.name, activeRoomLink]);

  const name = activeBoard.name || sharedName;
  if (!name) {
    return null;
  }
  return canRename ? (
    <button
      type="button"
      className="board-title board-title--editable"
      title={`${t("app.renameBoard")}: ${name}`}
      onClick={() => void renameBoard()}
    >
      {name}
    </button>
  ) : (
    <span className="board-title" title={name}>
      {name}
    </span>
  );
};

const svgProps = {
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  "aria-hidden": true,
} as const;

const AUTO_SAVE_ICONS = {
  // pencil: there are changes waiting to be saved
  unsaved: (
    <svg {...svgProps}>
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4z" />
    </svg>
  ),
  // arrows going round while it saves
  saving: (
    <svg {...svgProps}>
      <path d="M21 12a9 9 0 01-15.5 6.2L3 16" />
      <path d="M3 12a9 9 0 0115.5-6.2L21 8" />
      <polyline points="21 3 21 8 16 8" />
      <polyline points="3 21 3 16 8 16" />
    </svg>
  ),
  saved: <SaveIcon />,
  error: (
    <svg {...svgProps}>
      <circle cx="12" cy="12" r="9" />
      <line x1="12" y1="7.5" x2="12" y2="12.5" />
      <line x1="12" y1="16.2" x2="12" y2="16.3" />
    </svg>
  ),
} as const;

/** Autosave state of the open board, next to "Volver" (RD-589); an icon with
 *  the state as its tooltip, to keep the row short (RD-580). */
export const AutoSaveIndicator: React.FC = () => {
  const status = useAtomValue(autoSaveStatusAtom);
  const { t } = useI18n();

  if (status === "idle") {
    return <OfflineSyncNotice />;
  }
  const label = t(AUTO_SAVE_LABELS[status]);
  return (
    <>
      <OfflineSyncNotice />
      <span
        className={`autosave-status autosave-status--${status}`}
        role="status"
        aria-live="polite"
        aria-label={label}
        title={label}
      >
        {AUTO_SAVE_ICONS[status]}
      </span>
    </>
  );
};

const OFFLINE_SYNC_LABELS = {
  offline: "app.offlineSyncOffline",
  reconnecting: "app.offlineSyncReconnecting",
  synced: "app.offlineSyncSynced",
} as const;

const SYNCED_NOTICE_MS = 3000;

/** Connection notice over the canvas of a personal board (RD-620). */
const OfflineSyncNotice: React.FC = () => {
  const status = useAtomValue(offlineSyncStatusAtom);
  // shared boards keep their own offline warning
  const isCollaborating = useAtomValue(isCollaboratingAtom);
  const { t } = useI18n();

  useEffect(() => {
    if (status !== "synced") {
      return;
    }
    const timer = setTimeout(
      () => appJotaiStore.set(offlineSyncStatusAtom, "online"),
      SYNCED_NOTICE_MS,
    );
    return () => clearTimeout(timer);
  }, [status]);

  if (status === "online" || isCollaborating) {
    return null;
  }
  // out of the "Volver" row, whose styles stretch every child; inside
  // .excalidraw for the theme colors
  return createPortal(
    <div
      className={`offline-sync-notice offline-sync-notice--${status}`}
      role="status"
      aria-live="polite"
    >
      {t(OFFLINE_SYNC_LABELS[status])}
    </div>,
    document.querySelector(".excalidraw") ?? document.body,
  );
};

export const BoardSaveButton: React.FC = () => {
  const { save, status, activeBoard } = useSaveBoard();
  const { t } = useI18n();

  const label =
    status === "saving"
      ? t("app.saving")
      : status === "saved"
      ? t("app.saved")
      : activeBoard.name ?? t("app.saveBoard");

  return (
    <button
      className={`board-save-btn${
        status === "saved" ? " board-save-btn--saved" : ""
      }`}
      onClick={() => {
        void save();
      }}
      disabled={status === "saving"}
      title={
        activeBoard.name
          ? `${t("app.saveBoard")} "${activeBoard.name}"`
          : t("app.saveBoard")
      }
    >
      {status !== "saved" && <SaveIcon />}
      <span className="board-save-btn__label">{label}</span>
    </button>
  );
};
