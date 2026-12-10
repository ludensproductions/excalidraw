import { fireEvent, render, screen, within } from "@testing-library/react";

import {
  UserManagementPanel,
  getPageItems,
} from "../components/UserManagementPanel";

import type { ManagedUserProfile } from "../data/UserManagementStore";

const mk = (
  id: string,
  username: string,
  role: ManagedUserProfile["role"] = "user",
  status: ManagedUserProfile["status"] = "active",
): ManagedUserProfile => ({
  id,
  username,
  email: `${id}@example.com`,
  role,
  status,
  createdAt: 1,
  updatedAt: 1,
});

const base = [
  mk("me", "Admin Uno", "admin"),
  mk("u2", "José Pérez"),
  mk("u3", "Baneado", "user", "banned"),
];

const setup = (users = base) => {
  const props = {
    onRefresh: vi.fn(),
    onEditUsername: vi.fn(),
    onRoleChange: vi.fn(),
    onStatusChange: vi.fn(),
  };
  render(
    <UserManagementPanel
      users={users}
      loading={false}
      error={null}
      currentUserId="me"
      {...props}
    />,
  );
  return props;
};

const names = () =>
  Array.from(document.querySelectorAll(".users__name")).map(
    (el) => el.textContent,
  );

const row = (name: string) => screen.getByText(name).closest("tr")!;

describe("UserManagementPanel", () => {
  it("filters by status and searches name/email ignoring accents", () => {
    setup();
    fireEvent.change(screen.getAllByRole("combobox")[1], {
      target: { value: "banned" },
    });
    expect(names()).toEqual(["Baneado"]);

    fireEvent.click(screen.getByRole("button", { name: /clear filters/i }));
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "jose" },
    });
    expect(names()).toEqual(["José Pérez"]);
  });

  it("shows 10 users per page", () => {
    setup(Array.from({ length: 12 }, (_, i) => mk(`u${i}`, `User ${i}`)));
    expect(names()).toHaveLength(10);
    fireEvent.click(screen.getByRole("button", { name: "2" }));
    expect(names()).toEqual(["User 10", "User 11"]);
  });

  it("locks the actions of the signed-in admin", () => {
    setup();
    expect(within(row("Admin Uno")).queryAllByRole("button")).toHaveLength(0);
  });

  it("offers activate and disable for a banned user", () => {
    const props = setup();
    const r = within(row("Baneado"));
    expect(r.queryByRole("button", { name: /ban user/i })).toBeNull();
    fireEvent.click(r.getByRole("button", { name: /disable user/i }));
    expect(props.onStatusChange).toHaveBeenCalledWith(base[2], "disabled");
    fireEvent.click(r.getByRole("button", { name: /activate user/i }));
    expect(props.onStatusChange).toHaveBeenCalledWith(base[2], "active");
  });

  it("offers disable and ban for an active user", () => {
    const props = setup();
    const r = within(row("José Pérez"));
    expect(r.queryByRole("button", { name: /activate user/i })).toBeNull();
    fireEvent.click(r.getByRole("button", { name: /ban user/i }));
    expect(props.onStatusChange).toHaveBeenCalledWith(base[1], "banned");
  });

  it("collapses long page lists", () => {
    expect(getPageItems(5, 9)).toEqual([1, null, 4, 5, 6, null, 9]);
    expect(getPageItems(1, 3)).toEqual([1, 2, 3]);
  });
});
