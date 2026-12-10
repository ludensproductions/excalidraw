const commentsCopyMocks = vi.hoisted(() => ({
  rpc: null as unknown,
}));

vi.mock("../errorMessages", () => ({
  translateErrorMessage: (message: string) => message,
}));

vi.mock("../data/supabase", () => ({
  supabase: {
    rpc: (name: string, args: unknown) => {
      commentsCopyMocks.rpc = { name, args };
      return Promise.resolve({ error: null });
    },
  },
}));

const { CommentsStore } = await import("../data/CommentsStore");

describe("comments when a board becomes collaborative (RD-646)", () => {
  it("asks the database to copy them, other people's included (RD-588)", async () => {
    await CommentsStore.copyBoardToShared("board-1", "shared-1");
    expect(commentsCopyMocks.rpc).toEqual({
      name: "copy_board_comments_to_shared_board",
      args: { p_board_id: "board-1", p_shared_board_id: "shared-1" },
    });
  });
});

describe("comments when the collaboration stops (RD-588)", () => {
  it("asks the database to copy them into the board that stays", async () => {
    await CommentsStore.copySharedToBoard("shared-1", "board-1");
    expect(commentsCopyMocks.rpc).toEqual({
      name: "copy_shared_board_comments_to_board",
      args: { p_shared_board_id: "shared-1", p_board_id: "board-1" },
    });
  });
});

export {};
