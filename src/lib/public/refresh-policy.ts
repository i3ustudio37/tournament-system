export const REFRESH_DEBOUNCE_MS = 400;
export const LIVE_BACKUP_POLL_MS = 180_000;
export const OFFLINE_POLL_MS = 15_000;
export const IDLE_CHECK_POLL_MS = 180_000;
export const INACTIVITY_PAUSE_MS = 1_800_000;

export type RefreshLink = 'connecting' | 'live' | 'offline';

interface PollState {
  active: boolean;
  link: RefreshLink;
  httpOffline: boolean;
}

export function pollIntervalMs({ active, link, httpOffline }: PollState): number | null {
  const degraded = link !== 'live' || httpOffline;
  if (active) return degraded ? OFFLINE_POLL_MS : LIVE_BACKUP_POLL_MS;
  return degraded ? IDLE_CHECK_POLL_MS : null;
}

export function publicBoardActive({ playingCount, complete }: {
  playingCount: number;
  complete: boolean;
}): boolean {
  return !complete && playingCount > 0;
}

export function createRefreshController({
  isVisible,
  isChecking,
  onRefresh,
  onPausedChange,
  now = Date.now,
}: {
  isVisible: () => boolean;
  isChecking: () => boolean;
  onRefresh: () => void;
  onPausedChange: (paused: boolean) => void;
  now?: () => number;
}) {
  let lastActivity = now();
  let paused = false;
  let period: number | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let pollTimer: ReturnType<typeof setTimeout> | undefined;
  let pending: ReturnType<typeof setTimeout> | undefined;

  function clearScheduledWork() {
    clearTimeout(idleTimer);
    clearTimeout(pollTimer);
    clearTimeout(pending);
    pending = undefined;
  }

  function checkIdle(): boolean {
    if (!paused && isVisible() && now() - lastActivity >= INACTIVITY_PAUSE_MS) {
      paused = true;
      clearScheduledWork();
      onPausedChange(true);
    }
    return paused;
  }

  function scheduleIdleCheck() {
    clearTimeout(idleTimer);
    if (!isVisible() || paused) return;
    idleTimer = setTimeout(() => {
      if (!checkIdle()) scheduleIdleCheck();
    }, Math.max(0, lastActivity + INACTIVITY_PAUSE_MS - now()));
  }

  function requestRefresh() {
    if (!isVisible() || checkIdle() || pending !== undefined || isChecking()) return;
    pending = setTimeout(() => {
      pending = undefined;
      if (isVisible() && !checkIdle() && !isChecking()) onRefresh();
    }, REFRESH_DEBOUNCE_MS);
  }

  function schedulePoll() {
    clearTimeout(pollTimer);
    if (period === null || !isVisible() || paused) return;
    pollTimer = setTimeout(() => {
      requestRefresh();
      schedulePoll();
    }, period);
  }

  function recordActivity() {
    if (paused || !isVisible()) return;
    lastActivity = now();
    scheduleIdleCheck();
  }

  function resume() {
    if (!isVisible()) return;
    if (paused) {
      paused = false;
      onPausedChange(false);
    }
    recordActivity();
    schedulePoll();
    requestRefresh();
  }

  scheduleIdleCheck();

  return {
    configure(state: PollState) {
      const nextPeriod = pollIntervalMs(state);
      if (nextPeriod === period) return;
      period = nextPeriod;
      schedulePoll();
    },
    requestRefresh,
    recordActivity,
    isPaused: () => paused,
    resume,
    visibilityChanged() {
      if (isVisible()) resume();
      else clearScheduledWork();
    },
    dispose: clearScheduledWork,
  };
}
