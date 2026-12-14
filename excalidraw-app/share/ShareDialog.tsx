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
import {
  formatMB,
  MAX_SCENE_FILE_SIZE_BYTES,
} from "@excalidraw/excalidraw/errors";
import { getFrame } from "@excalidraw/common";
import clsx from "clsx";
import { useEffect, useRef, useState } from "react";

import { atom, useAtom, useAtomValue } from "../app-jotai";
import { FILE_UPLOAD_MAX_BYTES } from "../app_constants";
import { appDialog } from "../appDialog";
import {
  AUTH_FIELD_LIMITS,
  normalizeUsername,
  validateUsername,
} from "../auth/authValidation";
import {
  activeRoomLinkAtom,
  isOfflineAtom,
  isOwnerAtom,
  membersChangedAtAtom,
} from "../collab/Collab";
import {
  getCollaborationLink,
  getCollaborationLinkData,
  getReadOnlyCollaborationLink,
} from "../data";

import { SharedBoardsStore } from "../data/SharedBoardsStore";
import { dashboardState } from "../dashboardState";
import { getErrorMessage } from "../errorMessages";

import "./ShareDialog.scss";
import { QRCode } from "./QRCode";

import type { CollabAPI } from "../collab/Collab";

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

type MemberAccess = "edit" | "view" | "none";

type MemberRow = {
  userId: string;
  username: string;
  access: MemberAccess;
};

// Placeholders with the shape of what is still loading, so the dialog doesn't
// open half empty and then jump (links, QR and members load from the backend)
const SkeletonBar = ({ className }: { className: string }) => (
  <span
    className={clsx("ShareDialog__skeleton", className)}
    aria-hidden="true"
  />
);

const LinksSkeleton = () => (
  <>
    {[0, 1].map((index) => (
      <div key={index} className="ShareDialog__skeleton__field">
        <SkeletonBar className="ShareDialog__skeleton--label" />
        <SkeletonBar className="ShareDialog__skeleton--input" />
      </div>
    ))}
    <SkeletonBar className="ShareDialog__skeleton--pill" />
    <SkeletonBar className="ShareDialog__skeleton--qr" />
    <SkeletonBar className="ShareDialog__skeleton--caption" />
  </>
);

const MembersSkeleton = () => (
  <div className="ShareDialog__members" aria-hidden="true">
    <SkeletonBar className="ShareDialog__skeleton--label" />
    <div className="ShareDialog__members__row">
      <SkeletonBar className="ShareDialog__skeleton--name" />
      <SkeletonBar className="ShareDialog__skeleton--select" />
    </div>
  </div>
);

/** Owner only: who's on the board and their access (RD-602). One selector
 *  per person: Edición / Solo lectura / Sin acceso. Changes show at once
 *  (reverted if saving fails) and reach the member through the room socket;
 *  removed people stay listed so they can be let back in. */
