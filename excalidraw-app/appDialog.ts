import Swal from "sweetalert2";
import "sweetalert2/dist/sweetalert2.min.css";

import { t } from "@excalidraw/excalidraw/i18n";

import { MAX_FIELD_LENGTH } from "./auth/authValidation";
import { translateErrorMessage } from "./errorMessages";
import "./appDialog.scss";

type DialogIcon = "success" | "error" | "warning" | "info" | "question";

// colors live in appDialog.scss (html.dark), so an open dialog follows a
// theme change instead of keeping the one it was opened with
const baseOptions = () => ({
  buttonsStyling: false,
  reverseButtons: true,
  // SweetAlert's default sets html/body to height:auto while a dialog is open;
  // on phones the dashboard is shorter than the screen, so the area below it
  // showed the dark page background instead of the backdrop
  heightAuto: false,
  customClass: {
    popup: "app-swal",
    title: "app-swal__title",
    htmlContainer: "app-swal__content",
    actions: "app-swal__actions",
    input: "app-swal__input",
    confirmButton: "app-swal__button app-swal__button--primary",
    cancelButton: "app-swal__button",
    denyButton: "app-swal__button",
    closeButton: "app-swal__close",
    validationMessage: "app-swal__validation",
  },
});

export const appDialog = {
  async toast(options: {
    title: string;
    icon?: Extract<DialogIcon, "success" | "error" | "warning" | "info">;
    timer?: number;
    /** optional button (e.g. "Deshacer"); resolves true when it's clicked */
    actionText?: string;
  }): Promise<boolean> {
    const optionsBase = baseOptions();

    const result = await Swal.fire({
      ...optionsBase,
      title: options.title,
      icon: options.icon ?? "success",
      toast: true,
      position: "top-end",
      showCloseButton: false,
      showConfirmButton: !!options.actionText,
      confirmButtonText: options.actionText,
      timer: options.timer ?? (options.actionText ? 6000 : 2600),
      timerProgressBar: true,
      customClass: {
        ...optionsBase.customClass,
        popup: `${optionsBase.customClass.popup} app-swal--toast`,
        title: "app-swal__toast-title",
        confirmButton: "app-swal__toast-action",
        actions: "app-swal__toast-actions",
      },
    });
    return result.isConfirmed;
  },

  // non-dismissable spinner; the returned function closes it unless another
  // dialog has replaced it in the meantime
  loading(title: string): () => void {
    const popupClass = "app-swal--loading";
    void Swal.fire({
      ...baseOptions(),
      title,
      allowOutsideClick: false,
      allowEscapeKey: false,
      showConfirmButton: false,
      customClass: {
        ...baseOptions().customClass,
        popup: `app-swal ${popupClass}`,
      },
      didOpen: () => Swal.showLoading(),
    });

    return () => {
      if (Swal.getPopup()?.classList.contains(popupClass)) {
        Swal.close();
      }
    };
  },

  // runs a slow action behind the blocking spinner so it can't be triggered
  // twice and the user knows it's in progress
  async withLoading<T>(title: string, action: () => Promise<T>): Promise<T> {
    const close = this.loading(title);
    try {
      return await action();
    } finally {
      close();
    }
  },

  async alert(options: {
    title: string;
    text?: string;
    icon?: DialogIcon;
    confirmButtonText?: string;
  }): Promise<void> {
    await Swal.fire({
      ...baseOptions(),
      title: options.title,
      text: options.text,
      icon: options.icon ?? "info",
      showCloseButton: true,
      confirmButtonText: options.confirmButtonText ?? t("app.gotIt"),
    });
  },

  // can only be closed with its button: no X, Escape or click outside
  async blockingNotice(options: {
    title: string;
    text?: string;
    icon?: DialogIcon;
    confirmButtonText: string;
  }): Promise<void> {
    await Swal.fire({
      ...baseOptions(),
      title: options.title,
      text: options.text,
      icon: options.icon ?? "info",
      showCloseButton: false,
      allowOutsideClick: false,
      allowEscapeKey: false,
      confirmButtonText: options.confirmButtonText,
    });
  },

  async error(title: string, text?: string): Promise<void> {
    await this.alert({
      title,
      text: text ? translateErrorMessage(text) : undefined,
      icon: "error",
    });
  },

  async confirm(options: {
    title: string;
    text?: string;
    confirmButtonText?: string;
    cancelButtonText?: string;
    icon?: DialogIcon;
    danger?: boolean;
  }): Promise<boolean> {
    const result = await Swal.fire({
      ...baseOptions(),
      title: options.title,
      text: options.text,
      icon: options.icon ?? "warning",
      showCloseButton: true,
      showCancelButton: true,
      confirmButtonText: options.confirmButtonText ?? t("app.confirm"),
      cancelButtonText: options.cancelButtonText ?? t("app.cancel"),
      customClass: {
        ...baseOptions().customClass,
        confirmButton: `app-swal__button ${
          options.danger
            ? "app-swal__button--danger"
            : "app-swal__button--primary"
        }`,
      },
    });

    return result.isConfirmed;
  },

  async choose(options: {
    title: string;
    text?: string;
    confirmButtonText: string;
    denyButtonText: string;
    cancelButtonText?: string;
    icon?: DialogIcon;
    danger?: boolean;
    confirmButtonVariant?: "primary" | "danger";
    denyButtonVariant?: "default" | "primary" | "danger";
  }): Promise<"confirm" | "deny" | "cancel"> {
    const confirmButtonVariant =
      options.confirmButtonVariant ?? (options.danger ? "danger" : "primary");
    const denyButtonVariant = options.denyButtonVariant ?? "default";
    const result = await Swal.fire({
      ...baseOptions(),
      title: options.title,
      text: options.text,
      icon: options.icon ?? "question",
      showCloseButton: true,
      showDenyButton: true,
      showCancelButton: true,
      confirmButtonText: options.confirmButtonText,
      denyButtonText: options.denyButtonText,
      cancelButtonText: options.cancelButtonText ?? t("app.cancel"),
      customClass: {
        ...baseOptions().customClass,
        // three labels don't fit side by side at an even width, so stack them
        actions: "app-swal__actions app-swal__actions--stacked",
        confirmButton: `app-swal__button ${
          confirmButtonVariant === "danger"
            ? "app-swal__button--danger"
            : "app-swal__button--primary"
        }`,
        denyButton: `app-swal__button ${
          denyButtonVariant === "danger"
            ? "app-swal__button--danger"
            : denyButtonVariant === "primary"
            ? "app-swal__button--primary"
            : ""
        }`.trim(),
      },
    });

    if (result.isConfirmed) {
      return "confirm";
    }
    if (result.isDenied) {
      return "deny";
    }
    return "cancel";
  },
  async promptText(options: {
    title: string;
    label?: string;
    placeholder?: string;
    initialValue?: string;
    confirmButtonText?: string;
    cancelButtonText?: string;
    requiredMessage?: string;
    maxLength?: number;
  }): Promise<string | null> {
    const maxLength = options.maxLength ?? MAX_FIELD_LENGTH;
    const result = await Swal.fire({
      ...baseOptions(),
      title: options.title,
      input: "text",
      inputLabel: options.label,
      inputPlaceholder: options.placeholder,
      inputValue: options.initialValue ?? "",
      showCloseButton: true,
      showCancelButton: true,
      confirmButtonText: options.confirmButtonText ?? t("app.save"),
      cancelButtonText: options.cancelButtonText ?? t("app.cancel"),
      inputAttributes: {
        maxlength: String(maxLength),
        autocapitalize: "sentences",
      },
      inputValidator: (value) => {
        if (!value.trim()) {
          return options.requiredMessage ?? t("app.fieldRequired");
        }
        if (Array.from(value.trim()).length > maxLength) {
          return t("app.fieldTooLong", { max: maxLength });
        }
        return undefined;
      },
    });

    return result.isConfirmed && typeof result.value === "string"
      ? result.value.trim()
      : null;
  },
};
