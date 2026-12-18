import { describe, expect, it } from 'vitest';
import { boardFixture, boardStates } from '@/app/style-check/board/fixture';
import type { BoardData, BoardMatch } from './model';
import { scheduleCallReasons, canSelectMatch, callModeReducer, emptyCallMode, sortedCallEntries, preflightCalls, callSubmit, callsPayload, courtTiles, scheduleCourt, type CallModeState, type CallModeAction } from './call-mode';
const data = boardFixture(16);
const day = '2026-11-12';
const match = (team: string) => data.matches.find((m) => m.teamA === team && m.boardStatus === 'no')!;
const a = match('雷霆隊'), b = match('青峰隊'), c = match('天鷹隊');
const called = data.matches.find((m) => m.boardStatus === 'wt')!;
const step = (s: CallModeState, action: CallModeAction, model = data) => callModeReducer(s, action, model);
const batch = () => step(emptyCallMode, { type: 'enter', source: 'batch', day });
const enter = (m: BoardMatch, model = data) => step(emptyCallMode, { type: 'enter', source: 'match', matchId: m.id, day }, model);
const add = (s: CallModeState, m: BoardMatch, model = data) => step(s, { type: 'toggle', matchId: m.id }, model);
const move = (s: CallModeState, m: BoardMatch, courtNo: number, model = data) => step(step(s, { type: 'pick', matchId: m.id }, model), { type: 'court', courtNo, day }, model);
const swap = () => step(move(enter(c), c, 3), { type: 'confirm-swap' });
const reasons = (model: BoardData, state: CallModeState) => preflightCalls(model, state).flatMap((c) => c.reasons);

