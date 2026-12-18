import type { CallConflict, CallConflictReason } from '@/lib/calls/types';
import { matchesOnDay, type BoardData, type BoardMatch } from './model';

export interface CallEntry {
  matchId: string;
  kind: 'call' | 'move';
  courtNo: number | null;
  originalCourtNo: number | null;
}
interface Swap { moveId: string; partnerId: string; partnerCourt: number; moveCourt: number }
export interface CallModeState {
  active: boolean;
  entries: CallEntry[];
  picking: string | null;
  swapAsk: string | null;
  swaps: Swap[];
  firstCourt: number | null;
  serverConflicts: CallConflict[];
}
export const emptyCallMode: CallModeState = {
  active: false, entries: [], picking: null, swapAsk: null, swaps: [], firstCourt: null, serverConflicts: [],
};
export type CallModeAction =
  | { type: 'enter'; source: 'batch' | 'match' | 'court'; matchId?: string; courtNo?: number; day: string }
  | { type: 'leave' | 'cancel-pick' | 'confirm-swap' | 'cancel-swap' | 'recheck' }
  | { type: 'toggle' | 'remove' | 'pick'; matchId: string }
  | { type: 'toggle-round'; matchIds: string[] }
  | { type: 'court'; courtNo: number; day: string }
  | { type: 'conflicts'; conflicts: CallConflict[] };

