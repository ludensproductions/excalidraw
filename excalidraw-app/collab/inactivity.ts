// RD-678: a participant with no activity for 30 minutes is disconnected from
// the live collaboration.
//
// Time is measured with timestamps, never with a single long timer: browsers
// slow timers down in background tabs, so a 30-minute setTimeout could fire
// much later. A short interval only decides *when* to look at the clock.
//
// The last activity is shared between the tabs of the same user through
// localStorage, so working in one tab keeps the user's other tabs connected.
//
// Moving the mouse counts as activity: read-only participants often only
// look around the board (RD-678).

export const INACTIVITY_DISCONNECT_MS = 30 * 60 * 1000;
export const INACTIVITY_CHECK_INTERVAL_MS = 30 * 1000;
// writing to localStorage on every pointermove is wasteful; a few seconds of
// precision is plenty against a 30-minute limit
export const ACTIVITY_SHARE_THROTTLE_MS = 5 * 1000;

export const ACTIVITY_EVENTS = [
  "pointermove",
  "pointerdown",
  "keydown",
  "wheel",
  "touchstart",
] as const;

const STORAGE_KEY_PREFIX = "excalidraw-collab-last-activity";

export const getActivityStorageKey = (userId: string | null | undefined) =>
  `${STORAGE_KEY_PREFIX}:${userId || "anonymous"}`;

export const readSharedActivity = (userId: string | null | undefined) => {
  try {
    const value = Number(
      window.localStorage.getItem(getActivityStorageKey(userId)),
    );
    return Number.isFinite(value) ? value : 0;
  } catch {
    return 0;
  }
};

export const writeSharedActivity = (
  userId: string | null | undefined,
  timestamp: number,
) => {
  try {
    // always overwrites: tabs share the clock, so a later time left there can
    // only come from a clock that was ahead
    window.localStorage.setItem(
      getActivityStorageKey(userId),
      String(timestamp),
    );
  } catch {
    // storage full or blocked: this tab still tracks its own activity
  }
};

export const isInactive = (
  lastActivity: number,
  now: number,
  limit = INACTIVITY_DISCONNECT_MS,
) => now - lastActivity >= limit;

export type InactivityWatch = {
  /** latest activity of this user, in this tab or another one */
  getLastActivity: () => number;
  isInactive: () => boolean;
  stop: () => void;
};

/**
 * Calls `onInactive` once the user has had no activity in any of their tabs
 * for `limit` ms. `onInactive` returns whether the user was disconnected;
 * when it returns false (e.g. a save is still pending) the watch keeps going
 * and tries again on the next check.
 */
export const watchInactivity = (opts: {
  getUserId: () => string | null | undefined;
  onInactive: () => Promise<boolean> | boolean;
  limit?: number;
  checkInterval?: number;
  now?: () => number;
}): InactivityWatch => {
  // read Date.now on every call (not a saved reference), so moving the clock
  // forward from the console simulates the 30 minutes in a manual test
  const now = opts.now ?? (() => Date.now());
  const limit = opts.limit ?? INACTIVITY_DISCONNECT_MS;
  // joining the room counts as activity
  let localActivity = now();
  let lastShared = 0;
  let checking = false;
  let stopped = false;

  const share = (timestamp: number) => {
    if (timestamp - lastShared >= ACTIVITY_SHARE_THROTTLE_MS) {
      lastShared = timestamp;
      writeSharedActivity(opts.getUserId(), timestamp);
    }
  };

  const getLastActivity = () => {
    const shared = readSharedActivity(opts.getUserId());
    // a time in the future (the computer's clock was corrected) would keep
    // the user connected until the clock catches up
    return shared > now() ? localActivity : Math.max(localActivity, shared);
  };

  const onActivity = () => {
    localActivity = now();
    share(localActivity);
  };

  const check = async () => {
    if (stopped || checking || !isInactive(getLastActivity(), now(), limit)) {
      return;
    }
    checking = true;
    try {
      const disconnected = await opts.onInactive();
      if (disconnected) {
        stop();
      }
    } finally {
      checking = false;
    }
  };

  const onVisibilityChange = () => {
    // a tab coming back from the background checks right away instead of
    // waiting for its (possibly throttled) interval
    if (!document.hidden) {
      void check();
    }
  };

  const stop = () => {
    stopped = true;
    window.clearInterval(intervalId);
    for (const event of ACTIVITY_EVENTS) {
      document.removeEventListener(event, onActivity, true);
    }
    document.removeEventListener("visibilitychange", onVisibilityChange);
  };

  for (const event of ACTIVITY_EVENTS) {
    document.addEventListener(event, onActivity, {
      capture: true,
      passive: true,
    });
  }
  document.addEventListener("visibilitychange", onVisibilityChange);
  const intervalId = window.setInterval(
    () => void check(),
    opts.checkInterval ?? INACTIVITY_CHECK_INTERVAL_MS,
  );
  share(localActivity);

  return {
    getLastActivity,
    isInactive: () => isInactive(getLastActivity(), now(), limit),
    stop,
  };
};
