import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));

import { generateSingleElimination } from '@/lib/engine';
import type { StageConfig } from '@/lib/engine';

import { planNextStageDraw } from './advance';
import type { AdvancementCandidate, AdvancementDrawSnapshot } from './advance';
import { defaultStageConfig } from './config';
import { readAdvancementDrawSnapshot } from './repository';
import { placeholderEntrants } from './types';
import type { MatchRecord, StageRecord } from './types';

// #170: jsonb stores object keys shortest first, then bytewise. A snapshot read
// back from stage_draws must still be recognised as the saved draw.

function seededDraw(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

function uuid(group: number, rank: number): string {
  return `00000000-0000-4000-8000-${String(group * 100 + rank).padStart(12, '0')}`;
}

function candidates(groupCount: number, ranks: number): AdvancementCandidate[] {
  return Array.from({ length: ranks }, (_unused, rankIndex) =>
    Array.from({ length: groupCount }, (_unusedGroup, groupIndex) => ({
      teamId: uuid(groupIndex + 1, rankIndex + 1),
      group: groupIndex + 1,
      rank: rankIndex + 1,
      ranking: { won: 3 - rankIndex, pointsDiff: 8 - groupIndex - rankIndex * 8, pointsFor: 39 - rankIndex * 4 },
    })),
  ).flat();
}

function finals(config: StageConfig): StageRecord {
  return {
    id: 'stage-2',
    stageOrder: 2,
    name: '決賽',
    format: 'single_elim',
    config,
    divisionId: 'div-1',
    status: 'draft',
  };
}

function drawnFinals(stage: StageRecord, slots: number): MatchRecord[] {
  return generateSingleElimination(placeholderEntrants(slots), stage.config).matches.map((match, index) => ({
    id: `f${index + 1}`,
    stageId: stage.id,
    matchKey: match.key,
    roundNo: match.round,
    groupNo: null,
    teamAId: null,
    teamBId: null,
    scoreA: null,
    scoreB: null,
    matchNo: index + 1,
    courtNo: 1,
    scheduledAt: '2026-08-01T14:00:00+08:00',
    exactTime: true,
    conditional: false,
    status: 'pending',
  }));
}

/** What `stage_draws.snapshot` gives back: every object's keys in jsonb order. */
function jsonbRoundTrip(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(jsonbRoundTrip);
  if (value === null || typeof value !== 'object') return value;
  const keys = Object.keys(value).sort((left, right) =>
    left.length - right.length || (left < right ? -1 : left > right ? 1 : 0));
  return Object.fromEntries(keys.map((key) => [key, jsonbRoundTrip((value as Record<string, unknown>)[key])]));
}

const cases: Array<{ name: string; config: Partial<StageConfig>; groupCount: number; slots: number; withThirds: boolean }> = [
  { name: 'power of two', config: {}, groupCount: 4, slots: 8, withThirds: false },
  { name: "byeRule 'draw'", config: { byeRule: 'draw' }, groupCount: 3, slots: 8, withThirds: false },
  { name: "byeRule 'fill-best-next'", config: { byeRule: 'fill-best-next' }, groupCount: 3, slots: 8, withThirds: true },
];

describe('issue 170: saved advancement draw read back from the database', () => {
  it('reads compared fields back in the order the planner writes them', () => {
    const qualifiers = candidates(4, 2);
    const stage = finals({ ...defaultStageConfig('single_elim'), pairingRule: 'draw-v1' });
    const first = planNextStageDraw({
      tournamentId: 'tour-1', stage, matches: drawnFinals(stage, 8),
      order: qualifiers.map((candidate) => candidate.teamId), qualifiers, sourceGroupCount: 4,
      rng: seededDraw(7), teamNames: new Map(),
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const saved = first.value.advancementSnapshot!;
    const read = readAdvancementDrawSnapshot(jsonbRoundTrip(saved));
    expect(read).toEqual(saved);
    // The two fields planNextStageDraw compares as JSON text.
    expect(JSON.stringify(read?.qualified)).toBe(JSON.stringify(saved.qualified));
    expect(JSON.stringify(read?.firstRound)).toBe(JSON.stringify(saved.firstRound));
  });

  for (const testCase of cases) {
    it(`does not redraw an unchanged list (${testCase.name})`, () => {
      const qualifiers = candidates(testCase.groupCount, 2);
      const thirds = testCase.withThirds ? candidates(testCase.groupCount, 3).filter((row) => row.rank === 3) : [];
      const stage = finals({ ...defaultStageConfig('single_elim'), pairingRule: 'draw-v1', ...testCase.config });
      const input = {
        tournamentId: 'tour-1',
        stage,
        matches: drawnFinals(stage, testCase.slots),
        order: qualifiers.map((candidate) => candidate.teamId),
        qualifiers,
        sourceGroupCount: testCase.groupCount,
        ...(testCase.withThirds ? { sourceStandings: [...qualifiers, ...thirds] } : {}),
        teamNames: new Map<string, string>(),
      };
      const first = planNextStageDraw({ ...input, rng: seededDraw(11) });
      expect(first.ok).toBe(true);
      if (!first.ok) return;
      const saved = first.value.advancementSnapshot as AdvancementDrawSnapshot;

      const fromDatabase = readAdvancementDrawSnapshot(jsonbRoundTrip(saved));
      expect(fromDatabase).not.toBeNull();

      // Another RNG would draw differently; an unchanged list must reuse the saved draw.
      const again = planNextStageDraw({ ...input, rng: seededDraw(999), savedAdvancementSnapshot: fromDatabase });
      expect(again.ok).toBe(true);
      if (!again.ok) return;
      expect(again.value.fills).toEqual(first.value.fills);
      expect(again.value.advancementSnapshot?.firstRound).toEqual(saved.firstRound);
      expect(again.value.advancementSnapshot?.seeds).toEqual(saved.seeds);
    });
  }
});
