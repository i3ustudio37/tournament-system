import { describe, it, expect } from 'vitest';
import cases from '@/lib/engine/manual-ranking.cases.json';
import { buildStageStandings } from './results';
import { FIXTURE_STAGES, FIXTURE_MATCHES } from '@/lib/public/contract-fixture';
import type { StageRecord } from './types';
import type { TieResolutionRecord } from './tie-resolution-records';

describe('G4 shared ranking cases', () => {
  for (const c of cases.cases) it(c.label, () => {
    const stage: StageRecord = { ...FIXTURE_STAGES[0], ...c.stage, format: c.stage.format as StageRecord['format'], config: c.stage.config as StageRecord['config'] };
    const matches = c.matches.map((m, i) => ({ ...FIXTURE_MATCHES[0], ...m, id: `match-${i}`, stageId: stage.id, status: 'done' as const }));
    const teams = c.teams.map(t => ({ ...t, org: null, seed: null }));
    const tieResolutions: TieResolutionRecord[] = c.tieResolutions.map((r, i) => ({ ...r, id: `tie-${i}`, stageId: stage.id, scope: r.scope as 'group', method: r.method as 'lot', note: null, createdAt: '' }));
    const input = { manualRankings: [], stage, matches, teams, entries: c.entries, tieResolutions };
    const auto = buildStageStandings(input);
    const basis = auto.tables.map(t => {
      const ranks = [...new Set(t.standings.map(r => r.rank))].sort((a,b) => a-b);
      return { groupNo: t.group ?? 0, basis: ranks.map(rank => t.standings.filter(r => r.rank === rank).map(r => r.teamId.toLowerCase()).sort()) };
    });
    expect(basis).toEqual(c.autoBasis);
    const built = buildStageStandings({ ...input, manualRankings: c.manualRankings.map(r => ({ ...r, stageId: stage.id })) });
    expect(built.tables.flatMap(t => t.standings.map(r => ({ teamId: r.teamId, rank: r.rank }))).sort((a,b) => a.rank-b.rank || a.teamId.localeCompare(b.teamId))).toEqual(c.expected);
    expect(built.tables.filter(t => t.standings.every(r => r.manual === true)).map(t => t.group ?? 0)).toEqual(c.manualApplied);
  });
});
