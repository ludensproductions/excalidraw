import { getCollaborationLink, getCollaborationLinkData } from "../data";

// RD-658: the owner's edit link carries a token that lifts the read-only of
// someone who opened the view-only link first
describe("edit link token (RD-658)", () => {
  const roomKey = "abcdefghijABCDEFGHIJ_-";

  it("builds the edit link with its token", () => {
    expect(
      getCollaborationLink({ roomId: "room1", roomKey, editToken: "f00d" }),
    ).toBe(`${window.location.origin}/#room=room1,${roomKey},edit=f00d`);
  });

  it("builds the plain link without a token", () => {
    expect(getCollaborationLink({ roomId: "room1", roomKey })).toBe(
      `${window.location.origin}/#room=room1,${roomKey}`,
    );
  });

  it("reads the token from the edit link", () => {
    expect(
      getCollaborationLinkData(`/#room=room1,${roomKey},edit=f00d`),
    ).toEqual({ roomId: "room1", roomKey, readOnly: false, editToken: "f00d" });
  });

  it("keeps reading plain and read-only links", () => {
    expect(getCollaborationLinkData(`/#room=room1,${roomKey}`)).toEqual({
      roomId: "room1",
      roomKey,
      readOnly: false,
      editToken: null,
    });
    expect(getCollaborationLinkData(`/#room=room1,${roomKey},ro`)).toEqual({
      roomId: "room1",
      roomKey,
      readOnly: true,
      editToken: null,
    });
  });
});
