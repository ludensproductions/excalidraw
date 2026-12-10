import React, { useMemo, useState } from "react";

import { t } from "@excalidraw/excalidraw/i18n";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import {
  faArrowsRotate,
  faBan,
  faCheck,
  faChevronLeft,
  faChevronRight,
  faLock,
  faMagnifyingGlass,
  faPenToSquare,
  faUser,
  faUserShield,
  faUserSlash,
  faXmark,
} from "@fortawesome/free-solid-svg-icons";

import { MAX_FIELD_LENGTH } from "../auth/authValidation";

import { formatDate, normalizeSearchText } from "./Dashboard";

import "./UserManagementPanel.scss";

import type {
  ManagedUserProfile,
  UserRole,
  UserStatus,
} from "../data/UserManagementStore";

type TranslationKey = Parameters<typeof t>[0];
type RoleFilter = "all" | UserRole;
type StatusFilter = "all" | UserStatus;

const PAGE_SIZE = 10;

/** first, last and the pages around the current one; null = "…" */
export const getPageItems = (current: number, count: number) => {
  const items: (number | null)[] = [];
  for (let n = 1; n <= count; n++) {
    if (n === 1 || n === count || Math.abs(n - current) <= 1) {
      items.push(n);
    } else if (items[items.length - 1] !== null) {
      items.push(null);
    }
  }
  return items;
};

const STATS: {
  label: TranslationKey;
  match: (u: ManagedUserProfile) => boolean;
}[] = [
  { label: "app.usersFilterAll", match: () => true },
  { label: "app.usersFilterAdmins", match: (u) => u.role === "admin" },
  { label: "app.usersFilterActive", match: (u) => u.status === "active" },
  { label: "app.usersFilterInactive", match: (u) => u.status !== "active" },
];

const STATUS_LABEL: Record<UserStatus, TranslationKey> = {
  active: "app.userStatusActive",
  disabled: "app.userStatusDisabled",
  banned: "app.userStatusBanned",
};

const roleLabel = (role: UserRole) =>
  t(role === "admin" ? "app.userRoleAdmin" : "app.userRoleUser");

const AVATAR_HUES = [250, 200, 160, 30, 330, 280];

const getInitials = (name: string) => {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const chars =
    words.length > 1
      ? [Array.from(words[0])[0], Array.from(words[1])[0]]
      : Array.from(words[0] ?? "?").slice(0, 2);
  return chars.join("").toUpperCase();
};

const Avatar = ({ user }: { user: ManagedUserProfile }) => {
  const hue =
    AVATAR_HUES[
      Array.from(user.id).reduce((sum, c) => sum + c.charCodeAt(0), 0) %
        AVATAR_HUES.length
    ];
  return (
    <span
      className="users__avatar"
      style={{ "--avatar-hue": hue } as React.CSSProperties}
      aria-hidden="true"
    >
      {getInitials(user.username)}
    </span>
  );
};

const fullDate = (ts: number) =>
  new Date(ts).toLocaleString(undefined, {
    dateStyle: "long",
    timeStyle: "short",
  });

const ActionButton = ({
  label,
  icon,
  tone,
  onClick,
}: {
  label: string;
  icon: typeof faUser;
  tone?: "primary" | "success" | "danger";
  onClick: () => void;
}) => (
  <button
    type="button"
    className={`users__icon-btn${tone ? ` users__icon-btn--${tone}` : ""}`}
    onClick={onClick}
    title={label}
    aria-label={label}
  >
    <FontAwesomeIcon icon={icon} />
  </button>
);

type Props = {
  users: ManagedUserProfile[];
  loading: boolean;
  error: string | null;
  currentUserId: string;
  onRefresh: () => void;
  onEditUsername: (user: ManagedUserProfile) => void;
  onRoleChange: (user: ManagedUserProfile, role: UserRole) => void;
  onStatusChange: (user: ManagedUserProfile, status: UserStatus) => void;
};

