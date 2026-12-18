import { describe, expect, it, vi } from 'vitest';
import { generateSingleElimination } from '@/lib/engine';
import { calculateAdvancementFillers, planNextStageDraw, sameQualifiedInput, type AdvancementCandidate, type AdvancementDrawSnapshot } from './advance';
import { reseatWithdrawnSnapshot } from './reseat-withdrawn';
import { defaultStageConfig } from './config';
import { placeholderEntrants, type StageRecord, type MatchRecord } from './types';

function fixture(byeRule?: 'draw' | 'fill-best-next') {
  const groupCount = byeRule ? 3 : 2;
  const qualifiers: AdvancementCandidate[] = Array.from({ length: groupCount }, (_, i) => [1, 2].map((rank) =>
    ({ teamId: `${i + 1}-${rank}`, group: i + 1, rank }))).flat();
  const stage: StageRecord = { id: 'final', divisionId: 'division', name: '決賽', stageOrder: 2,
    format: 'single_elim', status: 'draft', config: { ...defaultStageConfig('single_elim'), pairingRule: 'draw-v1', ...(byeRule ? { byeRule } : {}) } };
  const matches: MatchRecord[] = generateSingleElimination(placeholderEntrants(byeRule ? 8 : 4), stage.config).matches.map((m, i) => ({
    id: `m${i}`, stageId: stage.id, matchKey: m.key, roundNo: m.round, groupNo: null,
    teamAId: null, teamBId: null, scoreA: null, scoreB: null, status: 'pending',
    matchNo: i + 1, courtNo: null, scheduledAt: null, exactTime: false, conditional: false,
  }));
  const sourceStandings = [...qualifiers, ...Array.from({ length: groupCount }, (_, i) =>
    ({ teamId: `${i + 1}-3`, group: i + 1, rank: 3, ranking: { won: 3 - i, pointsDiff: 5 - i, pointsFor: 10 } }))];
  const drawInput = { tournamentId: 'tour', stage, matches, qualifiers, order: qualifiers.map((q) => q.teamId),
    sourceGroupCount: groupCount, sourceStandings, rng: () => 0.42, teamNames: new Map<string, string>() };
  const draw = planNextStageDraw(drawInput);
  if (!draw.ok || !draw.value.advancementSnapshot) throw new Error(JSON.stringify(draw));
  const withdrawn = draw.value.advancementSnapshot;
  return { withdrawn, qualifiers, groupCount, byeRule, pairingRule: 'draw-v1', expectedFillers: withdrawn.fillers,
    drawInput, sourceStandings };
}
const seed = (snapshot: AdvancementDrawSnapshot, id: string) => snapshot.seeds.find((row) => row.teamId === id)?.seed;
function reuse(input: Parameters<typeof reseatWithdrawnSnapshot>[0]) {
  const result = reseatWithdrawnSnapshot(input);
  expect(result.kind).toBe('reuse');
  if (result.kind !== 'reuse') throw new Error(JSON.stringify(result));
  return result;
}

