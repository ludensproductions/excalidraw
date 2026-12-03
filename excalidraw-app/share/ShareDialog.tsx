import { trackEvent } from "@excalidraw/excalidraw/analytics";
import { copyTextToSystemClipboard } from "@excalidraw/excalidraw/clipboard";
import { Dialog } from "@excalidraw/excalidraw/components/Dialog";
import { FilledButton } from "@excalidraw/excalidraw/components/FilledButton";
import { RadioGroup } from "@excalidraw/excalidraw/components/RadioGroup";
import { TextField } from "@excalidraw/excalidraw/components/TextField";
import {
  LinkIcon,
  pencilIcon,
  playerPlayIcon,
  playerStopFilledIcon,
} from "@excalidraw/excalidraw/components/icons";
import { useUIAppState } from "@excalidraw/excalidraw/context/ui-appState";
import { useI18n } from "@excalidraw/excalidraw/i18n";
import { getFrame } from "@excalidraw/common";
import { useCallback, useEffect, useRef, useState } from "react";

import { atom, useAtom, useAtomValue } from "../app-jotai";
import { appDialog } from "../appDialog";
import {
  AUTH_FIELD_LIMITS,
  normalizeUsername,
  validateUsername,
} from "../auth/authValidation";
import { activeRoomLinkAtom, isOwnerAtom } from "../collab/Collab";
import {
  getCollaborationLinkData,
  getReadOnlyCollaborationLink,
} from "../data";

import { SharedBoardsStore } from "../data/SharedBoardsStore";
import { dashboardState } from "../dashboardState";
import { getErrorMessage } from "../errorMessages";

import "./ShareDialog.scss";
import { QRCode } from "./QRCode";

import type { CollabAPI } from "../collab/Collab";
import type { SharedBoard } from "../data/SharedBoardsStore";

type OnExportToBackend = () => void;
type ShareDialogType = "collaborationOnly" | "copyOnly";

export const shareDialogStateAtom = atom<
  { isOpen: false } | { isOpen: true; type: ShareDialogType }
>({ isOpen: false });

export type ShareDialogProps = {
  collabAPI: CollabAPI | null;
  handleClose: () => void;
  onExportToBackend: OnExportToBackend;
  type: ShareDialogType;
};

/** Owner only: who's on the board, their permission, and removing them
 *  (RD-602). Changes reach the member within the room status check. */
const SharedMembersList = ({
  roomId,
  roomKey,
}: {
  roomId: string;
  roomKey: string;
}) => {
  const { t } = useI18n();
  const [board, setBoard] = useState<SharedBoard | null>(null);

  const load = useCallback(async () => {
    setBoard(await SharedBoardsStore.getByRoom(roomId, roomKey));
  }, [roomId, roomKey]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!board) {
    return null;
  }

  const members = board.members.filter(
    (member) => member.userId !== board.createdBy,
  );

  const setReadOnly = async (userId: string, readOnly: boolean) => {
    try {
      await appDialog.withLoading(t("shareDialog.savingPermission"), () =>
        SharedBoardsStore.setMemberReadOnly(board.id, userId, readOnly),
      );
      await load();
    } catch (error) {
      await appDialog.error(t("app.userActionFailed"), getErrorMessage(error));
    }
  };

  const removeMember = async (userId: string, username: string) => {
    const confirmed = await appDialog.confirm({
      title: t("shareDialog.removeMemberTitle", { name: username }),
      text: t("shareDialog.removeMemberText"),
      confirmButtonText: t("shareDialog.removeMember"),
      danger: true,
    });
    if (!confirmed) {
      return;
    }
    try {
      await appDialog.withLoading(t("shareDialog.removingMember"), () =>
        SharedBoardsStore.removeMember(board.id, userId),
      );
      await load();
      void appDialog.toast({ title: t("shareDialog.memberRemoved") });
    } catch (error) {
      await appDialog.error(t("app.userActionFailed"), getErrorMessage(error));
    }
  };

  return (
    <div className="ShareDialog__members">
      <div className="ShareDialog__members__title">
        {t("shareDialog.members")}
      </div>
      {members.length === 0 ? (
        <p className="ShareDialog__members__empty">
          {t("shareDialog.noMembersYet")}
        </p>
      ) : (
        members.map((member) => (
          <div key={member.userId} className="ShareDialog__members__row">
            <span
              className="ShareDialog__members__name"
              title={member.username}
            >
              {member.username}
            </span>
            <RadioGroup
              name={`member-permission-${member.userId}`}
              value={member.readOnly}
              onChange={(readOnly) => void setReadOnly(member.userId, readOnly)}
              choices={[
                {
                  value: false,
                  label: t("shareDialog.qrEditMode"),
                  ariaLabel: `${member.username}: ${t(
                    "shareDialog.qrEditMode",
                  )}`,
                },
                {
                  value: true,
                  label: t("shareDialog.qrViewOnlyMode"),
                  ariaLabel: `${member.username}: ${t(
                    "shareDialog.qrViewOnlyMode",
                  )}`,
                },
              ]}
            />
            <button
              type="button"
              className="ShareDialog__members__remove"
              onClick={() => void removeMember(member.userId, member.username)}
            >
              {t("shareDialog.removeMember")}
            </button>
          </div>
        ))
      )}
    </div>
  );
};

