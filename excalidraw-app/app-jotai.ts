// eslint-disable-next-line no-restricted-imports
import {
  atom,
  Provider,
  useAtom,
  useAtomValue,
  useSetAtom,
  createStore,
  type PrimitiveAtom,
} from "jotai";
import { useLayoutEffect } from "react";

export const appJotaiStore = createStore();

export { atom, Provider, useAtom, useAtomValue, useSetAtom };

export const activeBoardAtom = atom<{ id: string | null; name: string | null }>(
  {
    id: null,
    name: null,
  },
);

export type BoardSaveStatus = "idle" | "saving" | "saved";

export const boardSaveStatusAtom = atom<BoardSaveStatus>("idle");

/** Autosave state of the open board, shown next to "Volver" (RD-589). */
export type AutoSaveStatus = "idle" | "unsaved" | "saving" | "saved" | "error";

export const autoSaveStatusAtom = atom<AutoSaveStatus>("idle");

/** Connection state of the open personal board, shown over the canvas when
 *  it isn't "online" (RD-620). */
export type OfflineSyncStatus =
  | "online"
  | "offline"
  | "reconnecting"
  | "synced";

export const offlineSyncStatusAtom = atom<OfflineSyncStatus>("online");

/** True while the user is in the editor having come from the dashboard. */
export const hasDashboardBackAtom = atom(false);

/** True when the current collab session was opened via a read-only (",ro") link. */
export const isReadOnlySessionAtom = atom(false);

export const useAtomWithInitialValue = <
  T extends unknown,
  A extends PrimitiveAtom<T>,
>(
  atom: A,
  initialValue: T | (() => T),
) => {
  const [value, setValue] = useAtom(atom);

  useLayoutEffect(() => {
    if (typeof initialValue === "function") {
      // @ts-ignore
      setValue(initialValue());
    } else {
      setValue(initialValue);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return [value, setValue] as const;
};
