import { t } from "@excalidraw/excalidraw/i18n";

import { anonKey, supabase, supabaseUrl } from "../data/supabase";
import { getErrorMessage, translateErrorMessage } from "../errorMessages";

import { discordPhotoToAvatar } from "./avatar";
import {
  normalizeEmail,
  normalizeUsername,
  validateEmail,
  validatePassword,
  validateUsername,
  validateRegistrationFields,
} from "./authValidation";
import {
  getPasswordResetRequestStartedAt,
  waitForPasswordResetResponseFloor,
} from "./passwordResetTiming";

import type { UserRole, UserStatus } from "../data/UserManagementStore";
import type { Session } from "@supabase/supabase-js";

export interface AuthUser {
  id: string;
  username: string;
  email: string;
  createdAt: number;
  updatedAt: number;
  role: UserRole;
  status: UserStatus;
  avatar: string | null;
  // false for accounts that only sign in with Discord / Microsoft
  hasPassword: boolean;
}

export type RegisterUserResult =
  | { status: "authenticated"; user: AuthUser }
  | { status: "pendingVerification"; email: string };

export type AuthEmailFlowResult =
  | { type: "none" }
  | { type: "passwordRecovery" }
  | { type: "emailVerified"; user: AuthUser }
  | { type: "oauthSignedIn"; user: AuthUser }
  | { type: "oauthFailed"; message: string }
  | { type: "verificationExpired" }
  | { type: "verificationInvalid" }
  | { type: "emailAlreadyVerified" };

type Listener = (user: AuthUser | null) => void;

let currentUser: AuthUser | null = null;
let hydrated = false;
let hydrationPromise: Promise<void> | null = null;
const listeners = new Set<Listener>();
const EMAIL_VERIFICATION_RESEND_COOLDOWN_MS = 60_000;
const EMAIL_VERIFICATION_RESEND_STORAGE_KEY =
  "excalidraw-email-verification-resend";
const PASSWORD_RESET_RESEND_COOLDOWN_MS = 120_000;
const PASSWORD_RESET_RESEND_STORAGE_KEY = "excalidraw-password-reset-resend";
// A recovery link signs the user in only so they can set a new password.
// While this flag is set that session must not be reused to enter the app.
const PASSWORD_RECOVERY_PENDING_KEY = "excalidraw-password-recovery-pending";

const setPasswordRecoveryPending = (pending: boolean) => {
  try {
    if (pending) {
      localStorage.setItem(PASSWORD_RECOVERY_PENDING_KEY, "1");
    } else {
      localStorage.removeItem(PASSWORD_RECOVERY_PENDING_KEY);
    }
  } catch {
    // storage unavailable: nothing to remember
  }
};

const isPasswordRecoveryPending = () => {
  try {
    return localStorage.getItem(PASSWORD_RECOVERY_PENDING_KEY) === "1";
  } catch {
    return false;
  }
};