const ActiveRoomDialog = ({
  collabAPI,
  activeRoomLink,
  handleClose,
}: {
  collabAPI: CollabAPI;
  activeRoomLink: string;
  handleClose: () => void;
}) => {
  const { t } = useI18n();
  const ref = useRef<HTMLInputElement>(null);
  const readOnlyRef = useRef<HTMLInputElement>(null);
  const isOwner = useAtomValue(isOwnerAtom);
  const [displayUsername, setDisplayUsername] = useState(() =>
    collabAPI.getUsername(),
  );

  const linkData = getCollaborationLinkData(activeRoomLink);
  const readOnlyLink = linkData
    ? getReadOnlyCollaborationLink(linkData)
    : activeRoomLink;
  const [isQRCodeReadOnly, setIsQRCodeReadOnly] = useState(false);

  useEffect(() => {
    setDisplayUsername(collabAPI.getUsername());
  }, [collabAPI]);

  const copyRoomLink = async () => {
    try {
      await copyTextToSystemClipboard(activeRoomLink);
    } catch (e) {
      collabAPI.setCollabError(t("errors.copyToSystemClipboardFailed"));
    }
    ref.current?.select();
  };

  const copyReadOnlyLink = async () => {
    try {
      await copyTextToSystemClipboard(readOnlyLink);
    } catch (e) {
      collabAPI.setCollabError(t("errors.copyToSystemClipboardFailed"));
    }
    readOnlyRef.current?.select();
  };

  const editUsername = async () => {
    const currentUsername = displayUsername || collabAPI.getUsername();
    const nextUsername = await appDialog.promptText({
      title: t("app.editBoardUsername"),
      label: t("app.newBoardUsername"),
      initialValue: currentUsername,
      confirmButtonText: t("app.save"),
      requiredMessage: t("app.fieldRequired"),
      maxLength: AUTH_FIELD_LIMITS.username.max,
    });

    if (!nextUsername) {
      return;
    }

    const normalizedUsername = normalizeUsername(nextUsername);
    if (normalizedUsername === currentUsername) {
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
      await collabAPI.setBoardUsername(normalizedUsername);
      setDisplayUsername(normalizedUsername);
      void appDialog.toast({ title: t("app.boardUserUpdatedSuccessfully") });
    } catch (error) {
      await appDialog.error(t("app.userActionFailed"), getErrorMessage(error));
    }
  };

  return (
    <>
      <h3 className="ShareDialog__active__header">
        {t("labels.liveCollaboration").replace(/\./g, "")}
      </h3>
      <div className="ShareDialog__active__nameRow">
        <TextField
          value={displayUsername}
          placeholder={t("labels.yourName")}
          label={t("labels.yourName")}
          readonly
          fullWidth
        />
        <FilledButton
          size="large"
          variant="icon"
          label={t("app.editBoardUsername")}
          icon={pencilIcon}
          className="ShareDialog__active__editName"
          onClick={editUsername}
        />
      </div>
      {isOwner && (
        <>
          <TextField
            ref={ref}
            label={t("shareDialog.editLink")}
            readonly
            fullWidth
            value={activeRoomLink}
            onCopy={copyRoomLink}
          />
          <TextField
            ref={readOnlyRef}
            label={t("shareDialog.viewOnlyLink")}
            readonly
            fullWidth
            value={readOnlyLink}
            onCopy={copyReadOnlyLink}
          />
          <div className="ShareDialog__active__qrMode">
            <RadioGroup
              name="qrMode"
              value={isQRCodeReadOnly}
              onChange={setIsQRCodeReadOnly}
              choices={[
                {
                  value: false,
                  label: t("shareDialog.qrEditMode"),
                  ariaLabel: t("shareDialog.qrEditMode"),
                },
                {
                  value: true,
                  label: t("shareDialog.qrViewOnlyMode"),
                  ariaLabel: t("shareDialog.qrViewOnlyMode"),
                },
              ]}
            />
          </div>
          <QRCode value={isQRCodeReadOnly ? readOnlyLink : activeRoomLink} />
          {linkData && (
            <SharedMembersList
              roomId={linkData.roomId}
              roomKey={linkData.roomKey}
            />
          )}
        </>
      )}
      <div className="ShareDialog__active__description">
        <p>
          <span role="img" aria-hidden="true">
            🔒{" "}
          </span>
          {t("roomDialog.desc_privacy")}
        </p>
        <p>
          {t(
            isOwner
              ? "roomDialog.desc_stopSession"
              : "roomDialog.desc_exitSession",
          )}
        </p>
      </div>

      <div className="ShareDialog__active__actions">
        {isOwner ? (
          <FilledButton
            size="large"
            variant="outlined"
            color="danger"
            label={t("roomDialog.button_stopSession")}
            icon={playerStopFilledIcon}
            onClick={async () => {
              trackEvent("share", "room closed");
              const didStop = await collabAPI.stopCollaboration();
              if (didStop) {
                handleClose();
                void appDialog.toast({
                  title: t("app.sharedSessionFinalizedSuccessfully"),
                });
              }
            }}
          />
        ) : (
          <FilledButton
            size="large"
            variant="outlined"
            color="danger"
            label={t("roomDialog.button_leaveSession")}
            icon={playerStopFilledIcon}
            onClick={async () => {
              trackEvent("share", "room left");
              handleClose();
              const didLeave = await collabAPI.leaveCollaboration();
              dashboardState.getOnBack()?.();
              if (didLeave) {
                void appDialog.toast({
                  title: t("app.sharedBoardLeftSuccessfully"),
                });
              }
            }}
          />
        )}
      </div>
    </>
  );
};