describe('S2-2 call mode', () => {
  it('entry 1: empty court brings in its earliest unarranged match', () => {
    const later = { ...a, id: 'later', scheduledAt: '2026-11-12T11:50:00+08:00' };
    const s = step(emptyCallMode, { type: 'enter', source: 'court', courtNo: 4, day }, { ...data, matches: [later, ...data.matches] });
    expect(s.entries).toEqual([{ matchId: a.id, courtNo: 4, kind: 'call', originalCourtNo: 4 }]);
  });
  it('entry 1 without a planned match: first addition defaults to the clicked court only once', () => {
    let s = step(emptyCallMode, { type: 'enter', source: 'court', courtNo: 11, day });
    expect(s.entries).toEqual([]);
    s = add(s, a); s = add(s, b);
    expect(s.entries.map((e) => e.courtNo)).toEqual([11, 6]);
  });
  it('entry 2: unarranged match brings in its own planned court', () => {
    expect(enter(b).entries[0]).toMatchObject({ matchId: b.id, courtNo: 6 });
  });
  it('entry 3: batch button always enters with an empty list', () => {
    expect(batch()).toMatchObject({ active: true, entries: [] });
  });
  it('entry default: conflicts and occupied planned court are kept, never silently reassigned', () => {
    const busy = { ...a, court: 1, teamAId: data.matches.find((m) => m.boardStatus === 'lv')!.teamAId };
    const model = { ...data, matches: data.matches.map((m) => m.id === a.id ? busy : m) };
    const s = enter(busy, model);
    expect(s.entries[0].courtNo).toBe(1);
    expect(reasons(model, s)).toEqual(expect.arrayContaining(['court_busy', 'team_busy']));
    expect(callSubmit(model, s).enabled).toBe(false);
  });
  it('checking adds; unchecking removes; X removes the same selected row', () => {
    const s = add(batch(), a);
    expect(s.entries.map((e) => e.matchId)).toEqual([a.id]);
    expect(add(s, a).entries).toEqual([]);
    expect(step(s, { type: 'remove', matchId: a.id }).entries).toEqual([]);
  });
  it('round select all acts only on supplied visible rows, retaining other divisions', () => {
    const school = match('雲泉國小');
    const s = add(batch(), school);
    const selected = step(s, { type: 'toggle-round', matchIds: [a.id, b.id] });
    expect(selected.entries.map((e) => e.matchId)).toEqual([school.id, a.id, b.id]);
    expect(step(selected, { type: 'toggle-round', matchIds: [a.id, b.id] }).entries.map((e) => e.matchId)).toEqual([school.id]);
  });
  it('round select all excludes finished, playing and undetermined teams', () => {
    const unknown = { ...b, teamBId: null };
    const model = { ...data, matches: data.matches.map((m) => m.id === b.id ? unknown : m) };
    expect(step(batch(), { type: 'toggle-round', matchIds: model.matches.map((m) => m.id) }, model).entries.some((e) => e.matchId === b.id)).toBe(false);
    expect(add(batch(), data.matches.find((m) => m.boardStatus === 'lv')!).entries).toHaveLength(0);
  });
  it('duplicate planned court becomes choose-court; unassigned rows sort first then court number', () => {
    const school = { ...match('雲泉國小'), court: 4 };
    const model = { ...data, matches: data.matches.map((m) => m.id === school.id ? school : m) };
    const s = add(add(enter(b), a), school, model);
    expect(sortedCallEntries(s).map((e) => e.courtNo)).toEqual([null, 4, 6]);
    expect(callSubmit(model, s).enabled).toBe(false);
  });
  it('disabled and playing court squares cannot be selected; playing dims on entry', () => {
    const model = { ...data, courts: data.courts.map((c) => ({ ...c, disabled: c.courtNo === 11 })) };
    for (const courtNo of [1, 11]) {
      const s = step(enter(a), { type: 'pick', matchId: a.id }, model);
      expect(step(s, { type: 'court', courtNo, day }, model)).toBe(s);
      expect(courtTiles(model, s).find((c) => c.courtNo === courtNo)).toMatchObject({ pickable: false, dim: true });
    }
  });
  it('pick step toggles and outside cancel clears the highlighted row', () => {
    const s = step(enter(a), { type: 'pick', matchId: a.id });
    expect(s.picking).toBe(a.id);
    expect(step(s, { type: 'pick', matchId: a.id }).picking).toBeNull();
    expect(step(s, { type: 'cancel-pick' }).picking).toBeNull();
  });
  it('move to an empty court retains original N; schedule follows live then restores on leave', () => {
    const s = move(enter(a), a, 12);
    expect(s.entries[0]).toMatchObject({ courtNo: 12, originalCourtNo: 4 });
    expect(scheduleCourt(s, a)).toBe(12);
    expect(scheduleCourt(step(s, { type: 'leave' }), a)).toBe(4);
    expect(data.matches.find((m) => m.id === a.id)?.court).toBe(4);
  });
  it('list-to-list exchange swaps both placements without duplicating courts', () => {
    const s = move(add(enter(a), b), a, 6);
    expect(s.entries.map((e) => e.courtNo)).toEqual([6, 4]);
    expect(callSubmit(data, s).enabled).toBe(true);
  });
  it('called match exchange asks first, cancel does not change either assignment', () => {
    const s = move(enter(c), c, 3);
    expect(s.swapAsk).toBe(called.id);
    expect(s.entries).toHaveLength(1);
    expect(s.entries[0].courtNo).toBe(9);
    expect(step(s, { type: 'cancel-swap' }).swapAsk).toBeNull();
  });
  it('called exchange confirms atomically; its X cancels the exchange and restores both courts', () => {
    const s = swap();
    expect(s.entries).toEqual(expect.arrayContaining([expect.objectContaining({ matchId: c.id, courtNo: 3 }), expect.objectContaining({ matchId: called.id, kind: 'move', courtNo: 9 })]));
    expect(preflightCalls(data, s)).toEqual([]);
    expect(courtTiles(data, s).find((c) => c.courtNo === 3)?.status).toBe('gy');
    expect(courtTiles(data, s).find((c) => c.courtNo === 9)?.status).toBe('gy');
    const undone = step(s, { type: 'remove', matchId: called.id });
    expect(undone.entries).toEqual([{ matchId: c.id, kind: 'call', courtNo: 9, originalCourtNo: 9 }]);
    expect(scheduleCourt(undone, called)).toBe(3);
    expect(step(s, { type: 'remove', matchId: c.id }).entries).toEqual([]);
  });
  it('rechecks a mixed call and move against current occupants before it can submit', () => {
    const active = data.matches.find((m) => m.boardStatus === 'lv')!;
    const locked: BoardData = {
      ...data,
      matches: data.matches.map((m) => m.id === c.id ? { ...m, teamAId: active.teamAId } : m),
      courts: data.courts.map((court) => court.courtNo === 9 ? { ...court, disabled: true } : court),
    };
    const state = swap();
    expect(preflightCalls(locked, state)).toEqual([
      { kind: 'call', matchId: c.id, courtNo: 3, reasons: ['team_busy'] },
      { kind: 'move', matchId: called.id, courtNo: 9, reasons: ['court_unavailable'] },
    ]);
    expect(callSubmit(locked, state).enabled).toBe(false);
  });
  it('direct empty-court tap inside mode adds its planned match; no match does nothing', () => {
    const s = step(batch(), { type: 'court', courtNo: 4, day });
    expect(s.entries[0].matchId).toBe(a.id);
    expect(step(s, { type: 'court', courtNo: 11, day })).toBe(s);
  });
  it('court conflicts: playing, stationary called, duplicate targets and foreign allocation disable submit', () => {
    for (const courtNo of [1, 3]) {
      const s = { ...enter(a), entries: [{ ...enter(a).entries[0], courtNo }] };
      expect(reasons(data, s)).toContain('court_busy');
      expect(callSubmit(data, s).enabled).toBe(false);
    }
    const same = { ...add(enter(a), b), entries: [enter(a).entries[0], { ...enter(b).entries[0], courtNo: 4 }] };
    expect(callsPayload(same)).toBeNull();
    const model = { ...data, matches: data.matches.map((m) => m.id === a.id ? { ...m, allowedCourts: [6] } : m) };
    expect(reasons(model, enter(a))).toContain('court_not_allocated');
    expect(callSubmit(model, enter(a)).enabled).toBe(false);
  });
  it('team conflicts: playing, called and same-batch teams all block calls, including departing moves', () => {
    for (const busy of [data.matches.find((m) => m.boardStatus === 'lv')!, called, b]) {
      const model = { ...data, matches: data.matches.map((m) => m.id === a.id ? { ...m, teamAId: busy.teamAId } : m) };
      const s = busy === b ? add(enter(a), b) : enter(a);
      expect(reasons(model, s)).toContain('team_busy');
      expect(callSubmit(model, s).enabled).toBe(false);
    }
    const model = { ...data, matches: data.matches.map((m) => m.id === c.id ? { ...m, teamAId: called.teamAId } : m) };
    expect(reasons(model, swap())).toContain('team_busy');
  });
  it('publication, unready teams, missing match, stale calls/moves and disabled target are preflighted', () => {
    expect(reasons({ ...data, published: false }, enter(a))).toContain('not_published');
    expect(reasons({ ...data, matches: [{ ...a, teamAId: null }] }, enter(a))).toContain('teams_not_ready');
    expect(reasons({ ...data, matches: [] }, enter(a))).toContain('not_pending');
    expect(reasons({ ...data, matches: data.matches.map((m) => m.id === a.id ? { ...m, boardStatus: 'wt' as const } : m) }, enter(a))).toContain('already_called');
    expect(reasons({ ...data, matches: data.matches.map((m) => m.id === called.id ? { ...m, boardStatus: 'lv' as const, status: 'playing' as const } : m) }, swap())).toContain('not_called');
    expect(reasons({ ...data, courts: data.courts.map((c) => ({ ...c, disabled: c.courtNo === 4 })) }, enter(a))).toContain('court_unavailable');
  });
  it('button N/M labels, empty list and offline state match canvas', () => {
    expect(callSubmit(data, batch())).toEqual({ label: '叫場', enabled: false });
    expect(callSubmit(data, enter(a))).toEqual({ label: '叫場（1 場）', enabled: true });
    expect(callSubmit(data, swap())).toEqual({ label: '確定（叫場 1 場・換場地 1 場）', enabled: true });
    expect(callSubmit(data, swap(), true).enabled).toBe(false);
  });
  it('offline retains the call list, blocks submit and rechecks current data on recovery', () => {
    const state = enter(a);
    const before = structuredClone(state.entries);
    expect(callSubmit(data, state, true).enabled).toBe(false);
    expect(state.entries).toEqual(before);
    const occupied = { ...data, matches: [...data.matches, { ...called, id: 'other', court: a.court }] };
    const recovered = callModeReducer(state, { type: 'recheck' }, occupied);
    expect(recovered.entries).toEqual(before);
    expect(callSubmit(occupied, recovered).enabled).toBe(false);
    expect(preflightCalls(occupied, recovered).flatMap((c) => c.reasons)).toContain('court_busy');
  });
  it('payload matches S1 snake-case calls/moves; combined match ids and courts are unique', () => {
    expect(callsPayload(swap())).toEqual({ calls: [{ match_id: c.id, court_no: 3 }], moves: [{ match_id: called.id, court_no: 9 }] });
    const duplicate = { ...swap(), entries: [...swap().entries, swap().entries[0]] };
    expect(callsPayload(duplicate)).toBeNull();
  });
  it('server conflicts route by kind + match id, persist until an edit or refreshed recheck', () => {
    const s = step(swap(), { type: 'conflicts', conflicts: [{ kind: 'move', matchId: called.id, courtNo: 9, reasons: ['court_unavailable'] }, { kind: 'call', matchId: called.id, courtNo: 9, reasons: ['team_busy'] }] });
    expect(preflightCalls(data, s)).toEqual([{ kind: 'move', matchId: called.id, courtNo: 9, reasons: ['court_unavailable'] }]);
    expect(callSubmit(data, s).enabled).toBe(false);
    expect(step(s, { type: 'pick', matchId: c.id }).serverConflicts).toEqual(s.serverConflicts);
    expect(step(s, { type: 'recheck' }).entries).toEqual(s.entries);
    expect(step(s, { type: 'recheck' }).serverConflicts).toEqual([]);
  });
  it('all eight canvas initial states expose the expected call counts and conflict gating', () => {
    for (const [board, count, enabled] of [[254,1,true],[174,6,true],[255,6,true],[266,6,true],[267,7,true],[256,4,false],[257,0,false],[258,6,true]] as const) {
      const fixture = boardStates[board];
      expect(fixture.initialUi.callMode!.entries).toHaveLength(count);
      expect(callSubmit(fixture.data, fixture.initialUi.callMode!).enabled).toBe(enabled);
    }
  });
});

