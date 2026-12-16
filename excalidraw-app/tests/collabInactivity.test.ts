import {
  INACTIVITY_DISCONNECT_MS,
  getActivityStorageKey,
  isInactive,
  watchInactivity,
} from "../collab/inactivity";

const MINUTE = 60 * 1000;

describe("collaboration inactivity (RD-678)", () => {
  let clock = 0;
  const now = () => clock;

  beforeEach(() => {
    vi.useFakeTimers();
    clock = 1_000_000;
    localStorage.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const pointerMove = () =>
    document.dispatchEvent(new Event("pointermove", { bubbles: true }));

  it("compares timestamps against the 30-minute limit", () => {
    expect(INACTIVITY_DISCONNECT_MS).toBe(30 * MINUTE);
    expect(isInactive(0, 30 * MINUTE - 1)).toBe(false);
    expect(isInactive(0, 30 * MINUTE)).toBe(true);
  });

  it("disconnects after 30 minutes without activity, measured by the clock", async () => {
    const onInactive = vi.fn(() => true);
    const watch = watchInactivity({ getUserId: () => "u1", onInactive, now });

    // a background tab may run its timer only now and then: what counts is
    // the time that really passed, not how many times the timer fired
    clock += 29 * MINUTE;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(onInactive).not.toHaveBeenCalled();

    clock += 1 * MINUTE;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(onInactive).toHaveBeenCalledTimes(1);

    // stops after a disconnection
    clock += 10 * MINUTE;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(onInactive).toHaveBeenCalledTimes(1);
    watch.stop();
  });

  it("moving the mouse counts as activity (read-only participants)", async () => {
    const onInactive = vi.fn(() => true);
    const watch = watchInactivity({ getUserId: () => "u1", onInactive, now });

    clock += 25 * MINUTE;
    pointerMove();
    clock += 25 * MINUTE;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(onInactive).not.toHaveBeenCalled();
    watch.stop();
  });

  it("activity in another tab of the same user keeps this one connected", async () => {
    const onInactive = vi.fn(() => true);
    const watch = watchInactivity({ getUserId: () => "u1", onInactive, now });

    clock += 25 * MINUTE;
    // what the other tab writes when its user moves the mouse
    localStorage.setItem(getActivityStorageKey("u1"), String(clock));
    clock += 25 * MINUTE;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(onInactive).not.toHaveBeenCalled();

    // another user's activity doesn't count
    localStorage.setItem(getActivityStorageKey("u2"), String(clock));
    clock += 10 * MINUTE;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(onInactive).toHaveBeenCalledTimes(1);
    watch.stop();
  });

  it("ignores an activity time in the future", async () => {
    const onInactive = vi.fn(() => true);
    const watch = watchInactivity({ getUserId: () => "u1", onInactive, now });
    // left by a clock that was ahead and then corrected
    const key = getActivityStorageKey("u1");
    localStorage.setItem(key, String(clock + 600 * MINUTE));

    clock += 31 * MINUTE;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(onInactive).toHaveBeenCalledTimes(1);

    // and real activity replaces it
    const other = watchInactivity({ getUserId: () => "u1", onInactive, now });
    expect(localStorage.getItem(key)).toBe(String(clock));
    other.stop();
    watch.stop();
  });

  it("shares this tab's activity with the user's other tabs", () => {
    const watch = watchInactivity({
      getUserId: () => "u1",
      onInactive: () => true,
      now,
    });
    clock += 10 * MINUTE;
    pointerMove();
    expect(localStorage.getItem(getActivityStorageKey("u1"))).toBe(
      String(clock),
    );
    watch.stop();
  });

  it("keeps watching when the disconnection is postponed (unsaved changes)", async () => {
    const onInactive = vi
      .fn<() => boolean>()
      .mockReturnValueOnce(false)
      .mockReturnValue(true);
    const watch = watchInactivity({ getUserId: () => "u1", onInactive, now });

    clock += 31 * MINUTE;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(onInactive).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(onInactive).toHaveBeenCalledTimes(2);
    watch.stop();
  });

  it("follows Date.now, so the wait can be simulated from the console", async () => {
    const onInactive = vi.fn(() => true);
    const watch = watchInactivity({ getUserId: () => "u1", onInactive });
    const realNow = Date.now;
    Date.now = () => realNow() + 31 * MINUTE;
    try {
      await vi.advanceTimersByTimeAsync(30_000);
      expect(onInactive).toHaveBeenCalledTimes(1);
    } finally {
      Date.now = realNow;
      watch.stop();
    }
  });

  it("stops listening once stopped", async () => {
    const onInactive = vi.fn(() => true);
    const watch = watchInactivity({ getUserId: () => "u1", onInactive, now });
    watch.stop();
    clock += 60 * MINUTE;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(onInactive).not.toHaveBeenCalled();
  });
});
