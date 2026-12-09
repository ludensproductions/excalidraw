import { countReferencedElements } from "../data/commentReferences";

// RD-650: a group counts as one referenced element
describe("countReferencedElements", () => {
  const el = (
    id: string,
    groupIds: string[] = [],
    containerId: string | null = null,
  ) => ({ id, groupIds, containerId });

  it("counts a group of five as one", () => {
    const scene = ["a", "b", "c", "d", "e"].map((id) => el(id, ["g1"]));
    expect(
      countReferencedElements(
        scene.map((e) => e.id),
        scene,
      ),
    ).toBe(1);
  });

  it("counts a nested group by its outermost group", () => {
    const scene = [el("a", ["inner", "outer"]), el("b", ["outer"])];
    expect(countReferencedElements(["a", "b"], scene)).toBe(1);
  });

  it("counts a group plus loose elements", () => {
    const scene = [el("a", ["g1"]), el("b", ["g1"]), el("c"), el("d")];
    expect(countReferencedElements(["a", "b", "c", "d"], scene)).toBe(3);
  });

  it("counts a shape and its label as one", () => {
    const scene = [el("box"), el("label", [], "box")];
    expect(countReferencedElements(["box", "label"], scene)).toBe(1);
  });

  it("counts elements no longer on the board one by one", () => {
    expect(countReferencedElements(["x", "y"], [])).toBe(2);
  });
});
