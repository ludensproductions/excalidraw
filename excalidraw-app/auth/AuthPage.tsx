import { useCallback, useEffect, useState } from "react";
import { THEME } from "@excalidraw/excalidraw";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faEye, faEyeSlash } from "@fortawesome/free-solid-svg-icons";
import { findTranslation, t } from "@excalidraw/excalidraw/i18n";

import { appJotaiStore, useAtomValue } from "../app-jotai";
import { PageLanguageSelect } from "../app-language/LanguageList";
import { appLangCodeAtom } from "../app-language/language-state";
import { useHandleAppTheme } from "../useHandleAppTheme";
import { getErrorMessage } from "../errorMessages";

import {
  beginAuthEmailFlowFromUrl,
  getEmailVerificationResendWaitSeconds,
  getPasswordResetResendWaitSeconds,
  hasAuthFlowInUrl,
  loginUser,
  registerUser,
  requestPasswordReset,
  resendEmailVerification,
  signInWithProvider,
  updatePassword,
} from "./authStore";
import {
  AUTH_FIELD_LIMITS,
  USERNAME_ALLOWED_CHARS_PATTERN,
  normalizeEmail,
  normalizeUsername,
  sanitizeEmailInput,
  sanitizePasswordInput,
  sanitizeUsernameInput,
  validatePassword,
  validateRegistrationFields,
} from "./authValidation";
import "./AuthPage.scss";

import type { AuthUser, OAuthProvider } from "./authStore";
import type { ReactNode } from "react";

const discordIcon = (
  <svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">
    <path d="M20.3 4.4A19.6 19.6 0 0 0 15.4 3l-.6 1.3a18.2 18.2 0 0 0-5.5 0L8.6 3a19.5 19.5 0 0 0-4.9 1.5C.6 9.1-.3 13.6.1 18.1a19.8 19.8 0 0 0 6 3l1.3-2.1a12.8 12.8 0 0 1-2-1l.5-.4a14.1 14.1 0 0 0 12.2 0l.5.4a12.8 12.8 0 0 1-2 1l1.3 2.1a19.7 19.7 0 0 0 6-3c.5-5.2-.9-9.7-3.6-13.7ZM8.3 15.4c-1.2 0-2.2-1.1-2.2-2.4s1-2.4 2.2-2.4 2.2 1.1 2.2 2.4-1 2.4-2.2 2.4Zm7.4 0c-1.2 0-2.2-1.1-2.2-2.4s1-2.4 2.2-2.4 2.2 1.1 2.2 2.4-1 2.4-2.2 2.4Z" />
  </svg>
);

const microsoftIcon = (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path fill="#F25022" d="M1 1h10.5v10.5H1z" />
    <path fill="#7FBA00" d="M12.5 1H23v10.5H12.5z" />
    <path fill="#00A4EF" d="M1 12.5h10.5V23H1z" />
    <path fill="#FFB900" d="M12.5 12.5H23V23H12.5z" />
  </svg>
);

const OAUTH_BUTTONS: Record<
  OAuthProvider,
  { icon: ReactNode; name: string; labelKey: Parameters<typeof t>[0] }
> = {
  discord: {
    icon: discordIcon,
    name: "Discord",
    labelKey: "auth.actions.continueWithDiscord",
  },
  azure: {
    icon: microsoftIcon,
    name: "Microsoft",
    labelKey: "auth.actions.continueWithMicrosoft",
  },
};
interface Props {
  onAuthenticated: (user: AuthUser) => void;
}
type Mode = "login" | "register" | "forgot" | "reset" | "verify";

type InputSanitizer = (value: string) => string;
type InputValueSetter = (value: string) => void;

const getValueWithInsertedText = (input: HTMLInputElement, text: string) => {
  const start = input.selectionStart ?? input.value.length;
  const end = input.selectionEnd ?? start;

  return `${input.value.slice(0, start)}${text}${input.value.slice(end)}`;
};

const preventUnsanitizedInput =
  (sanitize: InputSanitizer) => (event: React.FormEvent<HTMLInputElement>) => {
    const nativeEvent = event.nativeEvent as InputEvent;

    if (nativeEvent.isComposing || !nativeEvent.data) {
      return;
    }

    const nextValue = getValueWithInsertedText(
      event.currentTarget,
      nativeEvent.data,
    );

    if (sanitize(nextValue) !== nextValue) {
      event.preventDefault();
    }
  };