describe('withdrawn advancement reseating', () => {
  it('keeps every seat unchanged, with no swaps, without mutating history', () => {
    const f = fixture(); const before = structuredClone(f.withdrawn);
    const result = reuse(f);
    expect(result.swaps).toEqual([]); expect(result.snapshot).toEqual(f.withdrawn);
    expect(f.withdrawn).toEqual(before);
  });
  it('replaces one team and relabels its true finishing position', () => {
    const f = fixture(); const qualifiers = f.qualifiers.map((q) => q.teamId === '1-2' ? { ...q, teamId: 'new', rank: 1 } : q.teamId === '1-1' ? { ...q, rank: 2 } : q);
    const r = reuse({ ...f, qualifiers });
    expect(seed(r.snapshot, 'new')).toBe(seed(f.withdrawn, '1-2'));
    expect(seed(r.snapshot, '1-1')).toBe(seed(f.withdrawn, '1-1'));
    expect(r.snapshot.qualified).toContainEqual({ teamId: 'new', group: 1, rank: 1 });
    expect(r.snapshot.qualified).toContainEqual({ teamId: '1-1', group: 1, rank: 2 });
    expect(JSON.stringify(r.snapshot)).not.toContain('1-2');
    expect(new Set(r.snapshot.qualified.map((q) => `${q.group}:${q.rank}`)).size).toBe(4);
  });
  it('pairs two outgoing and incoming teams in one group by rank', () => {
    const f = fixture(); const qualifiers = f.qualifiers.map((q) => q.group === 1 ? { ...q, teamId: `new-${q.rank}` } : q).reverse();
    const r = reuse({ ...f, qualifiers });
    expect(seed(r.snapshot, 'new-1')).toBe(seed(f.withdrawn, '1-1'));
    expect(seed(r.snapshot, 'new-2')).toBe(seed(f.withdrawn, '1-2'));
  });
  it('keeps both seats when only their ranks exchange', () => {
    const f = fixture(); const qualifiers = f.qualifiers.map((q) => q.group === 1 ? { ...q, rank: 3 - q.rank } : q);
    const r = reuse({ ...f, qualifiers });
    expect(r.swaps).toEqual([]);
    for (const q of qualifiers) {
      expect(seed(r.snapshot, q.teamId)).toBe(seed(f.withdrawn, q.teamId));
      expect(r.snapshot.seeds.find((s) => s.teamId === q.teamId)?.rank).toBe(q.rank);
    }
    expect(sameQualifiedInput(r.snapshot, qualifiers, 'draw-v1', undefined, 2)).toBe(true);
  });
  it('blocks a bye holder demoted from first place', () => {
    const f = fixture('draw'); const id = f.withdrawn.byeTeamIds[0];
    expect(reseatWithdrawnSnapshot({ ...f, qualifiers: f.qualifiers.map((q) => q.teamId === id ? { ...q, rank: 2 } : q) })).toEqual({ kind: 'blocked', reason: 'bye' });
  });
  it('blocks replacing a bye holder even with a new group winner', () => {
    const f = fixture('draw'); const id = f.withdrawn.byeTeamIds[0];
    expect(reseatWithdrawnSnapshot({ ...f, qualifiers: f.qualifiers.map((q) => q.teamId === id ? { ...q, teamId: 'new-winner' } : q) })).toEqual({ kind: 'blocked', reason: 'bye' });
  });
  it('keeps byes when another group changes a runner-up', () => {
    const f = fixture('draw'); const byeGroup = f.qualifiers.find((q) => q.teamId === f.withdrawn.byeTeamIds[0])!.group;
    const other = f.qualifiers.find((q) => q.rank === 2 && q.group !== byeGroup)!;
    const r = reuse({ ...f, qualifiers: f.qualifiers.map((q) => q === other ? { ...q, teamId: 'new' } : q) });
    expect(r.snapshot.byeTeamIds).toEqual(f.withdrawn.byeTeamIds);
  });
  it.each(['team', 'group', 'rank', 'order'] as const)('blocks changed filler %s', (field) => {
    const f = fixture('fill-best-next'); const expectedFillers = structuredClone(f.withdrawn.fillers);
    if (field === 'team') expectedFillers[0].teamId = 'different';
    else expectedFillers[0][field] += 1;
    expect(reseatWithdrawnSnapshot({ ...f, expectedFillers })).toEqual({ kind: 'blocked', reason: 'filler' });
  });
  it('blocks a filler entering the formal list', () => {
    const f = fixture('fill-best-next'); const filler = f.withdrawn.fillers[0];
    expect(reseatWithdrawnSnapshot({ ...f, qualifiers: f.qualifiers.map((q) => q.group === filler.group && q.rank === 2 ? { ...q, teamId: filler.teamId } : q) })).toEqual({ kind: 'blocked', reason: 'filler' });
  });
  it('preserves unchanged fillers during a formal qualifier replacement', () => {
    const f = fixture('fill-best-next'); const r = reuse({ ...f, qualifiers: f.qualifiers.map((q) => q.teamId === '3-2' ? { ...q, teamId: 'new' } : q) });
    expect(r.snapshot.fillers).toEqual(f.withdrawn.fillers);
  });
  it('blocks random filler selection consistently for different RNG samples', () => {
    const f = fixture('fill-best-next');
    const standings = f.sourceStandings.map((q) => ({ ...q, ranking: { won: 1, pointsDiff: 0, pointsFor: 10 } }));
    const results = [0.1, 0.9].map((sample) => {
      let used = false;
      const fillers = calculateAdvancementFillers(standings, f.qualifiers, f.groupCount, () => { used = true; return sample; });
      expect(used).toBe(true);
      return reseatWithdrawnSnapshot({ ...f, expectedFillers: used ? 'needs-random' : fillers });
    });
    expect(results).toEqual([{ kind: 'blocked', reason: 'filler' }, { kind: 'blocked', reason: 'filler' }]);
  });
  it('keeps the replacement and removed-team label from an existing issue 168 override', () => {
    const f = fixture(); const qualifiers = f.qualifiers.map((q) => q.teamId === '1-2' ? { ...q, teamId: 'substitute' } : q);
    const initial = reuse({ ...f, qualifiers }).snapshot;
    const r = reuse({ ...f, withdrawn: initial, qualifiers });
    expect(r.swaps).toEqual([]); expect(seed(r.snapshot, 'substitute')).toBe(seed(f.withdrawn, '1-2'));
    expect(r.snapshot.qualified).toContainEqual({ teamId: 'substitute', group: 1, rank: 2 });
  });
  it('blocks unequal outgoing and incoming counts within a group', () => {
    const f = fixture(); expect(reseatWithdrawnSnapshot({ ...f, qualifiers: f.qualifiers.map((q) => q.teamId === '1-2' ? { ...q, teamId: 'new', group: 2, rank: 3 } : q) })).toEqual({ kind: 'blocked', reason: 'unmatched' });
  });
  it.each(['groups', 'pairing', 'old-pairing', 'byes', 'count'] as const)('does not apply when %s differs', (field) => {
    const f = fixture();
    const input = { ...f, ...(field === 'groups' ? { groupCount: 3 } : {}),
      ...(field === 'pairing' ? { pairingRule: 'crossover-v1' } : {}),
      ...(field === 'old-pairing' ? { withdrawn: { ...f.withdrawn, pairingRule: 'crossover-v1' as 'draw-v1' } } : {}),
      ...(field === 'byes' ? { byeRule: 'draw' as const } : {}),
      ...(field === 'count' ? { qualifiers: f.qualifiers.slice(1) } : {}) };
    expect(reseatWithdrawnSnapshot(input)).toEqual({ kind: 'none' });
  });
  it.each([undefined, 'draw', 'fill-best-next'] as const)('feeds the existing saved snapshot branch and actual first-round fills (%s)', (byeRule) => {
    const f = fixture(byeRule); const qualifiers = f.qualifiers.map((q) => q.teamId === '1-2' ? { ...q, teamId: 'new' } : q);
    const r = reuse({ ...f, qualifiers }); const rng = vi.fn(() => 0.1);
    const planned = planNextStageDraw({ ...f.drawInput, qualifiers, order: qualifiers.map((q) => q.teamId), savedAdvancementSnapshot: r.snapshot, rng });
    expect(planned.ok).toBe(true); if (!planned.ok) return;
    expect(rng).not.toHaveBeenCalled(); expect(planned.value.advancementSnapshot).toEqual(r.snapshot);
    for (const row of r.snapshot.firstRound) expect(planned.value.fills).toContainEqual(expect.objectContaining(row));
  });
});