const SharedMembersList = ({
  collabAPI,
  roomId,
  roomKey,
}: {
  collabAPI: CollabAPI;
  roomId: string;
  roomKey: string;
}) => {
  const { t } = useI18n();
  const [boardId, setBoardId] = useState<string | null>(null);
  const [rows, setRows] = useState<MemberRow[] | null>(null);
  const [saving, setSaving] = useState<ReadonlySet<string>>(new Set());
  const savingRef = useRef(saving);
  savingRef.current = saving;
  // someone joined or left the room: reload so a person who joins while the
  // dialog is open shows up (they're stored before their socket connects)
  const peerCount = useUIAppState().collaborators.size;
  // a member's access changed (e.g. they opened the edit link, RD-658)
  const membersChangedAt = useAtomValue(membersChangedAtAtom);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (savingRef.current.size) {
        return; // don't undo an optimistic change that is still saving
      }
      const board = await SharedBoardsStore.getByRoom(roomId, roomKey);
      if (!board || cancelled) {
        return;
      }
      const removed = await SharedBoardsStore.getRemovedMembers(board.id);
      if (cancelled) {
        return;
      }
      setBoardId(board.id);
      setRows([
        ...board.members
          .filter((member) => member.userId !== board.createdBy)
          .map((member) => ({
            userId: member.userId,
            username: member.username,
            access: (member.readOnly ? "view" : "edit") as MemberAccess,
          })),
        ...removed.map((member) => ({
          userId: member.userId,
          username: member.username || t("app.user"),
          access: "none" as MemberAccess,
        })),
      ]);
    })();
    return () => {
      cancelled = true;
    };
  }, [roomId, roomKey, t, peerCount, membersChangedAt]);

  if (!boardId || !rows) {
    return <MembersSkeleton />;
  }

  const setAccess = (userId: string, access: MemberAccess) =>
    setRows(
      (current) =>
        current &&
        current.map((row) =>
          row.userId === userId ? { ...row, access } : row,
        ),
    );

  const markSaving = (userId: string, on: boolean) =>
    setSaving((current) => {
      const next = new Set(current);
      if (on) {
        next.add(userId);
      } else {
        next.delete(userId);
      }
      return next;
    });

  const saveAccess = async (
    row: MemberRow,
    from: MemberAccess,
    to: MemberAccess,
  ): Promise<boolean> => {
    setAccess(row.userId, to);
    markSaving(row.userId, true);
    try {
      if (to === "none") {
        await SharedBoardsStore.removeMember(boardId, row.userId);
      } else if (from === "none") {
        await SharedBoardsStore.restoreMember(
          boardId,
          row.userId,
          to === "view",
        );
      } else {
        await SharedBoardsStore.setMemberReadOnly(
          boardId,
          row.userId,
          to === "view",
        );
      }
      collabAPI.notifyMembersChanged();
      return true;
    } catch (error) {
      setAccess(row.userId, from);
      await appDialog.error(t("app.userActionFailed"), getErrorMessage(error));
      return false;
    } finally {
      markSaving(row.userId, false);
    }
  };

  const changeAccess = async (row: MemberRow, to: MemberAccess) => {
    const from = row.access;
    if (to === from) {
      return;
    }
    if (to !== "none") {
      if ((await saveAccess(row, from, to)) && from === "none") {
        void appDialog.toast({
          title: t("shareDialog.memberRestored", { name: row.username }),
        });
      }
      return;
    }
    const confirmed = await appDialog.confirm({
      title: t("shareDialog.removeMemberTitle", { name: row.username }),
      text: t("shareDialog.removeMemberText"),
      confirmButtonText: t("shareDialog.noAccess"),
      danger: true,
    });
    if (!confirmed || !(await saveAccess(row, from, "none"))) {
      return;
    }
    const undo = await appDialog.toast({
      title: t("shareDialog.memberRemoved", { name: row.username }),
      actionText: t("buttons.undo"),
    });
    if (undo) {
      await saveAccess({ ...row, access: "none" }, "none", from);
    }
  };

  // people with access first; removed ones last, greyed out
  const sortedRows = [
    ...rows.filter((row) => row.access !== "none"),
    ...rows.filter((row) => row.access === "none"),
  ];

  return (
    <div className="ShareDialog__members">
      <div className="ShareDialog__members__title">
        {t("shareDialog.members")}
      </div>
      {sortedRows.length === 0 ? (
        <p className="ShareDialog__members__empty">
          {t("shareDialog.noMembersYet")}
        </p>
      ) : (
        sortedRows.map((row) => (
          <div
            key={row.userId}
            className={clsx("ShareDialog__members__row", {
              "ShareDialog__members__row--removed": row.access === "none",
            })}
          >
            <span className="ShareDialog__members__name" title={row.username}>
              {row.username}
            </span>
            <select
              className="ShareDialog__members__access"
              aria-label={t("shareDialog.memberAccess", {
                name: row.username,
              })}
              value={row.access}
              disabled={saving.has(row.userId)}
              onChange={(event) =>
                void changeAccess(row, event.target.value as MemberAccess)
              }
            >
              <option value="edit">{t("shareDialog.qrEditMode")}</option>
              <option value="view">{t("shareDialog.qrViewOnlyMode")}</option>
              <option value="none">{t("shareDialog.noAccess")}</option>
            </select>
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
  // RD-572: the view-only link has its own token (owner only)
  const [viewToken, setViewToken] = useState<string | null>(null);
  // RD-658: so does the edit link, so it can lift a view-link read-only
  const [editToken, setEditToken] = useState<string | null>(null);
  // both links are shown together once loaded, with a skeleton until then
  const [linksLoaded, setLinksLoaded] = useState(false);
  useEffect(() => {
    const room = getCollaborationLinkData(activeRoomLink);
    if (!isOwner || !room) {
      return;
    }
    let cancelled = false;
    setLinksLoaded(false);
    void Promise.all([
      SharedBoardsStore.getViewToken(room.roomId, room.roomKey)
        .then((token) => {
          if (!cancelled) {
            setViewToken(token);
          }
        })
        .catch((error) => {
          console.error("Failed to load the view-only link:", error);
        }),
      SharedBoardsStore.getEditToken(room.roomId, room.roomKey)
        .then((token) => {
          if (!cancelled) {
            setEditToken(token);
          }
        })
        .catch((error) => {
          console.error("Failed to load the edit link:", error);
        }),
    ]).then(() => {
      if (!cancelled) {
        setLinksLoaded(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [isOwner, activeRoomLink]);
  const readOnlyLink = viewToken ? getReadOnlyCollaborationLink(viewToken) : "";
  const editLink =
    linkData && editToken
      ? getCollaborationLink({ ...linkData, editToken })
      : activeRoomLink;
  // RD-571: the QR holds the view-only link unless the owner picks edit
  const [isQRCodeReadOnly, setIsQRCodeReadOnly] = useState(true);

  useEffect(() => {
    setDisplayUsername(collabAPI.getUsername());
  }, [collabAPI]);

  const copyRoomLink = async () => {
    try {
      await copyTextToSystemClipboard(editLink);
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
          {!linksLoaded && <LinksSkeleton />}
          {linksLoaded && (
            <>
              <TextField
                ref={ref}
                label={t("shareDialog.editLink")}
                readonly
                fullWidth
                value={editLink}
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
                      value: true,
                      label: t("shareDialog.qrViewOnlyMode"),
                      ariaLabel: t("shareDialog.qrViewOnlyMode"),
                    },
                    {
                      value: false,
                      label: t("shareDialog.qrEditMode"),
                      ariaLabel: t("shareDialog.qrEditMode"),
                    },
                  ]}
                />
              </div>
              {(!isQRCodeReadOnly || readOnlyLink) && (
                <QRCode value={isQRCodeReadOnly ? readOnlyLink : editLink} />
              )}
              <p
                className={clsx("ShareDialog__active__qrCaption", {
                  "ShareDialog__active__qrCaption--edit": !isQRCodeReadOnly,
                })}
                role="status"
              >
                {t(
                  isQRCodeReadOnly
                    ? "shareDialog.qrViewOnlyCaption"
                    : "shareDialog.qrEditCaption",
                )}
              </p>
            </>
          )}
          {linkData && (
            <SharedMembersList
              collabAPI={collabAPI}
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
          <div className="ShareDialog__picker__description ShareDialog__picker__note">
            {t("exportDialog.link_maxSize", {
              maxSize: formatMB(MAX_SCENE_FILE_SIZE_BYTES),
              maxImageSize: formatMB(FILE_UPLOAD_MAX_BYTES),
            })}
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
  // RD-620: copying and sharing need the server, so the dialog is closed
  // while offline (whether it was opened from the top bar, menu or palette)
  const isOffline = useAtomValue(isOfflineAtom);

  useEffect(() => {
    if (openDialog || isOffline) {
      setShareDialogState({ isOpen: false });
    }
  }, [openDialog, isOffline, setShareDialogState]);

  if (!shareDialogState.isOpen || isOffline) {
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
