import { t } from "@excalidraw/excalidraw/i18n";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import {
  faCamera,
  faEye,
  faEyeSlash,
  faUser,
} from "@fortawesome/free-solid-svg-icons";
import { useEffect, useRef, useState } from "react";

import {
  changePassword,
  deleteAccount,
  sendAccountDeletionCode,
  updateCurrentProfile,
  type AuthUser,
} from "../auth/authStore";
import {
  AUTH_FIELD_LIMITS,
  normalizeUsername,
  sanitizePasswordInput,
  sanitizeUsernameInput,
  validatePassword,
  validateUsername,
} from "../auth/authValidation";
import { AVATAR_TYPES, fileToAvatar } from "../auth/avatar";
import { appDialog } from "../appDialog";
import { destroyCollabRoomInFirebase } from "../data/firebase";
import { SharedBoardsStore } from "../data/SharedBoardsStore";
import { getErrorMessage } from "../errorMessages";

import "../appDialog.scss";

import "./ProfileDialog.scss";

// a modal <dialog> gets the clicks on its ::backdrop as clicks on itself
const isOnBackdrop = (event: React.MouseEvent<HTMLDialogElement>) => {
  if (event.target !== event.currentTarget) {
    return false;
  }
  const rect = event.currentTarget.getBoundingClientRect();
  return (
    event.clientX < rect.left ||
    event.clientX > rect.right ||
    event.clientY < rect.top ||
    event.clientY > rect.bottom
  );
};

// same length as the SweetAlert hide animation (swal2-hide) in the scss
const CLOSE_ANIMATION_MS = 150;

interface ProfileDialogProps {
  user: AuthUser;
  onClose: () => void;
  onSaved: (user: AuthUser) => void;
}