const pasteSanitizedInput =
  (setValue: InputValueSetter, sanitize: InputSanitizer) =>
  (event: React.ClipboardEvent<HTMLInputElement>) => {
    const pastedText = event.clipboardData.getData("text");

    if (!pastedText) {
      return;
    }

    event.preventDefault();

    const input = event.currentTarget;
    const selectionStart = input.selectionStart ?? input.value.length;
    const nextValue = getValueWithInsertedText(input, pastedText);
    const cursorPosition = sanitize(
      `${input.value.slice(0, selectionStart)}${pastedText}`,
    ).length;

    setValue(sanitize(nextValue));

    window.requestAnimationFrame(() => {
      input.setSelectionRange(cursorPosition, cursorPosition);
    });
  };

type LocalizedText = ReturnType<typeof findTranslation> | string | null;

const showLocalizedText = (value: LocalizedText) =>
  value === null || typeof value === "string"
    ? value
    : t(value.key, value.replacement);

/**
 * A message kept in state as the key it was translated from, so switching
 * the language translates it again instead of leaving it in the old one
 * (RD-569). Text that isn't one of the app's translations stays as it is.
 */
const useLocalizedTextState = () => {
  const [value, setValue] = useState<LocalizedText>(null);
  const set = useCallback((text: string | null) => {
    setValue(text === null ? null : findTranslation(text) ?? text);
  }, []);
  return [showLocalizedText(value), set] as const;
};