describe('schedule call reasons', () => {
  it('disables and explains a team already in another draft call', () => {
    const other = { ...b, teamAId: a.teamAId };
    const model = { ...data, matches: data.matches.map((m) => m.id === b.id ? other : m) };
    expect(canSelectMatch(model, enter(a), other)).toBe(false);
    expect(scheduleCallReasons(model, enter(a), other)).toContain('team_busy');
  });
  it('keeps a draft-only occupied court selectable without a hint, then asks for a court', () => {
    const other = { ...b, court: a.court };
    const model = { ...data, matches: data.matches.map((m) => m.id === b.id ? other : m) };
    expect(canSelectMatch(model, enter(a), other)).toBe(true);
    expect(scheduleCallReasons(model, enter(a), other)).toEqual([]);
    expect(add(enter(a), other, model).entries.find((e) => e.matchId === other.id)?.courtNo).toBeNull();
  });
  it.each(['lv', 'wt'] as const)('explains a team on a %s court', (status) => {
    const busy = data.matches.find((m) => m.boardStatus === status)!;
    const other = { ...a, teamAId: busy.teamAId };
    const model = { ...data, matches: data.matches.map((m) => m.id === a.id ? other : m) };
    expect(canSelectMatch(model, batch(), other)).toBe(false);
    expect(scheduleCallReasons(model, batch(), other)).toContain('team_busy');
  });
});