export const ProfileDialog: React.FC<ProfileDialogProps> = ({
  user,
  onClose,
  onSaved,
}) => {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const pressedOutside = useRef(false);
  const [closing, setClosing] = useState(false);
  const [username, setUsername] = useState(user.username);
  const [avatar, setAvatar] = useState(user.avatar);
  const [isChangingPassword, setIsChangingPassword] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  // id of the password field shown as plain text
  const [visibleField, setVisibleField] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // account deletion (RD-606): "idle" -> code emailed -> deleting
  const [deletionStep, setDeletionStep] = useState<"idle" | "codeSent">("idle");
  const [deletionCode, setDeletionCode] = useState("");
  const [deletionError, setDeletionError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) {
      dialog.showModal();
      // showModal focuses the first button (the X); start on the name instead
      dialog.querySelector<HTMLInputElement>("#profile-username")?.focus();
    }
  }, []);

  // plays the closing animation like the SweetAlert dialogs (RD-675), then
  // lets the parent unmount it
  const close = (afterClose: () => void = onClose) => {
    if (closing) {
      return;
    }
    setClosing(true);
    window.setTimeout(afterClose, CLOSE_ANIMATION_MS);
  };

  const handlePhoto = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    // so choosing the same file again fires another change event
    event.target.value = "";
    if (!file) {
      return;
    }
    setError(null);
    try {
      setAvatar(await fileToAvatar(file));
    } catch (error) {
      setError(getErrorMessage(error));
    }
  };

  const togglePassword = () => {
    setIsChangingPassword((changing) => !changing);
    setCurrentPassword("");
    setNewPassword("");
    setConfirmPassword("");
    setVisibleField(null);
    setError(null);
  };

  const validate = (nextUsername: string): string | null => {
    // a name given by an OAuth provider may not follow these rules; only
    // check it when the user changes it
    const usernameError =
      nextUsername !== user.username && validateUsername(nextUsername);
    if (usernameError) {
      return t(usernameError);
    }
    if (!isChangingPassword) {
      return null;
    }
    if (!currentPassword) {
      return t("profile.errors.currentPasswordRequired");
    }
    const passwordError = validatePassword(newPassword);
    if (passwordError) {
      return t(passwordError);
    }
    if (newPassword !== confirmPassword) {
      return t("auth.errors.passwordsDoNotMatch");
    }
    if (newPassword === currentPassword) {
      return t("profile.errors.samePassword");
    }
    return null;
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving) {
      return;
    }
    const nextUsername = normalizeUsername(username);
    const validationError = validate(nextUsername);
    setError(validationError);
    if (validationError) {
      return;
    }
    if (
      !isChangingPassword &&
      nextUsername === user.username &&
      avatar === user.avatar
    ) {
      close();
      return;
    }

    setSaving(true);
    try {
      let updatedUser = await updateCurrentProfile({
        username: nextUsername,
        avatar,
      });
      if (isChangingPassword) {
        updatedUser = await changePassword(currentPassword, newPassword);
      }
      close(() => onSaved(updatedUser));
    } catch (error) {
      setError(getErrorMessage(error));
      setSaving(false);
    }
  };

  const requestDeletionCode = async () => {
    setDeletionError(null);
    setSaving(true);
    try {
      await sendAccountDeletionCode();
      setDeletionStep("codeSent");
    } catch (error) {
      setDeletionError(getErrorMessage(error));
    } finally {
      setSaving(false);
    }
  };

  const confirmDeletion = async () => {
    if (!deletionCode.trim()) {
      setDeletionError(t("profile.deleteAccount.codeRequired"));
      return;
    }
    setDeletionError(null);
    setSaving(true);
    try {
      await deleteAccount(deletionCode, async (userId) => {
        // the rooms' scene rows go with the account; their files are in
        // storage, which only the storage API can remove
        const owned = (await SharedBoardsStore.getAll()).filter(
          (board) => board.createdBy === userId,
        );
        await Promise.all(
          owned.map((board) => destroyCollabRoomInFirebase(board.roomId)),
        );
      });
      onClose();
      void appDialog.toast({ title: t("profile.deleteAccount.deleted") });
    } catch (error) {
      setDeletionError(getErrorMessage(error));
      setSaving(false);
    }
  };

  const passwordField = (
    id: string,
    label: string,
    value: string,
    setValue: (value: string) => void,
    isCurrent = false,
  ) => {
    const isVisible = visibleField === id;
    const toggleLabel = isVisible
      ? t("profile.hidePassword")
      : t("profile.showPassword");
    return (
      <div className="profile-dialog__field">
        <label htmlFor={id}>{label}</label>
        <div className="profile-dialog__password">
          <input
            id={id}
            type={isVisible ? "text" : "password"}
            value={value}
            // the current password may predate today's rules: don't alter it
            onChange={(event) =>
              setValue(
                isCurrent
                  ? event.target.value
                  : sanitizePasswordInput(event.target.value),
              )
            }
            maxLength={isCurrent ? undefined : AUTH_FIELD_LIMITS.password.max}
            autoComplete={isCurrent ? "current-password" : "new-password"}
            // while visible, browsers would spell check it as regular text
            autoCapitalize="none"
            spellCheck={false}
            disabled={saving}
          />
          <button
            type="button"
            className="profile-dialog__password-toggle"
            onClick={() => setVisibleField(isVisible ? null : id)}
            aria-label={`${toggleLabel}: ${label}`}
            aria-controls={id}
            title={toggleLabel}
            disabled={saving}
          >
            <FontAwesomeIcon icon={isVisible ? faEyeSlash : faEye} />
          </button>
        </div>
      </div>
    );
  };

  return (
    <dialog
      ref={dialogRef}
      className={`app-swal profile-dialog${
        closing ? " profile-dialog--closing" : ""
      }`}
      aria-labelledby="profile-dialog-title"
      onCancel={(event) => {
        // Escape: animate instead of the native instant close
        event.preventDefault();
        if (!saving) {
          close();
        }
      }}
      onClose={onClose}
      // close on a click on the backdrop, like the other dialogs (RD-675);
      // the press must start there too, so selecting text and releasing
      // outside doesn't close it
      onMouseDown={(event) => {
        pressedOutside.current = isOnBackdrop(event);
      }}
      onClick={(event) => {
        if (!saving && pressedOutside.current && isOnBackdrop(event)) {
          close();
        }
      }}
    >
      {/* same X as the SweetAlert dialogs */}
      <button
        type="button"
        className="app-swal__close profile-dialog__close"
        aria-label={t("buttons.close")}
        title={t("buttons.close")}
        onClick={() => close()}
        disabled={saving}
      >
        ×
      </button>
      <form onSubmit={handleSubmit} noValidate>
        <h2 id="profile-dialog-title" className="app-swal__title">
          {t("profile.title")}
        </h2>

        <div className="profile-dialog__photo">
          {/* RD-566: the photo itself opens the file picker too */}
          <button
            type="button"
            className="profile-dialog__avatar"
            onClick={() => fileInputRef.current?.click()}
            disabled={saving}
            title={t("profile.changePhoto")}
            aria-label={t("profile.changePhoto")}
          >
            {avatar ? (
              <img src={avatar} alt={t("profile.photo")} />
            ) : (
              <FontAwesomeIcon icon={faUser} />
            )}
            <span className="profile-dialog__avatar-badge" aria-hidden="true">
              <FontAwesomeIcon icon={faCamera} />
            </span>
          </button>
          <div className="profile-dialog__photo-actions">
            <button
              type="button"
              className="profile-dialog__link"
              onClick={() => fileInputRef.current?.click()}
              disabled={saving}
            >
              {t("profile.changePhoto")}
            </button>
            {avatar && (
              <button
                type="button"
                className="profile-dialog__link profile-dialog__link--danger"
                onClick={() => setAvatar(null)}
                disabled={saving}
              >
                {t("profile.removePhoto")}
              </button>
            )}
            <p className="profile-dialog__hint">{t("profile.photoHint")}</p>
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept={AVATAR_TYPES.join(",")}
            aria-label={t("profile.changePhoto")}
            onChange={handlePhoto}
            hidden
          />
        </div>

        <div className="profile-dialog__field">
          <label htmlFor="profile-username">{t("auth.fields.username")}</label>
          <input
            id="profile-username"
            type="text"
            value={username}
            onChange={(event) =>
              setUsername(sanitizeUsernameInput(event.target.value))
            }
            maxLength={AUTH_FIELD_LIMITS.username.max}
            autoComplete="off"
            disabled={saving}
          />
        </div>

        <div className="profile-dialog__field">
          <label htmlFor="profile-email">{t("auth.fields.email")}</label>
          <input
            id="profile-email"
            type="email"
            value={user.email}
            // lets the password manager tie the new password to this account
            autoComplete="username"
            readOnly
          />
        </div>

        {user.hasPassword && (
          <button
            type="button"
            className="profile-dialog__link"
            onClick={togglePassword}
            aria-expanded={isChangingPassword}
            disabled={saving}
          >
            {isChangingPassword
              ? t("profile.keepPassword")
              : t("profile.changePassword")}
          </button>
        )}

        {isChangingPassword && (
          <>
            {passwordField(
              "profile-current-password",
              t("profile.currentPassword"),
              currentPassword,
              setCurrentPassword,
              true,
            )}
            {passwordField(
              "profile-new-password",
              t("auth.fields.newPassword"),
              newPassword,
              setNewPassword,
            )}
            <p className="profile-dialog__hint">
              {t("auth.placeholders.newPassword")}
            </p>
            {passwordField(
              "profile-confirm-password",
              t("auth.fields.confirmPassword"),
              confirmPassword,
              setConfirmPassword,
            )}
            <p className="profile-dialog__hint">
              {t("profile.passwordSessionsHint")}
            </p>
          </>
        )}

        {error && (
          <p className="profile-dialog__error" role="alert">
            {error}
          </p>
        )}

        <div className="app-swal__actions profile-dialog__actions">
          <button
            type="button"
            className="app-swal__button"
            onClick={() => close()}
            disabled={saving}
          >
            {t("app.cancel")}
          </button>
          <button
            type="submit"
            className="app-swal__button app-swal__button--primary"
            disabled={saving}
          >
            {saving ? t("app.saving") : t("app.save")}
          </button>
        </div>
      </form>

      <section
        className="profile-dialog__danger"
        aria-labelledby="profile-delete-title"
      >
        <h3 id="profile-delete-title" className="profile-dialog__danger-title">
          {t("profile.deleteAccount.title")}
        </h3>
        <p className="profile-dialog__hint">
          {t("profile.deleteAccount.consequences")}
        </p>
        {deletionStep === "idle" ? (
          <button
            type="button"
            className="app-swal__button profile-dialog__danger-button"
            onClick={() => void requestDeletionCode()}
            disabled={saving}
          >
            {t("profile.deleteAccount.sendCode")}
          </button>
        ) : (
          <>
            <p className="profile-dialog__hint">
              {t("profile.deleteAccount.codeSent", { email: user.email })}
            </p>
            <div className="profile-dialog__field">
              <label htmlFor="profile-delete-code">
                {t("profile.deleteAccount.code")}
              </label>
              <input
                id="profile-delete-code"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                value={deletionCode}
                onChange={(event) =>
                  setDeletionCode(event.target.value.replace(/\D/g, ""))
                }
                maxLength={10}
                disabled={saving}
              />
            </div>
            <div className="app-swal__actions profile-dialog__actions">
              <button
                type="button"
                className="app-swal__button"
                onClick={() => {
                  setDeletionStep("idle");
                  setDeletionCode("");
                  setDeletionError(null);
                }}
                disabled={saving}
              >
                {t("app.cancel")}
              </button>
              <button
                type="button"
                className="app-swal__button profile-dialog__danger-button"
                onClick={() => void confirmDeletion()}
                disabled={saving}
              >
                {t("profile.deleteAccount.confirm")}
              </button>
            </div>
          </>
        )}
        {deletionError && (
          <p className="profile-dialog__error" role="alert">
            {deletionError}
          </p>
        )}
      </section>
    </dialog>
  );
};