export const AuthPage: React.FC<Props> = ({ onAuthenticated }) => {
  // re-render on language change so the messages below follow it (RD-569)
  useAtomValue(appLangCodeAtom, { store: appJotaiStore });
  const { editorTheme, setAppTheme } = useHandleAppTheme();
  const isDark = editorTheme === THEME.DARK;
  const [mode, setMode] = useState<Mode>("login");
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  // id of the password field shown as text (reset screen only)
  const [visiblePassword, setVisiblePassword] = useState<string | null>(null);
  const [error, setError] = useLocalizedTextState();
  const [message, setMessage] = useLocalizedTextState();
  // login only: shown under each empty field instead of submitting (RD-592);
  // kept as keys so they follow the language (RD-569)
  const [fieldErrorKeys, setFieldErrors] = useState<{
    email?: "auth.errors.emailRequired";
    password?: "auth.errors.passwordRequired";
  }>({});
  const fieldErrors = {
    email: fieldErrorKeys.email && t(fieldErrorKeys.email),
    password: fieldErrorKeys.password && t(fieldErrorKeys.password),
  };
  const [loading, setLoading] = useState(false);
  // no form while the session in the URL is validated; once signed in it stays
  // hidden until the app replaces this page
  const [isResolvingUrl, setIsResolvingUrl] = useState(hasAuthFlowInUrl);
  // cooldown of the "resend" button on the forgot/verify screens
  const [resendWaitSeconds, setResendWaitSeconds] = useState(0);
  // RD-569: the email typed at sign-up/login is shown read-only on "verify";
  // stays editable when "verify" comes from a link (email unknown)
  const [isVerifyEmailLocked, setIsVerifyEmailLocked] = useState(false);
  useEffect(() => {
    // pressing Back at the provider restores this page as it was: loading
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        setLoading(false);
      }
    };
    window.addEventListener("pageshow", onPageShow);
    return () => window.removeEventListener("pageshow", onPageShow);
  }, []);
  const continueWithProvider = async (provider: OAuthProvider) => {
    resetFeedback();
    setLoading(true);
    try {
      await signInWithProvider(provider);
    } catch (err: unknown) {
      setError(getErrorMessage(err, t("auth.errors.loginFailed")));
      setLoading(false);
    }
  };
  useEffect(() => {
    let cancelled = false;
    beginAuthEmailFlowFromUrl()
      .then((result) => {
        if (cancelled) {
          return;
        }

        if (result.type === "emailVerified") {
          setMessage(t("auth.messages.emailVerified"));
          onAuthenticated(result.user);
          return;
        }

        if (result.type === "oauthSignedIn") {
          onAuthenticated(result.user);
          return;
        }

        setIsResolvingUrl(false);

        if (result.type === "passwordRecovery") {
          setMode("reset");
          setMessage(t("auth.messages.enterNewPassword"));
          return;
        }

        if (result.type === "oauthFailed") {
          setError(result.message);
          return;
        }

        if (result.type === "verificationExpired") {
          setMode("verify");
          setError(t("auth.errors.verificationLinkExpired"));
          return;
        }

        if (result.type === "verificationInvalid") {
          setMode("verify");
          setError(t("auth.errors.verificationLinkInvalid"));
          return;
        }

        if (result.type === "emailAlreadyVerified") {
          setMode("login");
          setMessage(t("auth.messages.emailAlreadyVerified"));
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setIsResolvingUrl(false);
          setMode("forgot");
          setError(
            getErrorMessage(err, t("auth.errors.openRecoveryLinkFailed")),
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [onAuthenticated, setError, setMessage]);
  // RD-568: live countdown on both resend screens (it used to only refresh
  // on the verify screen when pressing the button)
  useEffect(() => {
    if ((mode !== "forgot" && mode !== "verify") || !email) {
      setResendWaitSeconds(0);
      return;
    }

    const getWaitSeconds =
      mode === "forgot"
        ? getPasswordResetResendWaitSeconds
        : getEmailVerificationResendWaitSeconds;
    const updateWaitSeconds = () => {
      setResendWaitSeconds(getWaitSeconds(email));
    };

    updateWaitSeconds();
    const intervalId = window.setInterval(updateWaitSeconds, 1000);

    return () => {
      window.clearInterval(intervalId);
    };
  }, [email, mode]);
  const resetFeedback = () => {
    setError(null);
    setMessage(null);
    setFieldErrors({});
  };
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    resetFeedback();
    setLoading(true);
    try {
      if (mode === "register") {
        const validationError = validateRegistrationFields({
          username,
          email,
          password,
        });
        if (validationError) {
          throw new Error(t(validationError));
        }
        if (password !== confirmPassword) {
          throw new Error(t("auth.errors.passwordsDoNotMatch"));
        }
        const result = await registerUser(
          normalizeUsername(username),
          normalizeEmail(email),
          password,
        );
        if (result.status === "pendingVerification") {
          setEmail(result.email);
          setPassword("");
          setConfirmPassword("");
          setIsVerifyEmailLocked(true);
          setMode("verify");
          setMessage(t("auth.messages.verificationEmailSent"));
          return;
        }

        onAuthenticated(result.user);
        return;
      }
      if (mode === "verify") {
        await resendEmailVerification(email);
        setResendWaitSeconds(getEmailVerificationResendWaitSeconds(email));
        setMessage(t("auth.messages.verificationEmailResent"));
        return;
      }
      if (mode === "forgot") {
        await requestPasswordReset(email);
        setResendWaitSeconds(getPasswordResetResendWaitSeconds(email));
        setMessage(t("auth.messages.resetEmailSent"));
        return;
      }
      if (mode === "reset") {
        if (password !== confirmPassword) {
          throw new Error(t("auth.errors.passwordsDoNotMatch"));
        }
        const validationError = validatePassword(password);
        if (validationError) {
          throw new Error(t(validationError));
        }
        const user = await updatePassword(password);
        onAuthenticated(user);
        return;
      }
      const emptyFields = {
        email: normalizeEmail(email)
          ? undefined
          : ("auth.errors.emailRequired" as const),
        password: password
          ? undefined
          : ("auth.errors.passwordRequired" as const),
      };
      if (emptyFields.email || emptyFields.password) {
        setFieldErrors(emptyFields);
        return;
      }
      const user = await loginUser(normalizeEmail(email), password);
      onAuthenticated(user);
    } catch (err: unknown) {
      const nextError = getErrorMessage(err, t("auth.errors.unexpected"));
      setError(nextError);

      if (nextError === t("auth.errors.emailNotVerified")) {
        setPassword("");
        setIsVerifyEmailLocked(true);
        setMode("verify");
      }
    } finally {
      setLoading(false);
    }
  };
  const clearInputs = () => {
    setUsername("");
    setEmail("");
    setPassword("");
    setConfirmPassword("");
  };
  const switchMode = () => {
    setMode((m) => (m === "login" ? "register" : "login"));
    resetFeedback();
    clearInputs();
  };
  const goToForgotPassword = () => {
    setMode("forgot");
    resetFeedback();
    setPassword("");
    setConfirmPassword("");
  };
  const goToLogin = () => {
    setMode("login");
    resetFeedback();
    setPassword("");
    setConfirmPassword("");
  };
  const title =
    mode === "login"
      ? t("auth.title.login")
      : mode === "register"
      ? t("auth.title.register")
      : mode === "forgot"
      ? t("auth.title.forgot")
      : mode === "verify"
      ? t("auth.title.verify")
      : t("auth.title.reset");
  const subtitle =
    mode === "login"
      ? t("auth.subtitle.login")
      : mode === "register"
      ? t("auth.subtitle.register")
      : mode === "forgot"
      ? t("auth.subtitle.forgot")
      : mode === "verify"
      ? t("auth.subtitle.verify")
      : t("auth.subtitle.reset");
  const submitLabel = loading
    ? t("auth.actions.loading")
    : mode === "login"
    ? t("auth.actions.login")
    : mode === "register"
    ? t("auth.actions.register")
    : (mode === "forgot" || mode === "verify") && resendWaitSeconds > 0
    ? t("auth.actions.resendRecoveryIn", { seconds: resendWaitSeconds })
    : mode === "forgot"
    ? t("auth.actions.sendEmail")
    : mode === "verify"
    ? t("auth.actions.resendVerification")
    : t("auth.actions.savePassword");
  const shouldConstrainPassword = mode !== "login";
  const isSubmitDisabled =
    loading ||
    ((mode === "forgot" || mode === "verify") && resendWaitSeconds > 0);
  const isEmailReadOnly = mode === "verify" && isVerifyEmailLocked;
  const passwordType = (id: string) =>
    mode === "reset" && visiblePassword === id ? "text" : "password";
  // same eye toggle as the profile dialog's password fields
  const withPasswordToggle = (id: string, label: string, input: ReactNode) => {
    if (mode !== "reset") {
      return input;
    }
    const isVisible = visiblePassword === id;
    const toggleLabel = isVisible
      ? t("profile.hidePassword")
      : t("profile.showPassword");
    return (
      <div className="auth-page__password">
        {input}
        <button
          type="button"
          className="auth-page__password-toggle"
          onClick={() => setVisiblePassword(isVisible ? null : id)}
          aria-label={`${toggleLabel}: ${label}`}
          aria-controls={id}
          title={toggleLabel}
          disabled={loading}
        >
          <FontAwesomeIcon icon={isVisible ? faEyeSlash : faEye} />
        </button>
      </div>
    );
  };
  if (isResolvingUrl) {
    return (
      <div
        className={`auth-page${isDark ? " auth-page--dark" : ""}`}
        role="status"
        aria-label={t("auth.actions.loading")}
      >
        <div className="auth-page__loader" />
      </div>
    );
  }
  return (
    <div className={`auth-page${isDark ? " auth-page--dark" : ""}`}>
      <div className="auth-page__card">
        <div className="auth-page__logo">
          <svg
            viewBox="0 0 100 100"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
          >
            <rect width="100" height="100" rx="20" fill="#6965db" />
            <path
              d="M20 75 L50 25 L80 75"
              stroke="white"
              strokeWidth="8"
              strokeLinecap="round"
              strokeLinejoin="round"
              fill="none"
            />
            <line
              x1="32"
              y1="58"
              x2="68"
              y2="58"
              stroke="white"
              strokeWidth="8"
              strokeLinecap="round"
            />
          </svg>
          <span>Excalidraw</span>
        </div>
        <button
          className="auth-page__theme-toggle"
          onClick={() => setAppTheme(isDark ? THEME.LIGHT : THEME.DARK)}
          title={isDark ? t("app.switchToLight") : t("app.switchToDark")}
        >
          {isDark ? (
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <circle cx="12" cy="12" r="5" />
              <line x1="12" y1="1" x2="12" y2="3" />
              <line x1="12" y1="21" x2="12" y2="23" />
              <line x1="4.22" y1="4.22" x2="5.64" y2="5.64" />
              <line x1="18.36" y1="18.36" x2="19.78" y2="19.78" />
              <line x1="1" y1="12" x2="3" y2="12" />
              <line x1="21" y1="12" x2="23" y2="12" />
              <line x1="4.22" y1="19.78" x2="5.64" y2="18.36" />
              <line x1="18.36" y1="5.64" x2="19.78" y2="4.22" />
            </svg>
          ) : (
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
            </svg>
          )}
        </button>
        {/* login, sign-up and password screens (RD-595) */}
        <PageLanguageSelect className="auth-page__language" />
        <h1 className="auth-page__title">{title}</h1>
        <p className="auth-page__subtitle">{subtitle}</p>
        <form className="auth-page__form" onSubmit={handleSubmit} noValidate>
          {mode === "register" && (
            <div className="auth-page__field">
              <label htmlFor="auth-username">{t("auth.fields.username")}</label>
              <input
                id="auth-username"
                type="text"
                placeholder={t("auth.placeholders.username")}
                aria-describedby="auth-username-hint"
                value={username}
                onChange={(e) =>
                  setUsername(sanitizeUsernameInput(e.target.value))
                }
                onBeforeInput={preventUnsanitizedInput(sanitizeUsernameInput)}
                onPaste={pasteSanitizedInput(
                  setUsername,
                  sanitizeUsernameInput,
                )}
                required
                minLength={AUTH_FIELD_LIMITS.username.min}
                maxLength={AUTH_FIELD_LIMITS.username.max}
                pattern={USERNAME_ALLOWED_CHARS_PATTERN}
                autoComplete="username"
                autoCapitalize="none"
                autoFocus
              />
              <p
                id="auth-username-hint"
                className="auth-page__hint auth-page__hint--visible"
              >
                {t("auth.placeholders.usernameHint")}
              </p>
            </div>
          )}
          {mode !== "reset" && (
            <div className="auth-page__field">
              <label htmlFor="auth-email">{t("auth.fields.email")}</label>
              <input
                id="auth-email"
                type="email"
                placeholder={t("auth.placeholders.email")}
                value={email}
                readOnly={isEmailReadOnly}
                aria-readonly={isEmailReadOnly || undefined}
                onChange={(e) => {
                  setEmail(sanitizeEmailInput(e.target.value));
                  setFieldErrors(({ email, ...rest }) => rest);
                }}
                onBeforeInput={preventUnsanitizedInput(sanitizeEmailInput)}
                onPaste={pasteSanitizedInput(setEmail, sanitizeEmailInput)}
                required
                minLength={AUTH_FIELD_LIMITS.email.min}
                maxLength={AUTH_FIELD_LIMITS.email.max}
                autoComplete="email"
                autoCapitalize="none"
                inputMode="email"
                autoFocus={
                  mode === "login" ||
                  mode === "forgot" ||
                  (mode === "verify" && !isEmailReadOnly)
                }
                aria-invalid={!!fieldErrors.email}
                aria-describedby={
                  fieldErrors.email ? "auth-email-error" : undefined
                }
              />
              {fieldErrors.email && (
                <p id="auth-email-error" className="auth-page__field-error">
                  {fieldErrors.email}
                </p>
              )}
            </div>
          )}
          {mode !== "forgot" && mode !== "verify" && (
            <div className="auth-page__field">
              <label htmlFor="auth-password">
                {mode === "reset"
                  ? t("auth.fields.newPassword")
                  : t("auth.fields.password")}
              </label>
              {withPasswordToggle(
                "auth-password",
                t("auth.fields.newPassword"),
                <input
                  id="auth-password"
                  type={passwordType("auth-password")}
                  autoCapitalize="none"
                  spellCheck={false}
                  placeholder={
                    mode === "login"
                      ? t("auth.placeholders.password")
                      : t("auth.placeholders.newPassword")
                  }
                  value={password}
                  onChange={(e) => {
                    setPassword(
                      shouldConstrainPassword
                        ? sanitizePasswordInput(e.target.value)
                        : Array.from(e.target.value)
                            .slice(0, AUTH_FIELD_LIMITS.password.max)
                            .join(""),
                    );
                    setFieldErrors(({ password, ...rest }) => rest);
                  }}
                  onBeforeInput={
                    shouldConstrainPassword
                      ? preventUnsanitizedInput(sanitizePasswordInput)
                      : undefined
                  }
                  onPaste={
                    shouldConstrainPassword
                      ? pasteSanitizedInput(setPassword, sanitizePasswordInput)
                      : undefined
                  }
                  required
                  minLength={
                    shouldConstrainPassword
                      ? AUTH_FIELD_LIMITS.password.min
                      : undefined
                  }
                  maxLength={AUTH_FIELD_LIMITS.password.max}
                  autoComplete={
                    mode === "login" ? "current-password" : "new-password"
                  }
                  autoFocus={mode === "reset"}
                  aria-invalid={!!fieldErrors.password}
                  aria-describedby={
                    shouldConstrainPassword
                      ? "auth-password-hint"
                      : fieldErrors.password
                      ? "auth-password-error"
                      : undefined
                  }
                />,
              )}
              {fieldErrors.password && (
                <p id="auth-password-error" className="auth-page__field-error">
                  {fieldErrors.password}
                </p>
              )}
              {shouldConstrainPassword && (
                <p id="auth-password-hint" className="auth-page__hint">
                  {t("auth.placeholders.newPassword")}
                </p>
              )}
            </div>
          )}
          {(mode === "reset" || mode === "register") && (
            <div className="auth-page__field">
              <label htmlFor="auth-confirm-password">
                {t("auth.fields.confirmPassword")}
              </label>
              {withPasswordToggle(
                "auth-confirm-password",
                t("auth.fields.confirmPassword"),
                <input
                  id="auth-confirm-password"
                  type={passwordType("auth-confirm-password")}
                  autoCapitalize="none"
                  spellCheck={false}
                  placeholder={t("auth.placeholders.confirmPassword")}
                  value={confirmPassword}
                  onChange={(e) =>
                    setConfirmPassword(sanitizePasswordInput(e.target.value))
                  }
                  onBeforeInput={preventUnsanitizedInput(sanitizePasswordInput)}
                  onPaste={pasteSanitizedInput(
                    setConfirmPassword,
                    sanitizePasswordInput,
                  )}
                  required
                  minLength={AUTH_FIELD_LIMITS.password.min}
                  maxLength={AUTH_FIELD_LIMITS.password.max}
                  autoComplete="new-password"
                />,
              )}
            </div>
          )}
          {error && (
            <div className="auth-page__error" role="alert">
              {error}
            </div>
          )}
          {message && <div className="auth-page__message">{message}</div>}
          <button
            type="submit"
            className="auth-page__submit"
            disabled={isSubmitDisabled}
          >
            {submitLabel}
          </button>
        </form>
        {(mode === "login" || mode === "register") && (
          <div className="auth-page__oauth">
            <div className="auth-page__oauth-separator">
              <span>{t("auth.actions.orContinueWith")}</span>
            </div>
            {(Object.keys(OAUTH_BUTTONS) as OAuthProvider[]).map((provider) => (
              <button
                key={provider}
                type="button"
                className={`auth-page__oauth-button auth-page__oauth-button--${provider}`}
                aria-label={t(OAUTH_BUTTONS[provider].labelKey)}
                disabled={loading}
                onClick={() => void continueWithProvider(provider)}
              >
                {OAUTH_BUTTONS[provider].icon}
                <span>{OAUTH_BUTTONS[provider].name}</span>
              </button>
            ))}
          </div>
        )}
        <div className="auth-page__toggle">
          {mode === "login" ? (
            <>
              <button type="button" onClick={goToForgotPassword}>
                {t("auth.actions.forgotPassword")}
              </button>
              <span className="auth-page__toggle-separator">|</span>
              {t("auth.actions.noAccount")}{" "}
              <button type="button" onClick={switchMode}>
                {t("auth.actions.registerLink")}
              </button>
            </>
          ) : mode === "register" ? (
            <>
              {t("auth.actions.hasAccount")}{" "}
              <button type="button" onClick={switchMode}>
                {t("auth.actions.loginLink")}
              </button>
            </>
          ) : (
            <button type="button" onClick={goToLogin}>
              {t("auth.actions.backToLogin")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
