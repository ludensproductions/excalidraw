import {
  compressData,
  decompressData,
} from "@excalidraw/excalidraw/data/encode";
import {
  decryptData,
  generateEncryptionKey,
  IV_LENGTH_BYTES,
} from "@excalidraw/excalidraw/data/encryption";
import { serializeAsJSON } from "@excalidraw/excalidraw/data/json";
import { isInvisiblySmallElement } from "@excalidraw/element";
import { isInitializedImageElement } from "@excalidraw/element";
import { t } from "@excalidraw/excalidraw/i18n";
import {
  formatMB,
  MAX_SCENE_FILE_SIZE_BYTES,
} from "@excalidraw/excalidraw/errors";
import { bytesToHexString } from "@excalidraw/common";

import type { UserIdleState } from "@excalidraw/common";
import type { ImportedDataState } from "@excalidraw/excalidraw/data/types";
import type { SceneBounds } from "@excalidraw/element";
import type {
  ExcalidrawElement,
  FileId,
  OrderedExcalidrawElement,
} from "@excalidraw/element/types";
import type {
  AppState,
  BinaryFileData,
  BinaryFiles,
  SocketId,
} from "@excalidraw/excalidraw/types";
import type { MakeBrand } from "@excalidraw/common/utility-types";

import {
  DELETED_ELEMENT_TIMEOUT,
  FILE_UPLOAD_MAX_BYTES,
  ROOM_ID_BYTES,
} from "../app_constants";
import { appDialog } from "../appDialog";
import { translateErrorMessage } from "../errorMessages";

import { encodeFilesForUpload } from "./FileManager";
import {
  loadShareLinkFromFirebase,
  saveFilesToFirebase,
  saveShareLinkToFirebase,
} from "./firebase";

import type { WS_SUBTYPES } from "../app_constants";

export type SyncableExcalidrawElement = OrderedExcalidrawElement &
  MakeBrand<"SyncableExcalidrawElement">;

export const isSyncableElement = (
  element: OrderedExcalidrawElement,
): element is SyncableExcalidrawElement => {
  if (element.isDeleted) {
    if (element.updated > Date.now() - DELETED_ELEMENT_TIMEOUT) {
      return true;
    }
    return false;
  }
  return !isInvisiblySmallElement(element);
};

export const getSyncableElements = (
  elements: readonly OrderedExcalidrawElement[],
) =>
  elements.filter((element) =>
    isSyncableElement(element),
  ) as SyncableExcalidrawElement[];

// Share-link snapshots are now stored in Firebase (see ./firebase.ts).
// The legacy VITE_APP_BACKEND_V2_* env vars are no longer required.

const generateRoomId = async () => {
  const buffer = new Uint8Array(ROOM_ID_BYTES);
  window.crypto.getRandomValues(buffer);
  return bytesToHexString(buffer);
};

export type EncryptedData = {
  data: ArrayBuffer;
  iv: Uint8Array;
};

export type SocketUpdateDataSource = {
  INVALID_RESPONSE: {
    type: WS_SUBTYPES.INVALID_RESPONSE;
  };
  SCENE_INIT: {
    type: WS_SUBTYPES.INIT;
    payload: {
      elements: readonly OrderedExcalidrawElement[];
    };
  };
  SCENE_UPDATE: {
    type: WS_SUBTYPES.UPDATE;
    payload: {
      elements: readonly OrderedExcalidrawElement[];
    };
  };
  COLLABORATION_CLOSED: {
    type: WS_SUBTYPES.COLLABORATION_CLOSED;
  };
  MEMBERS_CHANGED: {
    type: WS_SUBTYPES.MEMBERS_CHANGED;
  };
  COMMENTS_CHANGED: {
    type: WS_SUBTYPES.COMMENTS_CHANGED;
  };
  MOUSE_LOCATION: {
    type: WS_SUBTYPES.MOUSE_LOCATION;
    payload: {
      id?: string;
      socketId: SocketId;
      pointer: { x: number; y: number; tool: "pointer" | "laser" };
      button: "down" | "up";
      selectedElementIds: AppState["selectedElementIds"];
      username: string;
    };
  };
  USER_VISIBLE_SCENE_BOUNDS: {
    type: WS_SUBTYPES.USER_VISIBLE_SCENE_BOUNDS;
    payload: {
      id?: string;
      socketId: SocketId;
      username: string;
      sceneBounds: SceneBounds;
    };
  };
  IDLE_STATUS: {
    type: WS_SUBTYPES.IDLE_STATUS;
    payload: {
      id?: string;
      socketId: SocketId;
      userState: UserIdleState;
      username: string;
    };
  };
  USERNAME_UPDATE: {
    type: WS_SUBTYPES.USERNAME_UPDATE;
    payload: {
      id?: string;
      socketId: SocketId;
      username: string;
    };
  };
};