export const UserManagementPanel = ({
  users,
  loading,
  error,
  currentUserId,
  onRefresh,
  onEditUsername,
  onRoleChange,
  onStatusChange,
}: Props) => {
  const [search, setSearch] = useState("");
  const [role, setRole] = useState<RoleFilter>("all");
  const [status, setStatus] = useState<StatusFilter>("all");
  const [page, setPage] = useState(1);

  const query = normalizeSearchText(search);
  const visibleUsers = useMemo(
    () =>
      users.filter(
        (u) =>
          (role === "all" || u.role === role) &&
          (status === "all" || u.status === status) &&
          (!query ||
            normalizeSearchText(`${u.username} ${u.email}`).includes(query)),
      ),
    [users, role, status, query],
  );

  const pageCount = Math.max(1, Math.ceil(visibleUsers.length / PAGE_SIZE));
  // a status change or refresh can shrink the list under the current page
  const currentPage = Math.min(page, pageCount);
  const pageStart = (currentPage - 1) * PAGE_SIZE;
  const pageUsers = visibleUsers.slice(pageStart, pageStart + PAGE_SIZE);
  const hasFilters = !!search || role !== "all" || status !== "all";

  // every filter change goes back to the first page
  const filterSetter =
    <T,>(set: (value: T) => void) =>
    (value: T) => {
      set(value);
      setPage(1);
    };

  return (
    <section className="users">
      <header className="users__header">
        <div className="users__title">
          <h2>{t("app.userManagement")}</h2>
          <p>{t("app.usersSubtitle")}</p>
        </div>
        <button
          className="dashboard__shared-refresh"
          onClick={onRefresh}
          disabled={loading}
          title={t("app.refreshUsers")}
          aria-label={t("app.refreshUsers")}
        >
          <FontAwesomeIcon
            icon={faArrowsRotate}
            className={`dashboard__shared-refresh-icon${
              loading ? " dashboard__shared-refresh-icon--spinning" : ""
            }`}
          />
        </button>
      </header>

      {error && (
        <div className="dashboard__shared-error">
          <strong>{t("app.errorLoadingUsers")}</strong> {error}
        </div>
      )}

      <div className="users__stats">
        {STATS.map((s) => (
          <div key={s.label} className="users__stat">
            <span className="users__stat-value">
              {loading ? "–" : users.filter(s.match).length}
            </span>
            <span className="users__stat-label">{t(s.label)}</span>
          </div>
        ))}
      </div>

      <div className="users__card users__toolbar">
        <label className="dashboard__search users__search">
          <FontAwesomeIcon
            icon={faMagnifyingGlass}
            className="dashboard__search-icon"
          />
          <input
            type="search"
            placeholder={t("app.searchUsers")}
            aria-label={t("app.searchUsers")}
            value={search}
            onChange={(e) => filterSetter(setSearch)(e.target.value)}
            maxLength={MAX_FIELD_LENGTH}
          />
        </label>
        <label className="users__select">
          <span>{t("app.userRole")}</span>
          <select
            value={role}
            onChange={(e) =>
              filterSetter(setRole)(e.target.value as RoleFilter)
            }
          >
            <option value="all">{t("app.usersAllRoles")}</option>
            <option value="admin">{roleLabel("admin")}</option>
            <option value="user">{roleLabel("user")}</option>
          </select>
        </label>
        <label className="users__select">
          <span>{t("app.userStatus")}</span>
          <select
            value={status}
            onChange={(e) =>
              filterSetter(setStatus)(e.target.value as StatusFilter)
            }
          >
            <option value="all">{t("app.usersAllStatuses")}</option>
            {(Object.keys(STATUS_LABEL) as UserStatus[]).map((s) => (
              <option key={s} value={s}>
                {t(STATUS_LABEL[s])}
              </option>
            ))}
          </select>
        </label>
        {hasFilters && (
          <button
            type="button"
            className="users__clear"
            onClick={() => {
              setSearch("");
              setRole("all");
              setStatus("all");
              setPage(1);
            }}
          >
            <FontAwesomeIcon icon={faXmark} />
            {t("app.usersClearFilters")}
          </button>
        )}
      </div>

      {!loading && users.length === 0 ? (
        <div className="dashboard__empty">
          <p>{t("app.noUsers")}</p>
        </div>
      ) : (
        <div className="users__card users__table-card">
          <div className="users__table-scroll">
            <table className="users__table" aria-busy={loading}>
              <thead>
                <tr>
                  <th>{t("app.user")}</th>
                  <th>{t("app.userEmail")}</th>
                  <th>{t("app.userRole")}</th>
                  <th>{t("app.userStatus")}</th>
                  <th>{t("app.userJoined")}</th>
                  <th className="users__actions-col">{t("labels.actions")}</th>
                </tr>
              </thead>
              <tbody>
                {loading
                  ? Array.from({ length: 5 }, (_, i) => (
                      <tr key={i} className="users__skeleton-row">
                        {Array.from({ length: 6 }, (_, j) => (
                          <td key={j}>
                            <span className="users__skeleton-line" />
                          </td>
                        ))}
                      </tr>
                    ))
                  : pageUsers.map((u) => (
                      <tr key={u.id}>
                        <td>
                          <span className="users__who">
                            <Avatar user={u} />
                            <span className="users__name" title={u.username}>
                              {u.username}
                            </span>
                            {u.id === currentUserId && (
                              <span className="users__you">{t("app.you")}</span>
                            )}
                          </span>
                        </td>
                        <td>
                          <span className="users__email" title={u.email}>
                            {u.email}
                          </span>
                        </td>
                        <td>
                          <span
                            className={`users__badge users__badge--${u.role}`}
                          >
                            {u.role === "admin" && (
                              <FontAwesomeIcon icon={faUserShield} />
                            )}
                            {roleLabel(u.role)}
                          </span>
                        </td>
                        <td>
                          <span
                            className={`users__badge users__badge--${u.status}`}
                          >
                            <span className="users__dot" />
                            {t(STATUS_LABEL[u.status])}
                          </span>
                        </td>
                        <td
                          className="users__date"
                          // the last update lives in the tooltip to keep the
                          // actions column on screen
                          title={`${fullDate(u.createdAt)} · ${t(
                            "app.userLastUpdate",
                          )}: ${formatDate(u.updatedAt)}`}
                        >
                          {formatDate(u.createdAt)}
                        </td>
                        <td className="users__actions-col">
                          {u.id === currentUserId ? (
                            <span
                              className="users__locked"
                              title={t("app.cannotManageCurrentUserText")}
                              aria-label={t("app.cannotManageCurrentUserText")}
                            >
                              <FontAwesomeIcon icon={faLock} />
                            </span>
                          ) : (
                            <span className="users__actions">
                              <ActionButton
                                label={t("app.editUsername")}
                                icon={faPenToSquare}
                                tone="primary"
                                onClick={() => onEditUsername(u)}
                              />
                              {u.role === "admin" ? (
                                <ActionButton
                                  label={t("app.makeUser")}
                                  icon={faUser}
                                  onClick={() => onRoleChange(u, "user")}
                                />
                              ) : (
                                <ActionButton
                                  label={t("app.makeAdmin")}
                                  icon={faUserShield}
                                  onClick={() => onRoleChange(u, "admin")}
                                />
                              )}
                              {u.status !== "active" && (
                                <ActionButton
                                  label={t("app.activateUser")}
                                  icon={faCheck}
                                  tone="success"
                                  onClick={() => onStatusChange(u, "active")}
                                />
                              )}
                              {u.status !== "disabled" && (
                                <ActionButton
                                  label={t("app.disableUser")}
                                  icon={faUserSlash}
                                  tone="danger"
                                  onClick={() => onStatusChange(u, "disabled")}
                                />
                              )}
                              {u.status !== "banned" && (
                                <ActionButton
                                  label={t("app.banUser")}
                                  icon={faBan}
                                  tone="danger"
                                  onClick={() => onStatusChange(u, "banned")}
                                />
                              )}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                {!loading && visibleUsers.length === 0 && (
                  <tr>
                    <td colSpan={6} className="users__no-match">
                      {t("app.noUsersMatch")}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {!loading && visibleUsers.length > 0 && (
            <nav className="users__pagination">
              <span className="users__page-info">
                {t("app.usersPageInfo", {
                  from: pageStart + 1,
                  to: pageStart + pageUsers.length,
                  total: visibleUsers.length,
                })}
              </span>
              <span className="users__pages">
                <button
                  type="button"
                  className="users__page-btn"
                  disabled={currentPage === 1}
                  onClick={() => setPage(currentPage - 1)}
                  title={t("app.usersPreviousPage")}
                  aria-label={t("app.usersPreviousPage")}
                >
                  <FontAwesomeIcon icon={faChevronLeft} />
                </button>
                {getPageItems(currentPage, pageCount).map((n, i) =>
                  n === null ? (
                    <span key={`gap-${i}`} className="users__page-gap">
                      …
                    </span>
                  ) : (
                    <button
                      key={n}
                      type="button"
                      className={`users__page-btn${
                        n === currentPage ? " active" : ""
                      }`}
                      aria-current={n === currentPage ? "page" : undefined}
                      onClick={() => setPage(n)}
                    >
                      {n}
                    </button>
                  ),
                )}
                <button
                  type="button"
                  className="users__page-btn"
                  disabled={currentPage === pageCount}
                  onClick={() => setPage(currentPage + 1)}
                  title={t("app.usersNextPage")}
                  aria-label={t("app.usersNextPage")}
                >
                  <FontAwesomeIcon icon={faChevronRight} />
                </button>
              </span>
            </nav>
          )}
        </div>
      )}
    </section>
  );
};
