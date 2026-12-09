import {
  formatUnreadCount,
  markCommentsSeen,
} from "../hooks/useUnreadComments";

describe("unread comments counter (RD-570)", () => {
  it("caps the badge at 9+", () => {
    expect(formatUnreadCount(1)).toBe("1");
    expect(formatUnreadCount(9)).toBe("9");
    expect(formatUnreadCount(10)).toBe("9+");
  });

  it("remembers when each board's comments were seen", () => {
    localStorage.removeItem("excalidraw-comments-seen");
    markCommentsSeen("a", 100);
    markCommentsSeen("b", 200);
    expect(
      JSON.parse(localStorage.getItem("excalidraw-comments-seen")!),
    ).toEqual({ a: 100, b: 200 });
  });

  it("never moves the read mark back (the panel marks what it showed)", () => {
    localStorage.removeItem("excalidraw-comments-seen");
    markCommentsSeen("a", 500);
    markCommentsSeen("a", 300, { onlyForward: true });
    markCommentsSeen("b", 300, { onlyForward: true });
    expect(
      JSON.parse(localStorage.getItem("excalidraw-comments-seen")!),
    ).toEqual({ a: 500, b: 300 });
  });
});