export function canAddMatch(match: BoardMatch): boolean {
  return match.boardStatus === 'no' && match.status === 'pending' && match.teamAId !== null && match.teamBId !== null;
}
function nextAtCourt(data: BoardData, day: string, courtNo: number) {
  return matchesOnDay(data, day).filter((m) => m.boardStatus === 'no' && m.court === courtNo)
    .sort((a, b) => (a.scheduledAt ?? 'z').localeCompare(b.scheduledAt ?? 'z') || (a.matchNo ?? 0) - (b.matchNo ?? 0))[0];
}
function add(state: CallModeState, match: BoardMatch, force = false, data?: BoardData): CallModeState {
  if (state.entries.some((e) => e.matchId === match.id) || (!force && !canAddMatch(match))) return state;
  const court = state.firstCourt ?? match.court;
  return { ...state, firstCourt: null, entries: [...state.entries, {
    matchId: match.id, kind: 'call', originalCourtNo: match.court,
    courtNo: state.entries.some((e) => e.courtNo === court) || data?.courts.some((c) => c.courtNo === court && c.disabled) ? null : court,
  }] };
}
function remove(state: CallModeState, matchId: string): CallModeState {
  let entries = state.entries;
  const undone = new Set<string>();
  // Undo dependent exchanges newest first; removing either half never leaves a ghost move.
  const affected = new Set([matchId]);
  for (const swap of [...state.swaps].reverse()) {
    if (!affected.has(swap.moveId) && !affected.has(swap.partnerId)) continue;
    undone.add(swap.moveId); affected.add(swap.moveId); affected.add(swap.partnerId);
    entries = entries.filter((e) => e.matchId !== swap.moveId).map((e) => {
      if (e.matchId === swap.partnerId) return { ...e, courtNo: swap.partnerCourt };
      if (e.courtNo === swap.partnerCourt || e.courtNo === swap.moveCourt) return { ...e, courtNo: null };
      return e;
    });
  }
  return { ...state, entries: entries.filter((e) => e.matchId !== matchId), swaps: state.swaps.filter((s) => !undone.has(s.moveId)), picking: null, swapAsk: null };
}
export function callModeReducer(state: CallModeState, action: CallModeAction, data: BoardData): CallModeState {
  if (action.type === 'leave') return emptyCallMode;
  if (action.type === 'conflicts') return { ...state, serverConflicts: action.conflicts };
  if (action.type === 'recheck') return { ...state, serverConflicts: [] };
  if (action.type === 'enter') {
    let next: CallModeState = { ...emptyCallMode, active: true };
    if (action.source === 'batch') return next;
    if (action.source === 'court' && !courtTiles(data, next).find((c) => c.courtNo === action.courtNo && c.status === 'gy' && !c.disabled)) return state;
    const match = action.source === 'match' ? data.matches.find((m) => m.id === action.matchId && m.boardStatus === 'no') : nextAtCourt(data, action.day, action.courtNo!);
    if (match) next = add(next, match, true, data);
    else if (action.source === 'court') next.firstCourt = action.courtNo!;
    return next;
  }
  if (!state.active) return state;
  const next: CallModeState = { ...state, serverConflicts: [] };
  switch (action.type) {
    case 'toggle': {
      if (state.entries.some((e) => e.matchId === action.matchId)) return remove(next, action.matchId);
      const match = data.matches.find((m) => m.id === action.matchId);
      return match ? add(next, match, false, data) : state;
    }
    case 'remove': return remove(next, action.matchId);
    case 'toggle-round': {
      const candidates = data.matches.filter((m) => action.matchIds.includes(m.id) && canSelectMatch(data, state, m));
      const all = candidates.every((m) => state.entries.some((e) => e.matchId === m.id));
      return candidates.reduce((s, m) => all ? remove(s, m.id) : add(s, m, false, data), next);
    }
    case 'pick': return { ...state, picking: state.picking === action.matchId ? null : state.entries.find((e) => e.matchId === action.matchId)?.matchId ?? null, swapAsk: null };
    case 'cancel-pick': return { ...state, picking: null, swapAsk: null };
    case 'cancel-swap': return { ...state, swapAsk: null };
    case 'court': {
      const tile = courtTiles(data, state).find((c) => c.courtNo === action.courtNo);
      if (!tile || tile.disabled || tile.status === 'lv') return state;
      const source = state.entries.find((e) => e.matchId === state.picking);
      if (!source) {
        if (tile.status !== 'gy') return state;
        const match = nextAtCourt(data, action.day, action.courtNo);
        return match ? add(next, match, false, data) : state;
      }
      const other = state.entries.find((e) => e.courtNo === action.courtNo && e.matchId !== source.matchId);
      if (other) return { ...next, picking: null, entries: state.entries.map((e) => e === source ? { ...e, courtNo: action.courtNo } : e === other ? { ...e, courtNo: source.courtNo } : e) };
      if (tile.status === 'wt') return source.courtNo === null ? state : { ...next, swapAsk: tile.match!.id };
      return { ...next, picking: null, entries: state.entries.map((e) => e === source ? { ...e, courtNo: action.courtNo } : e) };
    }
    case 'confirm-swap': {
      const source = state.entries.find((e) => e.matchId === state.picking);
      const target = data.matches.find((m) => m.id === state.swapAsk && m.boardStatus === 'wt' && m.status === 'pending');
      if (!source || source.courtNo === null || !target || target.court === null || state.entries.some((e) => e.matchId === target.id)) return state;
      return { ...next, picking: null, swapAsk: null,
        swaps: [...state.swaps, { moveId: target.id, partnerId: source.matchId, partnerCourt: source.courtNo, moveCourt: target.court }],
        entries: [...state.entries.map((e) => e === source ? { ...e, courtNo: target.court } : e), { matchId: target.id, kind: 'move', originalCourtNo: target.court, courtNo: source.courtNo }],
      };
    }
  }
}
export type CallSort = 'court' | 'match' | 'group';
const CALL_SORT_KEY = 'board.callSort';
export function readCallSort(): CallSort {
  try {
    const value = localStorage.getItem(CALL_SORT_KEY);
    return value === 'match' || value === 'group' ? value : 'court';
  } catch { return 'court'; }
}
export function writeCallSort(mode: CallSort): void {
  try { localStorage.setItem(CALL_SORT_KEY, mode); } catch { /* Device storage is optional. */ }
}
/** groupOrder is the Board schedule's flattened match order, before filtering divisions. */
export function sortedCallEntries(state: CallModeState, mode: CallSort = 'court', groupOrder: readonly Pick<BoardMatch, 'id' | 'divisionId' | 'matchNo'>[] = []): CallEntry[] {
  const matches = new Map(groupOrder.map((match) => [match.id, match]));
  const divisions = [...new Set(groupOrder.map((match) => match.divisionId))];
  return [...state.entries].sort((a, b) => {
    if (mode === 'court') return (a.courtNo ?? -1) - (b.courtNo ?? -1);
    const left = matches.get(a.matchId), right = matches.get(b.matchId);
    if (mode === 'group') {
      const rank = (match: typeof left) => match ? divisions.indexOf(match.divisionId) : divisions.length;
      const difference = rank(left) - rank(right);
      if (difference) return difference;
    }
    return (left?.matchNo ?? Infinity) - (right?.matchNo ?? Infinity);
  });
}
/** Preview follows the same leaving-set and calls-only team checks as S1 SQL. */
export function preflightCalls(data: BoardData, state: CallModeState): CallConflict[] {
  const leaving = new Set(state.entries.filter((e) => e.kind === 'move' && e.courtNo !== data.matches.find((m) => m.id === e.matchId)?.court).map((e) => e.matchId));
  const calls = new Set(state.entries.filter((e) => e.kind === 'call').map((e) => e.matchId));
  const local = state.entries.flatMap((entry): CallConflict[] => {
    const match = data.matches.find((m) => m.id === entry.matchId);
    const reasons: CallConflictReason[] = [];
    if (!match) reasons.push(entry.kind === 'move' ? 'not_called' : 'not_pending');
    else if (entry.kind === 'move' && (match.boardStatus !== 'wt' || match.status !== 'pending')) reasons.push('not_called');
    else {
      if (entry.kind === 'move' && entry.courtNo === match.court) return [];
      if (entry.kind === 'call') {
        if (match.status !== 'pending') reasons.push('not_pending');
        if (!match.teamAId || !match.teamBId) reasons.push('teams_not_ready');
        if (!data.published) reasons.push('not_published');
        if (match.boardStatus === 'wt') reasons.push('already_called');
        const teams = [match.teamAId, match.teamBId].filter((id) => id !== null);
        if (data.matches.some((m) => m.id !== match.id && (m.boardStatus === 'lv' || m.boardStatus === 'wt' || calls.has(m.id)) && [m.teamAId, m.teamBId].some((id) => id !== null && teams.includes(id)))) reasons.push('team_busy');
      }
      if (entry.courtNo !== null) {
        if (!match.allowedCourts.includes(entry.courtNo)) reasons.push('court_not_allocated');
        if (!data.courts.some((c) => c.courtNo === entry.courtNo && !c.disabled)) reasons.push('court_unavailable');
        if (data.matches.some((m) => m.id !== match.id && m.court === entry.courtNo && (m.boardStatus === 'lv' || (m.boardStatus === 'wt' && !leaving.has(m.id)))) || state.entries.some((e) => e.matchId !== entry.matchId && e.courtNo === entry.courtNo)) reasons.push('court_busy');
      }
    }
    return reasons.length ? [{ matchId: entry.matchId, courtNo: entry.courtNo ?? 0, kind: entry.kind, reasons }] : [];
  });
  return [...local, ...state.serverConflicts.filter((c) => state.entries.some((e) => e.matchId === c.matchId && e.kind === c.kind))];
}
/** Keep current court occupancy hints, but include teams reserved by other draft calls. */
export function scheduleCallReasons(data: BoardData, state: CallModeState, match: BoardMatch): CallConflictReason[] {
  const selected = state.entries.find((e) => e.matchId === match.id);
  if (selected || match.boardStatus !== 'no') {
    return preflightCalls(data, state).filter((c) => c.matchId === match.id && c.kind === selected?.kind).flatMap((c) => c.reasons);
  }
  const entry: CallEntry = { matchId: match.id, kind: 'call', courtNo: match.court, originalCourtNo: match.court };
  const current = preflightCalls(data, { ...state, entries: [entry] }).flatMap((c) => c.reasons);
  const draft = preflightCalls(data, { ...state, entries: [...state.entries, { ...entry, courtNo: null }] });
  if (!current.includes('team_busy') && draft.some((c) => c.matchId === match.id && c.reasons.includes('team_busy'))) current.push('team_busy');
  return current;
}
export function canSelectMatch(data: BoardData, state: CallModeState, match: BoardMatch): boolean {
  if (state.entries.some((e) => e.matchId === match.id && e.kind === 'call')) return true;
  if (!canAddMatch(match)) return false;
  const preview = preflightCalls(data, { ...state, entries: [...state.entries, { matchId: match.id, kind: 'call', courtNo: null, originalCourtNo: match.court }] });
  return !preview.some((c) => c.matchId === match.id && c.reasons.includes('team_busy'));
}
export function scheduleCourt(state: CallModeState, match: BoardMatch): number | null {
  return state.active ? state.entries.find((e) => e.matchId === match.id)?.courtNo ?? match.court : match.court;
}
export function courtTiles(data: BoardData, state: CallModeState) {
  return [...data.courts].sort((a, b) => a.courtNo - b.courtNo).map((court) => {
    // A move in this batch is shown as a reserved preview, like a new call.
    const moving = (m: BoardMatch) => state.entries.some((e) => e.kind === 'move' && e.matchId === m.id);
    const match = data.matches.find((m) => m.court === court.courtNo && m.boardStatus === 'lv') ?? data.matches.find((m) => m.court === court.courtNo && m.boardStatus === 'wt' && !moving(m)) ?? null;
    const reserved = state.entries.find((e) => e.courtNo === court.courtNo);
    return { ...court, match, reserved, status: match?.boardStatus ?? 'gy', pickable: !court.disabled && match?.boardStatus !== 'lv', dim: court.disabled || match?.boardStatus === 'lv' };
  });
}
export interface CallsPayload { calls: { match_id: string; court_no: number }[]; moves: { match_id: string; court_no: number }[] }
export function callsPayload(state: CallModeState): CallsPayload | null {
  if (!state.active || !state.entries.length || state.entries.length > 64 || state.entries.some((e) => e.courtNo === null) || new Set(state.entries.map((e) => e.matchId)).size !== state.entries.length || new Set(state.entries.map((e) => e.courtNo)).size !== state.entries.length) return null;
  const rows = (kind: CallEntry['kind']) => state.entries.filter((e) => e.kind === kind).map((e) => ({ match_id: e.matchId, court_no: e.courtNo! }));
  return { calls: rows('call'), moves: rows('move') };
}
export function callSubmit(data: BoardData, state: CallModeState, offline = false) {
  const n = state.entries.filter((e) => e.kind === 'call').length;
  const m = state.entries.length - n;
  return { label: m ? `確定（叫場 ${n} 場・換場地 ${m} 場）` : n ? `叫場（${n} 場）` : '叫場', enabled: !offline && callsPayload(state) !== null && preflightCalls(data, state).length === 0 };
}
export function conflictText(data: BoardData, matchId: string, reasons: CallConflictReason[], courtNo?: number | null): string {
  const match = data.matches.find((m) => m.id === matchId);
  if (reasons.includes('team_busy') && match) {
    const busy = data.matches.find((m) => m.id !== match.id && (m.boardStatus === 'lv' || m.boardStatus === 'wt') && [m.teamAId, m.teamBId].some((id) => id !== null && [match.teamAId, match.teamBId].includes(id)));
    if (busy?.court) return `還在場地 ${busy.court}`;
  }
  if (reasons.includes('court_busy') && (courtNo ?? match?.court)) return `場地 ${courtNo ?? match?.court} 未空`;
  return '';
}
