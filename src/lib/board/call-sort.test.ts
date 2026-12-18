import { afterEach, describe, expect, it, vi } from 'vitest';
import { emptyCallMode, readCallSort, sortedCallEntries, writeCallSort, type CallModeState } from './call-mode';
const order = [
  { id: 'b10', divisionId: 'b', matchNo: 10 },
  { id: 'a2', divisionId: 'a', matchNo: 2 },
  { id: 'b2', divisionId: 'b', matchNo: 2 },
  { id: 'a10', divisionId: 'a', matchNo: 10 },
];
const state: CallModeState = { ...emptyCallMode, active: true, entries: order.map((match, index) => ({ matchId: match.id, courtNo: index ? 11 - index : null, originalCourtNo: null, kind: 'call' })) };
afterEach(() => vi.unstubAllGlobals());
describe('D186 display sorting', () => {
  it('keeps unassigned first and court numbers numeric', () => {
    expect(sortedCallEntries(state, 'court', order).map((row) => row.courtNo)).toEqual([null, 8, 9, 10]);
  });
  it('sorts match 2 before 10 regardless of division or court', () => {
    expect(sortedCallEntries(state, 'match', order).map((row) => row.matchId)).toEqual(['a2', 'b2', 'b10', 'a10']);
  });
  it('follows schedule division appearance then numeric match order within each division', () => {
    expect(sortedCallEntries(state, 'group', order).map((row) => row.matchId)).toEqual(['b2', 'b10', 'a2', 'a10']);
    expect(state.entries.map((row) => row.matchId)).toEqual(order.map((match) => match.id));
  });
});
describe('device sort preference', () => {
  it.each(['court', 'match', 'group'] as const)('reads and writes %s', (mode) => {
    const storage = { getItem: vi.fn(() => mode), setItem: vi.fn() };
    vi.stubGlobal('localStorage', storage);
    expect(readCallSort()).toBe(mode); writeCallSort(mode);
    expect(storage.getItem).toHaveBeenCalledWith('board.callSort');
    expect(storage.setItem).toHaveBeenCalledWith('board.callSort', mode);
  });
  it.each([null, '', 'invalid', 'GROUP'])('defaults invalid value %s to court', (value) => {
    vi.stubGlobal('localStorage', { getItem: () => value });
    expect(readCallSort()).toBe('court');
  });
  it('tolerates unavailable storage for both read and write', () => {
    vi.stubGlobal('localStorage', { getItem: () => { throw Error('blocked'); }, setItem: () => { throw Error('blocked'); } });
    expect(readCallSort()).toBe('court'); expect(() => writeCallSort('group')).not.toThrow();
  });
  it('defaults safely when storage is absent on the server', () => {
    vi.stubGlobal('localStorage', undefined);
    expect(readCallSort()).toBe('court');
  });
});
