import { useI18n } from "@excalidraw/excalidraw/index";

import {
  activeBoardAtom,
  appJotaiStore,
  isReadOnlySessionAtom,
  useAtom,
  useAtomValue,
} from "../app-jotai";
import { appDialog } from "../appDialog";
import { getCurrentUser } from "../auth/authStore";
import { activeRoomLinkAtom, isOwnerAtom } from "../collab/Collab";
import { getCollaborationLinkData } from "../data";
import { DrawingsStore } from "../data/DrawingsStore";
import { SharedBoardsStore } from "../data/SharedBoardsStore";
import { dashboardState } from "../dashboardState";
import { getBoardMenuPermissions } from "../permissions/boardMenuPermissions";

import { useSaveBoard } from "./useSaveBoard";

/** "Renombrar tablero" from the main menu and from the board name next to
 *  "Volver" (RD-580) */
export const useRenameBoard = ({
  isCollaborating,
  isCollabEnabled,
}: {
  isCollaborating: boolean;
  isCollabEnabled: boolean;
}) => {
  const { t } = useI18n();
  const { save: saveBoard } = useSaveBoard();
  const [activeBoard, setActiveBoard] = useAtom(activeBoardAtom);
  const activeRoomLink = useAtomValue(activeRoomLinkAtom);
  const isCollaborationOwner = useAtomValue(isOwnerAtom);
  const isReadOnlySession = useAtomValue(isReadOnlySessionAtom);
  const canRename = getBoardMenuPermissions({
    isAuthenticated: !!getCurrentUser(),
    hasHomeNavigation: !!dashboardState.getOnBack(),
    isCollabEnabled,
    isCollaborating,
    isCollaborationOwner,
    isReadOnlySession,
  }).renameBoard;

  const renameSharedBoardIfNeeded = async (name: string) => {
    if (!isCollaborating || !isCollaborationOwner || !activeRoomLink) {
      return;
    }

    const linkData = getCollaborationLinkData(activeRoomLink);
    if (!linkData) {
      return;
    }

    await SharedBoardsStore.renameByRoom(
      linkData.roomId,
      linkData.roomKey,
      name,
    );
  };

  const renameBoard = async () => {
    if (!canRename) {
      await appDialog.alert({
        title: t("app.onlyOwnerCanRename"),
        text: t("app.onlyOwnerCanRenameText"),
        icon: "info",
      });
      return;
    }

    const trimmed = await appDialog.promptText({
      title: t("app.renameBoard"),
      label: t("app.newName"),
      initialValue: activeBoard.name ?? "",
      confirmButtonText: t("app.rename"),
      requiredMessage: t("app.enterBoardName"),
    });
    if (!trimmed || trimmed === activeBoard.name) {
      return;
    }
    const isTaken = await DrawingsStore.isNameTaken(
      trimmed,
      activeBoard.id ?? undefined,
    );
    if (isTaken) {
      await appDialog.alert({
        title: t("app.duplicateName"),
        icon: "warning",
      });
      return;
    }

    if (activeBoard.id) {
      await DrawingsStore.rename(activeBoard.id, trimmed);
      await renameSharedBoardIfNeeded(trimmed);
      setActiveBoard({ id: activeBoard.id, name: trimmed });
      appJotaiStore.set(activeBoardAtom, { id: activeBoard.id, name: trimmed });
      void appDialog.toast({ title: t("app.boardRenamedSuccessfully") });
      return;
    }

    const record = await saveBoard({ name: trimmed });
    if (record) {
      await renameSharedBoardIfNeeded(trimmed);
    }
  };

  return { canRename, renameBoard };
};
