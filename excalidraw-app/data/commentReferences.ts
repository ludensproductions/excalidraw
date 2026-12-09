/**
 * RD-650: how many things a person referenced. A group (even a nested one)
 * counts as one, and a shape's label counts with its shape. Elements no
 * longer on the board count one by one.
 */
export const countReferencedElements = (
  elementIds: readonly string[],
  sceneElements: readonly {
    id: string;
    groupIds: readonly string[];
    containerId?: string | null;
  }[],
): number => {
  const byId = new Map(sceneElements.map((element) => [element.id, element]));
  const units = new Set<string>();
  for (const id of elementIds) {
    const element = byId.get(id);
    const outermostGroupId = element?.groupIds[element.groupIds.length - 1];
    units.add(
      outermostGroupId
        ? `group:${outermostGroupId}`
        : element?.containerId
        ? `element:${element.containerId}`
        : `element:${id}`,
    );
  }
  return units.size;
};