const ShareDialogPicker = (props: ShareDialogProps) => {
  const { t } = useI18n();
  // the blocking spinner also prevents a second click. The picker unmounts
  // once the room link arrives; close the spinner then, not when
  // startCollaboration resolves (that waits for the scene sync)
  const closeLoadingRef = useRef<(() => void) | null>(null);
  const closeLoading = () => {
    closeLoadingRef.current?.();
    closeLoadingRef.current = null;
  };
  useEffect(() => closeLoading, []);

  const { collabAPI } = props;

  const startCollabJSX =
    collabAPI && props.type !== "copyOnly" ? (
      <>
        <div className="ShareDialog__picker__header">
          {t("labels.liveCollaboration").replace(/\./g, "")}
        </div>

        <div className="ShareDialog__picker__description">
          <div style={{ marginBottom: "1em" }}>
            {t("roomDialog.desc_intro")}
          </div>
          {t("roomDialog.desc_privacy")}
        </div>

        <div className="ShareDialog__picker__button">
          <FilledButton
            size="large"
            label={t("roomDialog.button_startSession")}
            icon={playerPlayIcon}
            onClick={() => {
              trackEvent("share", "room creation", `ui (${getFrame()})`);
              closeLoadingRef.current = appDialog.loading(
                t("app.startingSession"),
              );
              void collabAPI
                .startCollaboration(null)
                .then((scene) => {
                  // null = bailed out before opening the room
                  if (scene === null) {
                    closeLoading();
                  }
                })
                .catch(closeLoading);
            }}
          />
        </div>

        {props.type !== "collaborationOnly" && (
          <div className="ShareDialog__separator">
            <span>{t("shareDialog.or")}</span>
          </div>
        )}
      </>
    ) : null;

  return (
    <>
      {startCollabJSX}

      {props.type !== "collaborationOnly" && (
        <>
          <div className="ShareDialog__picker__header">
            {t("exportDialog.send_copy_title")}
          </div>
          <div className="ShareDialog__picker__description">
            {t("exportDialog.link_details")}
          </div>

          <div className="ShareDialog__picker__button">
            <FilledButton
              size="large"
              label={t("exportDialog.link_button")}
              icon={LinkIcon}
              onClick={async () => {
                await props.onExportToBackend();
                props.handleClose();
              }}
            />
          </div>
        </>
      )}
    </>
  );
};

const ShareDialogInner = (props: ShareDialogProps) => {
  const activeRoomLink = useAtomValue(activeRoomLinkAtom);

  return (
    <Dialog
      size="small"
      onCloseRequest={props.handleClose}
      title={false}
      className="ShareDialog-modal"
    >
      <div className="ShareDialog">
        {props.collabAPI && activeRoomLink && props.type !== "copyOnly" ? (
          <ActiveRoomDialog
            collabAPI={props.collabAPI}
            activeRoomLink={activeRoomLink}
            handleClose={props.handleClose}
          />
        ) : (
          <ShareDialogPicker {...props} />
        )}
      </div>
    </Dialog>
  );
};

export const ShareDialog = (props: {
  collabAPI: CollabAPI | null;
  onExportToBackend: OnExportToBackend;
}) => {
  const [shareDialogState, setShareDialogState] = useAtom(shareDialogStateAtom);

  const { openDialog } = useUIAppState();

  useEffect(() => {
    if (openDialog) {
      setShareDialogState({ isOpen: false });
    }
  }, [openDialog, setShareDialogState]);

  if (!shareDialogState.isOpen) {
    return null;
  }

  return (
    <ShareDialogInner
      handleClose={() => setShareDialogState({ isOpen: false })}
      collabAPI={props.collabAPI}
      onExportToBackend={props.onExportToBackend}
      type={shareDialogState.type}
    />
  );
};