const hasRecoveryLinkInUrl = () =>
  new URLSearchParams(window.location.hash.replace(/^#/, "")).get("type") ===
    "recovery" ||
  new URLSearchParams(window.location.search).get("type") === "recovery";

function emit() {
  for (const l of listeners) {
    l(currentUser);
  }
}

function getBlockedAccountMessage(status: UserStatus): string {
  return status === "banned"
    ? t("auth.errors.accountBanned")
    : t("auth.errors.accountDisabled");
}

function getRegistrationErrorMessage(message: string): string {
  if (/registered|exists|duplicate/i.test(message)) {
    return t("auth.errors.emailAlreadyRegistered");
  }
  if (/database error saving new user/i.test(message)) {
    return t("auth.errors.createAccountProfileFailed");
  }
  return translateErrorMessage(message);
}

function getAuthRedirectTo(): string {
  return `${window.location.origin}${window.location.pathname}`;
}

function getEmailVerificationResendState(): Record<string, number> {
  try {
    return JSON.parse(
      localStorage.getItem(EMAIL_VERIFICATION_RESEND_STORAGE_KEY) ?? "{}",
    ) as Record<string, number>;
  } catch {
    return {};
  }
}

function setEmailVerificationResendTimestamp(email: string): void {
  const state = getEmailVerificationResendState();
  state[normalizeEmail(email).toLowerCase()] = Date.now();
  localStorage.setItem(
    EMAIL_VERIFICATION_RESEND_STORAGE_KEY,
    JSON.stringify(state),
  );
}

export function getEmailVerificationResendWaitSeconds(email: string): number {
  const normalizedEmail = normalizeEmail(email).toLowerCase();
  const lastSentAt = getEmailVerificationResendState()[normalizedEmail] ?? 0;
  const remainingMs =
    EMAIL_VERIFICATION_RESEND_COOLDOWN_MS - (Date.now() - lastSentAt);

  return remainingMs > 0 ? Math.ceil(remainingMs / 1000) : 0;
}

function getPasswordResetResendState(): Record<string, number> {
  try {
    return JSON.parse(
      localStorage.getItem(PASSWORD_RESET_RESEND_STORAGE_KEY) ?? "{}",
    ) as Record<string, number>;
  } catch {
    return {};
  }
}

function setPasswordResetResendTimestamp(email: string): void {
  const state = getPasswordResetResendState();
  state[normalizeEmail(email).toLowerCase()] = Date.now();
  localStorage.setItem(
    PASSWORD_RESET_RESEND_STORAGE_KEY,
    JSON.stringify(state),
  );
}

export function getPasswordResetResendWaitSeconds(email: string): number {
  const normalizedEmail = normalizeEmail(email).toLowerCase();
  const lastSentAt = getPasswordResetResendState()[normalizedEmail] ?? 0;
  const remainingMs =
    PASSWORD_RESET_RESEND_COOLDOWN_MS - (Date.now() - lastSentAt);

  return remainingMs > 0 ? Math.ceil(remainingMs / 1000) : 0;
}

async function isRegistered(
  fn: "is_email_registered" | "is_username_registered" | "is_email_banned",
  args: Record<string, string>,
): Promise<boolean> {
  const { data, error } = await supabase.rpc(fn, args);

  if (error) {
    console.warn(`Failed to run ${fn}:`, error.message);
    return false;
  }

  return data === true;
}

async function loadProfile(
  userId: string,
  fallbackEmail: string | null,
  fallbackUsername: string | null,
  createdAtIso: string | null,
  hasPassword: boolean,
): Promise<AuthUser> {
  const { data, error } = await supabase
    .from("profiles")
    // not a column list: naming one the database doesn't have yet (avatar,
    // before its migration runs) would fail and lose role and status
    .select("*")
    .eq("id", userId)
    .maybeSingle();

  if (error) {
    console.warn("Failed to load profile:", error.message);
  }

  const created = data?.created_at ?? createdAtIso ?? new Date().toISOString();
  const updated = data?.updated_at ?? created;

  return {
    id: userId,
    username: data?.username ?? fallbackUsername ?? fallbackEmail ?? "user",
    email: data?.email ?? fallbackEmail ?? "",
    createdAt: new Date(created).getTime(),
    updatedAt: new Date(updated).getTime(),
    role: data?.role ?? "user",
    status: data?.status ?? "active",
    avatar: data?.avatar ?? null,
    hasPassword,
  };
}

async function applySession(session: Session | null): Promise<void> {
  if (!session?.user) {
    currentUser = null;
    emit();
    return;
  }

  const u = session.user;
  const providers = u.app_metadata?.providers as string[] | undefined;
  const profile = await loadProfile(
    u.id,
    u.email ?? null,
    (u.user_metadata?.username as string | undefined) ?? null,
    u.created_at ?? null,
    // Discord / Microsoft accounts never use a password, even one set with
    // "Forgot my password": the profile doesn't offer to change it (RD-661)
    providers?.includes("email") ?? true,
  );

  if (profile.status !== "active") {
    currentUser = null;
    emit();
    await supabase.auth.signOut();
    throw new Error(getBlockedAccountMessage(profile.status));
  }

  currentUser = profile;
  emit();
}

/** A session whose account was deleted meanwhile still has a valid JWT, but
 *  GoTrue answers `user_not_found` and supabase-js keeps it (it only drops
 *  `session_not_found`), so every write fails. Drop it so the auth page shows.
 *  Network errors keep the session. */
async function dropSessionIfUserDeleted(): Promise<boolean> {
  let errorCode: string | undefined;
  try {
    errorCode = (await supabase.auth.getUser()).error?.code;
  } catch {
    return false;
  }
  if (errorCode !== "user_not_found") {
    return false;
  }
  await supabase.auth.signOut({ scope: "local" });
  return true;
}

function ensureHydrated(): Promise<void> {
  if (hydrated) {
    return Promise.resolve();
  }

  if (!hydrationPromise) {
    hydrationPromise = (async () => {
      try {
        const { data } = await supabase.auth.getSession();
        if (data.session && hasRecoveryLinkInUrl()) {
          // a recovery link wins over whoever is signed in on this browser:
          // drop that session (only here, other devices keep theirs) so the
          // auth page runs the link for the account it was sent to
          setPasswordRecoveryPending(false);
          await supabase.auth.signOut({ scope: "local" });
          await applySession(null);
        } else if (data.session && isPasswordRecoveryPending()) {
          // the user left the new-password screen (back, reload, reopened the
          // link): drop that session instead of letting it into the app
          setPasswordRecoveryPending(false);
          await supabase.auth.signOut();
          await applySession(null);
        } else if (data.session && (await dropSessionIfUserDeleted())) {
          await applySession(null);
        } else {
          await applySession(data.session);
        }
        supabase.auth.onAuthStateChange((_event, session) => {
          void applySession(session).catch((error) => {
            console.error("Auth session update failed:", error);
          });
        });
      } catch (error) {
        console.error("Auth hydration failed:", error);
        currentUser = null;
        emit();
      } finally {
        hydrated = true;
      }
    })();
  }

  return hydrationPromise;
}

void ensureHydrated();

// a session revoked elsewhere (password changed on another device) keeps a
// valid JWT until it expires; asking GoTrue for the user gets session_not_found
// and supabase-js signs this browser out (SIGNED_OUT -> auth page); a deleted
// account gets user_not_found, which we sign out ourselves
const SESSION_REVOKED_CHECK_MS = 60_000;
const checkSessionRevoked = () => {
  if (currentUser && document.visibilityState === "visible") {
    void dropSessionIfUserDeleted();
  }
};
window.addEventListener("focus", checkSessionRevoked);
window.setInterval(checkSessionRevoked, SESSION_REVOKED_CHECK_MS);

export function getCurrentUser(): AuthUser | null {
  return currentUser;
}

export function isAuthHydrated(): boolean {
  return hydrated;
}

export function waitForAuthHydration(): Promise<void> {
  return ensureHydrated();
}

export function subscribeToAuth(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export async function updateCurrentProfile({
  username,
  avatar,
}: Pick<AuthUser, "username" | "avatar">): Promise<AuthUser> {
  await ensureHydrated();

  if (!currentUser) {
    throw new Error(t("auth.errors.loginFailed"));
  }

  const changes: Partial<Pick<AuthUser, "username" | "avatar">> = {};

  const normalizedUsername = normalizeUsername(username);
  if (normalizedUsername !== currentUser.username) {
    const validationError = validateUsername(normalizedUsername);
    if (validationError) {
      throw new Error(t(validationError));
    }
    changes.username = normalizedUsername;
  }
  if (avatar !== currentUser.avatar) {
    changes.avatar = avatar;
  }
  if (Object.keys(changes).length === 0) {
    return currentUser;
  }

  const { data, error } = await supabase
    .from("profiles")
    .update(changes)
    .eq("id", currentUser.id)
    .select("*")
    .single();

  if (error) {
    throw new Error(
      /profiles_username/i.test(error.message)
        ? t("auth.errors.usernameAlreadyRegistered")
        : translateErrorMessage(error.message),
    );
  }

  currentUser = {
    ...currentUser,
    username: data.username,
    avatar: data.avatar ?? null,
    updatedAt: new Date(data.updated_at).getTime(),
  };
  emit();

  if (changes.username) {
    void supabase.auth
      .updateUser({ data: { username: changes.username } })
      .catch((error) => {
        console.warn("Failed to sync auth metadata username:", error.message);
      });
  }

  return currentUser;
}

// Only once and only when there is no photo: one the user uploaded, or removing
// the imported one, is respected on the next sign-ins.
async function importDiscordPhoto(user: Session["user"]): Promise<void> {
  // identity_data comes from Discord; the user can't edit it, unlike metadata
  const url = user.identities?.find(({ provider }) => provider === "discord")
    ?.identity_data?.avatar_url;

  if (!url || user.user_metadata?.avatar_imported || currentUser?.avatar) {
    return;
  }

  try {
    const avatar = await discordPhotoToAvatar(url);
    if (!avatar) {
      return;
    }
    const { data, error } = await supabase
      .from("profiles")
      .update({ avatar })
      .eq("id", user.id)
      // currentUser.avatar is also null when the profile failed to load
      .is("avatar", null)
      .select("id")
      .maybeSingle();
    if (error) {
      throw error;
    }
    if (!data || currentUser?.id !== user.id) {
      return;
    }
    currentUser = { ...currentUser, avatar };
    emit();
    const { error: metadataError } = await supabase.auth.updateUser({
      data: { avatar_imported: true },
    });
    if (metadataError) {
      throw metadataError;
    }
  } catch (error) {
    // a missing photo must not get in the way of signing in
    console.warn("Failed to import the Discord photo:", error);
  }
}

export async function registerUser(
  username: string,
  email: string,
  password: string,
): Promise<RegisterUserResult> {
  const validationError = validateRegistrationFields({
    username,
    email,
    password,
  });
  if (validationError) {
    throw new Error(t(validationError));
  }

  const trimmedUsername = normalizeUsername(username);
  const trimmedEmail = normalizeEmail(email);

  // banned emails can't register again (0029)
  if (await isRegistered("is_email_banned", { p_email: trimmedEmail })) {
    throw new Error(t("auth.errors.emailBanned"));
  }

  if (await isRegistered("is_email_registered", { p_email: trimmedEmail })) {
    throw new Error(t("auth.errors.emailAlreadyRegistered"));
  }

  if (
    await isRegistered("is_username_registered", {
      p_username: trimmedUsername,
    })
  ) {
    throw new Error(t("auth.errors.usernameAlreadyRegistered"));
  }

  const { data, error } = await supabase.auth.signUp({
    email: trimmedEmail,
    password,
    options: {
      data: { username: trimmedUsername },
      emailRedirectTo: getAuthRedirectTo(),
    },
  });

  if (error) {
    throw new Error(getRegistrationErrorMessage(error.message));
  }

  // auth-js >= 2.106 returns user: null when GoTrue answers a pending email
  // confirmation with the bare user object, so no session = pending verification.
  if (data.session) {
    await applySession(data.session);
    if (!currentUser) {
      throw new Error(t("auth.errors.createdButLoginFailed"));
    }
    return { status: "authenticated", user: currentUser };
  }
  currentUser = null;
  emit();
  setEmailVerificationResendTimestamp(trimmedEmail);
  return { status: "pendingVerification", email: trimmedEmail };
}

export async function resendEmailVerification(email: string): Promise<void> {
  const validationError = validateEmail(email);
  if (validationError) {
    throw new Error(t(validationError));
  }

  const trimmedEmail = normalizeEmail(email);
  const waitSeconds = getEmailVerificationResendWaitSeconds(trimmedEmail);
  if (waitSeconds > 0) {
    throw new Error(
      t("auth.errors.verificationResendTooSoon", {
        seconds: waitSeconds,
      }),
    );
  }

  const { error } = await supabase.auth.resend({
    type: "signup",
    email: trimmedEmail,
    options: {
      emailRedirectTo: getAuthRedirectTo(),
    },
  });

  if (error) {
    throw new Error(translateErrorMessage(error.message));
  }

  setEmailVerificationResendTimestamp(trimmedEmail);
}

export async function loginUser(
  email: string,
  password: string,
): Promise<AuthUser> {
  const { data, error } = await supabase.auth.signInWithPassword({
    email: email.trim(),
    password,
  });

  if (error) {
    if (/email not confirmed|not confirmed/i.test(error.message)) {
      throw new Error(t("auth.errors.emailNotVerified"));
    }
    if (/invalid login|invalid credentials/i.test(error.message)) {
      // a banned account's email no longer signs in (0029): say why
      if (
        await isRegistered("is_email_banned", {
          p_email: normalizeEmail(email),
        })
      ) {
        throw new Error(t("auth.errors.emailBanned"));
      }
      throw new Error(t("auth.errors.invalidCredentials"));
    }
    throw new Error(translateErrorMessage(error.message));
  }

  await applySession(data.session);
  if (!currentUser) {
    throw new Error(t("auth.errors.loginFailed"));
  }

  return currentUser;
}

export async function requestPasswordReset(email: string): Promise<void> {
  const validationError = validateEmail(email);
  if (validationError) {
    throw new Error(t(validationError));
  }

  const trimmedEmail = normalizeEmail(email);
  const waitSeconds = getPasswordResetResendWaitSeconds(trimmedEmail);
  if (waitSeconds > 0) {
    throw new Error(
      t("auth.errors.passwordResetResendTooSoon", {
        seconds: waitSeconds,
      }),
    );
  }

  // an account created with Discord / Microsoft has no password to recover
  // (RD-661, 0032); if the check fails, send the email as before
  const { data: usesOAuth } = await supabase
    .rpc("email_signs_in_with_oauth", { p_email: trimmedEmail })
    .then(
      (result) => result,
      () => ({ data: false }),
    );
  if (usesOAuth === true) {
    throw new Error(t("auth.errors.passwordResetUnavailableOAuth"));
  }

  const startedAt = getPasswordResetRequestStartedAt();
  try {
    const { error } = await supabase.auth.resetPasswordForEmail(trimmedEmail, {
      redirectTo: `${window.location.origin}${window.location.pathname}`,
    });

    if (error) {
      console.warn("Password reset request failed:", error.message);
    }
  } catch (error) {
    console.warn("Password reset request failed:", error);
  } finally {
    await waitForPasswordResetResponseFloor(startedAt);
  }

  setPasswordResetResendTimestamp(trimmedEmail);
}

// recovery links are single use: a reused or expired one gets its own message
// instead of the generic "verification link expired"
const otpErrorMessage = (type: string | null, message: string): string =>
  type === "recovery"
    ? t("auth.errors.invalidRecoveryLink")
    : translateErrorMessage(message);

// Set while the browser is at Discord / Microsoft. Holds where the user was: a
// shared board link is in the hash, which the trip back replaces.
const OAUTH_RETURN_KEY = "excalidraw-oauth-return";

const takeOAuthReturn = (): string | null => {
  try {
    const returnTo = sessionStorage.getItem(OAUTH_RETURN_KEY);
    sessionStorage.removeItem(OAUTH_RETURN_KEY);
    return returnTo;
  } catch {
    return null;
  }
};

const getOAuthErrorMessage = (
  authError: string,
  errorCode: string | null,
): string => {
  console.warn("OAuth sign-in failed:", authError);
  if (/provider_email_needs_verification|unverified email/i.test(authError)) {
    return t("auth.messages.verificationEmailSent");
  }
  if (/error getting user email/i.test(authError)) {
    return t("auth.errors.oauthEmailRequired");
  }
  if (/user_banned/i.test(authError)) {
    return t("auth.errors.accountBanned");
  }
  // pressing Cancel at the provider; GoTrue's own rejections carry a code
  if (/^access_denied/i.test(authError) && !errorCode) {
    return t("auth.errors.oauthCancelled");
  }
  return t("auth.errors.loginFailed");
};

// the page was opened by an email link or by Discord / Microsoft coming back
export const hasAuthFlowInUrl = (): boolean =>
  [window.location.hash.replace(/^#/, ""), window.location.search].some(
    (params) => {
      const urlParams = new URLSearchParams(params);
      return ["access_token", "code", "token_hash", "token"].some((name) =>
        urlParams.has(name),
      );
    },
  );

const clearAuthUrlParams = (): void => {
  window.history.replaceState({}, "", window.location.pathname);
};

// email links are single use: concurrent callers (React StrictMode runs effects
// twice in dev) share one verification instead of the second one failing
let authEmailFlowInFlight: Promise<AuthEmailFlowResult> | null = null;

export function beginAuthEmailFlowFromUrl(): Promise<AuthEmailFlowResult> {
  if (!authEmailFlowInFlight) {
    authEmailFlowInFlight = runAuthEmailFlowFromUrl().finally(() => {
      authEmailFlowInFlight = null;
    });
  }
  return authEmailFlowInFlight;
}

async function runAuthEmailFlowFromUrl(): Promise<AuthEmailFlowResult> {
  const hashParams = new URLSearchParams(
    window.location.hash.replace(/^#/, ""),
  );
  const queryParams = new URLSearchParams(window.location.search);
  const getParam = (name: string) =>
    hashParams.get(name) ?? queryParams.get(name);
  const type = getParam("type");
  const error = getParam("error");
  const errorCode = getParam("error_code");
  const errorDescription = getParam("error_description");
  const code = queryParams.get("code") ?? hashParams.get("code");
  const tokenHash = getParam("token_hash");
  const token = getParam("token");
  const email = getParam("email");
  const accessToken = hashParams.get("access_token");
  const refreshToken = hashParams.get("refresh_token");

  const oauthReturn = takeOAuthReturn();

  if (error || errorCode || errorDescription) {
    const authError = [error, errorCode, errorDescription].join(" ");
    clearAuthUrlParams();

    if (oauthReturn || errorCode === "bad_oauth_state") {
      // keep the shared link for the next attempt
      window.history.replaceState({}, "", oauthReturn ?? "/");
      return {
        type: "oauthFailed",
        message: getOAuthErrorMessage(authError, errorCode),
      };
    }

    if (
      /already.*(verified|confirmed)|user.*already.*confirmed/i.test(authError)
    ) {
      return { type: "emailAlreadyVerified" };
    }
    if (/expired|otp_expired/i.test(authError)) {
      return { type: "verificationExpired" };
    }
    if (/invalid|access_denied|token/i.test(authError)) {
      return { type: "verificationInvalid" };
    }

    throw new Error(translateErrorMessage(authError));
  }

  // Discord / Microsoft come back with the session tokens and no `type`
  if (!type && accessToken && refreshToken) {
    // the tokens leave the URL first, also when signing in fails
    clearAuthUrlParams();
    if (oauthReturn) {
      window.history.replaceState({}, "", oauthReturn);
    }
    try {
      const { data, error } = await supabase.auth.setSession({
        access_token: accessToken,
        refresh_token: refreshToken,
      });
      if (error) {
        throw new Error(translateErrorMessage(error.message));
      }
      // throws for disabled or banned accounts
      await applySession(data.session);
      if (!currentUser) {
        throw new Error(t("auth.errors.loginFailed"));
      }
      if (data.session) {
        void importDiscordPhoto(data.session.user);
      }
      return { type: "oauthSignedIn", user: currentUser };
    } catch (error: unknown) {
      return {
        type: "oauthFailed",
        message: getErrorMessage(error, t("auth.errors.loginFailed")),
      };
    }
  }

  if (type !== "recovery" && type !== "signup" && !code) {
    return { type: "none" };
  }

  if (accessToken && refreshToken) {
    const { error } = await supabase.auth.setSession({
      access_token: accessToken,
      refresh_token: refreshToken,
    });
    if (error) {
      throw new Error(translateErrorMessage(error.message));
    }
  } else if (code) {
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (error) {
      throw new Error(translateErrorMessage(error.message));
    }
  } else if (tokenHash) {
    const { error } = await supabase.auth.verifyOtp({
      token_hash: tokenHash,
      type: type === "signup" ? "signup" : "recovery",
    });
    if (error) {
      throw new Error(otpErrorMessage(type, error.message));
    }
  } else if (token && email) {
    const { error } = await supabase.auth.verifyOtp({
      email: normalizeEmail(email),
      token,
      type: type === "signup" ? "signup" : "recovery",
    });
    if (error) {
      throw new Error(otpErrorMessage(type, error.message));
    }
  } else {
    throw new Error(
      type === "signup"
        ? t("auth.errors.verificationLinkInvalid")
        : t("auth.errors.invalidRecoveryLink"),
    );
  }

  clearAuthUrlParams();

  if (type === "signup") {
    const { data } = await supabase.auth.getSession();
    await applySession(data.session);

    if (!currentUser) {
      throw new Error(t("auth.errors.loginFailed"));
    }

    return { type: "emailVerified", user: currentUser };
  }

  setPasswordRecoveryPending(true);
  return { type: "passwordRecovery" };
}

export async function beginPasswordRecoveryFromUrl(): Promise<boolean> {
  const result = await beginAuthEmailFlowFromUrl();
  return result.type === "passwordRecovery";
}

export async function updatePassword(password: string): Promise<AuthUser> {
  const validationError = validatePassword(password);
  if (validationError) {
    throw new Error(t(validationError));
  }

  const { error } = await supabase.auth.updateUser({ password });
  if (error) {
    throw new Error(translateErrorMessage(error.message));
  }
  setPasswordRecoveryPending(false);

  // a new password ends every other session of this account; this browser
  // keeps the one it just used to change it
  const { error: signOutError } = await supabase.auth.signOut({
    scope: "others",
  });
  if (signOutError) {
    console.warn("Failed to end other sessions:", signOutError.message);
  }

  const { data } = await supabase.auth.getSession();
  await applySession(data.session);

  if (!currentUser) {
    throw new Error(t("auth.errors.passwordUpdatedButLoginFailed"));
  }

  return currentUser;
}

// from the profile: an open session alone isn't enough to change the password
export async function changePassword(
  currentPassword: string,
  newPassword: string,
): Promise<AuthUser> {
  const validationError = validatePassword(newPassword);
  if (validationError) {
    throw new Error(t(validationError));
  }

  const { data } = await supabase.auth.getSession();
  const email = data.session?.user.email;
  if (!email) {
    throw new Error(t("serverErrors.noSession"));
  }

  const { error } = await supabase.auth.signInWithPassword({
    email,
    password: currentPassword,
  });
  if (error) {
    throw new Error(
      /invalid login|invalid credentials/i.test(error.message)
        ? t("profile.errors.currentPasswordWrong")
        : translateErrorMessage(error.message),
    );
  }

  return updatePassword(newPassword);
}

export type OAuthProvider = "discord" | "azure";

// providers turned on in GoTrue (needs their client id/secret in .env)
async function getEnabledOAuthProviders(): Promise<OAuthProvider[]> {
  try {
    const response = await fetch(
      new URL("auth/v1/settings", supabaseUrl).toString(),
      { headers: { apikey: anonKey ?? "" } },
    );
    const settings = (await response.json()) as {
      external?: Partial<Record<OAuthProvider, boolean>>;
    };
    return (["discord", "azure"] as const).filter(
      (provider) => settings.external?.[provider],
    );
  } catch {
    return [];
  }
}

// leaves the app for the provider; it comes back to this page with the session
export async function signInWithProvider(
  provider: OAuthProvider,
): Promise<void> {
  // otherwise the browser ends up on GoTrue's JSON error page
  if (!(await getEnabledOAuthProviders()).includes(provider)) {
    throw new Error(t("auth.errors.oauthUnavailable"));
  }

  try {
    sessionStorage.setItem(
      OAUTH_RETURN_KEY,
      window.location.pathname + window.location.hash,
    );
  } catch {
    // storage unavailable: it comes back without the shared link
  }
  const { error } = await supabase.auth.signInWithOAuth({
    provider,
    options: {
      redirectTo: getAuthRedirectTo(),
      // Microsoft only returns the email and the name with these scopes
      scopes: provider === "azure" ? "email profile" : undefined,
    },
  });
  if (error) {
    throw new Error(translateErrorMessage(error.message));
  }
}

/** Emails a one-time code that confirms deleting the account (RD-606). It's
 *  GoTrue's OTP sign-in email, whose template is the deletion code email. */
export async function sendAccountDeletionCode(): Promise<void> {
  const email = currentUser?.email;
  if (!email) {
    throw new Error(t("serverErrors.notAuthenticated"));
  }
  const { error } = await supabase.auth.signInWithOtp({
    email,
    options: { shouldCreateUser: false },
  });
  if (error) {
    throw new Error(translateErrorMessage(error.message));
  }
}

/** Verifies the emailed code (GoTrue marks that session as just verified,
 *  which `delete_my_account` requires), runs `beforeDelete` (e.g. removing
 *  the files of the user's shared rooms) and deletes the account. */
export async function deleteAccount(
  code: string,
  beforeDelete: (userId: string) => Promise<void>,
): Promise<void> {
  const user = currentUser;
  if (!user?.email) {
    throw new Error(t("serverErrors.notAuthenticated"));
  }
  const { error: verifyError } = await supabase.auth.verifyOtp({
    email: user.email,
    token: code.trim(),
    type: "email",
  });
  if (verifyError) {
    throw new Error(t("profile.deleteAccount.invalidCode"));
  }
  await beforeDelete(user.id).catch((error) => {
    console.warn("Account deletion cleanup failed:", error);
  });
  const { error } = await supabase.rpc("delete_my_account");
  if (error) {
    throw new Error(translateErrorMessage(error.message));
  }
  setPasswordRecoveryPending(false);
  await supabase.auth.signOut({ scope: "local" });
  currentUser = null;
  emit();
}

export function logoutUser(): void {
  setPasswordRecoveryPending(false);
  void supabase.auth.signOut().then(() => {
    currentUser = null;
    emit();
  });
}
