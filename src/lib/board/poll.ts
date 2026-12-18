export const POLL_INTERVAL = 15_000;
export const PROBE_TIMEOUT = 5_000;
export interface PollState {
  revision: number;
  refreshedAt: number;
  lastDataAt: number;
  offline: boolean;
}
export const initialPollState = (revision: number, now: number): PollState => ({ revision, refreshedAt: now, lastDataAt: now, offline: false });
export function probeResult(state: PollState, revision: number | null, now: number, force = false, busy = false): { state: PollState; refresh: boolean; reconnected: boolean } {
  if (revision === null) return { state: { ...state, offline: true }, refresh: false, reconnected: false };
  const refresh = !busy && (force || state.offline || revision !== state.revision || now - state.refreshedAt >= 60_000);
  return { state: { ...state, revision, offline: false, refreshedAt: refresh ? now : state.refreshedAt }, refresh, reconnected: state.offline };
}
export async function pollBoard(state: PollState, context: { visible: boolean; busy: boolean; force?: boolean }, deps: { probe: () => Promise<number>; now: () => number }): Promise<ReturnType<typeof probeResult> | null> {
  // Drafts pause automatic refresh, never connection detection.
  if (!context.visible) return null;
  try { return probeResult(state, await deps.probe(), deps.now(), context.force, context.busy); }
  catch { return probeResult(state, null, deps.now()); }
}
export async function fetchRevision(url: string): Promise<number> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), PROBE_TIMEOUT);
  try {
    const response = await fetch(url, { cache: 'no-store', signal: controller.signal, redirect: 'error' });
    if (!response.ok) throw new Error('probe failed');
    const body: unknown = await response.json();
    if (body === null || typeof body !== 'object' || !('revision' in body) || !Number.isSafeInteger(body.revision) || Number(body.revision) < 0) throw new Error('invalid revision');
    return Number(body.revision);
  } finally { clearTimeout(timeout); }
}
