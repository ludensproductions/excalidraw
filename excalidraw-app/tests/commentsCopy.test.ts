const commentsCopyMocks = vi.hoisted(() => ({
  rows: [] as Record<string, unknown>[],
  inserted: null as unknown,
  rpc: null as unknown,
}));

vi.mock("../errorMessages", () => ({
  translateErrorMessage: (message: string) => message,
}));

vi.mock("../data/supabase", () => {
  const select = {
    eq: () => select,
    order: () => Promise.resolve({ data: commentsCopyMocks.rows, error: null }),
  };
  return {
    supabase: {
      rpc: (name: string, args: unknown) => {
        commentsCopyMocks.rpc = { name, args };
        return Promise.resolve({ error: null });
      },
      from: (table: string) => ({
        select: () => select,
        insert: (payload: unknown) => {
          commentsCopyMocks.inserted = { table, payload };
          return Promise.resolve({ error: null });
        },
      }),
    },
  };
});

const { CommentsStore } = await import("../data/CommentsStore");

describe("comments when a board becomes collaborative (RD-646)", () => {
  beforeEach(() => {
    commentsCopyMocks.inserted = null;
  });

  it("copies the board's comments into the shared board", async () => {
    commentsCopyMocks.rows = [
      {
        id: "c1",
        board_id: "board-1",
        owner_id: "user-1",
        author_name: "Ana",
        body: "Hola",
        element_ids: ["el-1"],
        created_at: "2026-12-01T10:00:00Z",
        updated_at: "2026-12-01T11:00:00Z",
      },
    ];

    await CommentsStore.copyBoardToShared("board-1", "shared-1");

    expect(commentsCopyMocks.inserted).toEqual({
      table: "shared_board_comments",
      payload: [
        {
          shared_board_id: "shared-1",
          owner_id: "user-1",
          author_name: "Ana",
          body: "Hola",
          element_ids: ["el-1"],
          created_at: "2026-12-01T10:00:00Z",
          updated_at: "2026-12-01T11:00:00Z",
        },
      ],
    });
  });

  it("does nothing when the board has no comments", async () => {
    commentsCopyMocks.rows = [];
    await CommentsStore.copyBoardToShared("board-1", "shared-1");
    expect(commentsCopyMocks.inserted).toBeNull();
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