export type SocketUpdateDataIncoming =
  SocketUpdateDataSource[keyof SocketUpdateDataSource];

export type SocketUpdateData =
  SocketUpdateDataSource[keyof SocketUpdateDataSource] & {
    _brand: "socketUpdateData";
  };

// RD-658: the owner's edit link also carries `,edit=<token>`, which lifts the
// read-only of someone who opened the view-only link first
const RE_COLLAB_LINK =
  /^#room=([a-zA-Z0-9_-]+),([a-zA-Z0-9_-]+)(?:(,ro)|,edit=([a-zA-Z0-9]+))?$/;

export const isCollaborationLink = (link: string | null | undefined) => {
  if (!link) {
    return false;
  }
  const hash = new URL(link, window.location.href).hash;
  return RE_COLLAB_LINK.test(hash);
};

export const getCollaborationLinkData = (link: string | null | undefined) => {
  if (!link) {
    return null;
  }
  const hash = new URL(link, window.location.href).hash;
  const match = hash.match(RE_COLLAB_LINK);
  if (match && match[2].length !== 22) {
    void appDialog.error(t("alerts.invalidEncryptionKey"));
    return null;
  }
  return match
    ? {
        roomId: match[1],
        roomKey: match[2],
        readOnly: match[3] === ",ro",
        editToken: match[4] ?? null,
      }
    : null;
};

export const generateCollaborationLinkData = async () => {
  const roomId = await generateRoomId();
  const roomKey = await generateEncryptionKey();

  if (!roomKey) {
    throw new Error("Couldn't generate room key");
  }

  return { roomId, roomKey };
};

export const getCollaborationLink = (data: {
  roomId: string;
  roomKey: string;
  /** RD-658: only in the link the owner shares (see getEditToken) */
  editToken?: string | null;
}) => {
  // RD-574: links always point at the site root, not at /board/<uuid>
  const edit = data.editToken ? `,edit=${data.editToken}` : "";
  return `${window.location.origin}/#room=${data.roomId},${data.roomKey}${edit}`;
};

// RD-572: the view-only link carries its own token, not the room key, so it
// can't be edited into the edit link (see 0025_view_only_links.sql)
export const getReadOnlyCollaborationLink = (viewToken: string) => {
  return `${window.location.origin}/#view=${viewToken}`;
};

