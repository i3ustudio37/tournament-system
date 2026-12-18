import { generateSingleElimination, generateDoubleElimination, generateRoundRobin, generateSwissRound1, generateSwissNextRound, type GeneratedMatch, type MatchResult, type Slot, type Team } from '@/lib/engine';
import { fixtureBoard } from '@/lib/public/contract-fixture';
import { toPublicTournamentV1 } from '@/lib/public/contract/to-v1';
import type { MatchRecord, StageRecord } from '@/lib/stages/types';
import { EMPTY_TEAM_STAFF } from '@/lib/teams/staff';

/** Synthetic, deterministic, no reader, credentials, remote data or mutations. */
export function alignmentFixture() {
  const base = fixtureBoard();
  base.tournament = { ...base.tournament, name: '網頁對齊測試賽', publicSlug: 'web-align-fixture' };
  base.readAt = '2026-08-01T03:00:00.000Z';
  base.stages = []; base.teams = []; base.matches = []; base.entries = [];
  const division = base.schedule.divisions[0]!;
  base.schedule = { ...base.schedule, divisions: [], courts: Array.from({ length: 8 }, (_, i) => ({ id: `court-${i}`, courtNo: i + 1, name: null })) };
  const plans = [
    ['單敗十六隊', 'single_elim', 16], ['單敗三十二隊', 'single_elim', 32], ['雙敗組', 'double_elim', 16],
    ['瑞士組', 'swiss', 16], ['三隊循環', 'round_robin', 3], ['四隊循環', 'round_robin', 4], ['五隊循環', 'round_robin', 5], ['長賽程組', 'round_robin', 16],
    ['AA 組', 'round_robin', 4], ['第 3 組', 'round_robin', 4],
    ['預賽', 'round_robin', 4], ['長青名次賽', 'round_robin', 4],
    ['長青組名次賽第二階段', 'round_robin', 4], ['四隊三組', 'round_robin', 12],
  ] as const;
  let number = 0;
  plans.forEach(([name, format, count], i) => {
    const divisionId = `align-div-${i + 1}`, stageId = `align-stage-${i + 1}`;
    const teams: Team[] = Array.from({ length: count }, (_, n) => ({ id: `a1000000-0000-4000-8000-${String((i + 1) * 100 + n).padStart(12, '0')}`, name: n === 0 ? '海雲滾球協會青少年隊' : `${name.replace('組', '')}${n + 1}隊`, org: '海星滾球協會', seed: n + 1 }));
    const stage: StageRecord = { id: stageId, divisionId, stageOrder: 1, name: i >= 8 ? name : '預賽', format, status: 'active', config: { format, pointsToWin: 13, time: { mode: 'timed', minutes: 30, bufferMinutes: 10 }, advanceCount: format === 'round_robin' ? 2 : null, placementScope: 4, grandFinal: 'reset', groupCount: i === 13 ? 3 : 1, roundCount: 5, tieMode: 'playoff', placementRule: 'band', finalRankingRule: 'bands-v1' } };
    base.stages.push(stage);
    base.schedule.divisions.push({ ...division, id: divisionId, name, divisionOrder: i + 1, courtNos: [1, 2, 3, 4, 5, 6, 7, 8] });
    base.teams.push(...teams.map((t, n) => ({ ...t, org: t.org ?? null, seed: n + 1, divisionId, teamNo: n + 1, ...EMPTY_TEAM_STAFF, member1: `隊員${n + 1}甲`, member2: `隊員${n + 1}乙` })));
    let generated: GeneratedMatch[];
    let assignments: Record<string, number> = {};
    if (format === 'swiss') {
      generated = generateSwissRound1(teams, stage.config).matches;
      const results: MatchResult[] = [];
      for (let round = 1; round <= 5; round++) {
        const current = round === 1 ? generated : generateSwissNextRound(teams, stage.config, results);
        if (round > 1) generated.push(...current);
        for (const m of current) if (m.a.kind === 'team' && m.b.kind === 'team') results.push({ key: m.key, teamAId: m.a.teamId, teamBId: m.b.teamId, scoreA: 13, scoreB: 8 });
      }
    } else {
      const g = (format === 'single_elim' ? generateSingleElimination : format === 'double_elim' ? generateDoubleElimination : generateRoundRobin)(teams, stage.config);
      generated = g.matches; assignments = g.groupAssignments;
    }
    base.entries.push(...teams.map((t, n) => ({ stageId, teamId: t.id, groupNo: assignments[t.id] ?? null, seedInStage: n + 1 })));
    const resolved = new Map<string, [string | null, string | null]>();
    const slotTeam = (slot: Slot): string | null => slot.kind === 'team' ? slot.teamId : slot.kind === 'winner_of' ? resolved.get(slot.matchKey)?.[0] ?? null : slot.kind === 'loser_of' ? resolved.get(slot.matchKey)?.[1] ?? null : null;
    generated.forEach((m, n) => {
      const a = slotTeam(m.a), b = slotTeam(m.b);
      const done = i === 0 || (format === 'swiss' ? m.round < 3 : n < 2);
      if (done) resolved.set(m.key, [a, b]);
      const playing = !done && (format === 'swiss' ? m.round === 3 : n === 2) && !!a && !!b;
      const scheduledAt = new Date(Date.parse('2026-08-01T01:00:00Z') + (format === 'round_robin' ? m.round : Math.max(1, m.round)) * 30 * 60_000).toISOString();
      const record: MatchRecord = { id: `${stageId}-${m.key}`, stageId, matchKey: m.key, roundNo: m.round, groupNo: m.group ?? null, teamAId: a, teamBId: b, scoreA: done ? 13 : playing ? 7 : null, scoreB: done ? 8 : playing ? 4 : null, matchNo: ++number, courtNo: n % 8 + 1, scheduledAt, actualStartedAt: done || playing ? scheduledAt : null, exactTime: true, conditional: !!m.conditional, status: done ? 'done' : playing ? 'playing' : 'pending' };
      base.matches.push(record);
    });
    if (format === 'round_robin' && count <= 5) {
      const final: StageRecord = { ...stage, id: `${stageId}-final`, stageOrder: 2, name: '決賽', format: 'single_elim', status: 'draft', config: { ...stage.config, format: 'single_elim', advanceCount: null, placementScope: 2 } };
      base.stages.push(final);
    }
  });
  // A mixed-size grouped round robin exercises the same-stage A/B/C selector.
  const groupedStage = base.stages.find(stage => stage.id === 'align-stage-5')!;
  groupedStage.config = { ...groupedStage.config, groupCount: 3, advanceCount: 6 };
  for (const [sourceIndex, groupNo] of [[6, 2], [7, 3]]) {
    const originals = base.teams.filter(team => team.divisionId === `align-div-${sourceIndex}`);
    const ids = new Map(originals.map((team, index) => [team.id, `b1000000-0000-4000-8000-${String(groupNo * 100 + index).padStart(12, '0')}`]));
    base.teams.push(...originals.map(team => ({ ...team, id: ids.get(team.id)!, divisionId: 'align-div-5' })));
    base.entries.push(...originals.map((team, index) => ({ stageId: groupedStage.id, teamId: ids.get(team.id)!, groupNo, seedInStage: index + 1 })));
    base.matches.push(...base.matches.filter(match => match.stageId === `align-stage-${sourceIndex}`).map(match => ({ ...match, id: `grouped-${match.id}`, stageId: groupedStage.id, matchKey: match.matchKey.replace('g1:', `g${groupNo}:`), groupNo, teamAId: ids.get(match.teamAId ?? '') ?? null, teamBId: ids.get(match.teamBId ?? '') ?? null })));
  }
  const snapshot = toPublicTournamentV1(base);
  // Naming references exercise raw group labels without changing production parsing.
  for (const table of snapshot.results.standings) {
    if (table.stageId === 'align-stage-9') {
      table.groupNo = 1;
      table.groupLabel = 'AA';
    }
    if (table.stageId === 'align-stage-10') {
      table.groupNo = 3;
      table.groupLabel = null;
    }
  }
  for (const match of snapshot.matches) {
    if (match.stageId === 'align-stage-10') match.groupNo = 3;
  }
  return snapshot;
}
