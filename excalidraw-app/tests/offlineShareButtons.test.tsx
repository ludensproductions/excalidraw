import { act, render } from "@excalidraw/excalidraw/tests/test-utils";

import ExcalidrawApp from "../App";
import { appJotaiStore } from "../app-jotai";
import { isOfflineAtom } from "../collab/Collab";
import { shareDialogStateAtom } from "../share/ShareDialog";

// RD-620: copying and sharing need the server
describe("share buttons while offline", () => {
  afterEach(() => {
    appJotaiStore.set(isOfflineAtom, false);
  });

  it("disables the copy and share buttons and closes the share dialog", async () => {
    await render(<ExcalidrawApp />);
    const copyButton = () =>
      document.querySelector<HTMLButtonElement>(".board-copy-btn")!;
    expect(copyButton().disabled).toBe(false);

    act(() => {
      appJotaiStore.set(shareDialogStateAtom, {
        isOpen: true,
        type: "copyOnly",
      });
      appJotaiStore.set(isOfflineAtom, true);
    });

    expect(copyButton().disabled).toBe(true);
    const collabButton = document.querySelector<HTMLButtonElement>(
      ".collab-button",
    );
    if (collabButton) {
      expect(collabButton.disabled).toBe(true);
    }
    expect(appJotaiStore.get(shareDialogStateAtom).isOpen).toBe(false);
  });
});