export const getViewLinkToken = (hash: string) =>
  hash.match(/^#view=([a-zA-Z0-9]+)$/)?.[1] ?? null;

/**
 * Decodes shareLink data using the legacy buffer format.
 * @deprecated
 */
const legacy_decodeFromBackend = async ({
  buffer,
  decryptionKey,
}: {
  buffer: ArrayBuffer;
  decryptionKey: string;
}) => {
  let decrypted: ArrayBuffer;

  try {
    // Buffer should contain both the IV (fixed length) and encrypted data
    const iv = buffer.slice(0, IV_LENGTH_BYTES);
    const encrypted = buffer.slice(IV_LENGTH_BYTES, buffer.byteLength);
    decrypted = await decryptData(new Uint8Array(iv), encrypted, decryptionKey);
  } catch (error: any) {
    // Fixed IV (old format, backward compatibility)
    const fixedIv = new Uint8Array(IV_LENGTH_BYTES);
    decrypted = await decryptData(fixedIv, buffer, decryptionKey);
  }

  // We need to convert the decrypted array buffer to a string
  const string = new window.TextDecoder("utf-8").decode(
    new Uint8Array(decrypted),
  );
  const data: ImportedDataState = JSON.parse(string);

  return {
    elements: data.elements || null,
    appState: data.appState || null,
    files: data.files || undefined,
  };
};

export type ImportedCopyLinkData = ImportedDataState & {
  copyFrom?: string;
  copyBoard?: string;
};

export const importFromBackend = async (
  id: string,
  decryptionKey: string,
): Promise<ImportedCopyLinkData> => {
  try {
    const buffer = await loadShareLinkFromFirebase(id);

    if (!buffer) {
      await appDialog.error(t("alerts.importBackendFailed"));
      return {};
    }

    try {
      const { data: decodedBuffer } = await decompressData(
        new Uint8Array(buffer),
        {
          decryptionKey,
        },
      );
      const data: ImportedCopyLinkData = JSON.parse(
        new TextDecoder().decode(decodedBuffer),
      );

      return {
        elements: data.elements || null,
        appState: data.appState || null,
        files: data.files || undefined,
        copyFrom: data.copyFrom,
        copyBoard: data.copyBoard,
      };
    } catch (error: any) {
      console.warn(
        "error when decoding shareLink data using the new format:",
        error,
      );
      return legacy_decodeFromBackend({ buffer, decryptionKey });
    }
  } catch (error: any) {
    await appDialog.error(t("alerts.importBackendFailed"));
    console.error(error);
    return {};
  }
};

type ExportToBackendResult =
  | { url: null; errorMessage: string }
  | { url: string; errorMessage: null };

export type ExportCopyLinkMetadata = {
  creatorName?: string | null;
  boardName?: string | null;
};

export const exportToBackend = async (
  elements: readonly ExcalidrawElement[],
  appState: Partial<AppState>,
  files: BinaryFiles,
  metadata?: ExportCopyLinkMetadata,
): Promise<ExportToBackendResult> => {
  const encryptionKey = await generateEncryptionKey("string");

  // RD-574: sender and board name travel inside the encrypted payload instead
  // of ?copyFrom=&copyBoard= query params (shorter link, no email in the URL)
  const payload = await compressData(
    new TextEncoder().encode(
      JSON.stringify({
        ...JSON.parse(serializeAsJSON(elements, appState, files, "database")),
        copyFrom: metadata?.creatorName?.trim() || undefined,
        copyBoard: metadata?.boardName?.trim() || undefined,
      }),
    ),
    { encryptionKey },
  );

  try {
    const filesMap = new Map<FileId, BinaryFileData>();
    for (const element of elements) {
      if (isInitializedImageElement(element) && files[element.fileId]) {
        filesMap.set(element.fileId, files[element.fileId]);
      }
    }

    const filesToUpload = await encodeFilesForUpload({
      files: filesMap,
      encryptionKey,
      maxBytes: FILE_UPLOAD_MAX_BYTES,
    });

    const result = await saveShareLinkToFirebase(payload);
    if ("error" in result) {
      if (result.error === "TOO_BIG") {
        return {
          url: null,
          errorMessage: t("alerts.couldNotCreateShareableLinkTooBig", {
            size: formatMB(result.size),
            max: formatMB(MAX_SCENE_FILE_SIZE_BYTES),
          }),
        };
      }
      return {
        url: null,
        errorMessage: result.message
          ? `${t(
              "alerts.couldNotCreateShareableLink",
            )} (${translateErrorMessage(result.message)})`
          : t("alerts.couldNotCreateShareableLink"),
      };
    }

    // We need to store the key (and less importantly the id) as hash instead
    // of queryParam in order to never send it to the server
    const urlString = `${window.location.origin}/#json=${result.id},${encryptionKey}`;

    await saveFilesToFirebase({
      prefix: `/files/shareLinks/${result.id}`,
      files: filesToUpload,
    });

    return { url: urlString, errorMessage: null };
  } catch (error: any) {
    console.error(error);

    return { url: null, errorMessage: t("alerts.couldNotCreateShareableLink") };
  }
};
