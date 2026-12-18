import { generateRoundRobin, generateSingleElimination } from '@/lib/engine';
import type { MatchRecord, StageRecord } from '@/lib/stages/types';
import { fixtureBoard } from '../../contract-fixture';
import { fixtureBracketBoard } from '../../contract-fixture-bracket';
import { fixtureSwissBoard } from '../../contract-fixture-swiss';
import type { PublicBoardSnapshot } from '../to-v1';

export const O5_DAY = '2026-12-12';
export const O5_CODE = 'starfield-o5';

/** A local-only tournament patterned after the Starfield Cup. */
export function o5MatchBoard(): PublicBoardSnapshot {
  const base = fixtureBoard();
  const swiss = fixtureSwissBoard();
  const brackets = fixtureBracketBoard();
  const [division] = base.schedule.divisions;
  const [day] = base.schedule.days;
  const swissStage = { ...swiss.stages[0], name: '瑞士預賽' };
  const single: StageRecord = {
    ...base.stages[1], name: '淘汰賽',
    config: { ...base.stages[1].config, placementScope: 8 },
  };

  const seed = swiss.teams.find((team) => team.id === 'team-1')!;
  const openTeams = Array.from({ length: 15 }, (_, index) => {
    const no = index + 1;
    return { ...seed, id: `team-${no}`, teamNo: no, seed: no, name: `公開隊 ${no}` };
  });
  const template = swiss.matches[0];
  const game = (stage: StageRecord, matchKey: string, roundNo: number, groupNo: number | null, a: string | null, b: string | null): MatchRecord => ({
    ...template, id: `${stage.id}/${matchKey}`, stageId: stage.id, matchKey, roundNo, groupNo,
    teamAId: a, teamBId: b, scoreA: null, scoreB: null, status: 'pending', conditional: false,
  });
  const singleMatches = generateSingleElimination(openTeams, single.config).matches.map((match) => ({
    ...game(single, match.key, match.round, null, match.a.kind === 'team' ? match.a.teamId : null, match.b.kind === 'team' ? match.b.teamId : null),
    courtNo: match.a.kind === 'bye' || match.b.kind === 'bye' ? null : template.courtNo,
  }));

  const robin = (id: string, divisionId: string, name: string, grouped: boolean) => {
    const stage: StageRecord = {
      ...base.stages[0], id, divisionId, name,
      config: { ...base.stages[0].config, advanceCount: null, groupCount: grouped ? 2 : 1, cycleCount: grouped ? 2 : 1 },
    };
    const teams = openTeams.slice(0, 4).map((team) => ({ ...team, id: `${id}-${team.teamNo}`, divisionId, name: `${name} ${team.teamNo} 隊` }));
    const groups = new Map(teams.map((team, index) => [team.id, grouped ? Math.floor(index / 2) + 1 : 1]));
    const matches = generateRoundRobin(teams, stage.config, undefined, groups).matches.map((match) => game(
      stage, match.key, match.round, match.group ?? null, match.a.kind === 'team' ? match.a.teamId : null, match.b.kind === 'team' ? match.b.teamId : null,
    ));
    const entries = teams.map((team) => ({ stageId: id, teamId: team.id, groupNo: groups.get(team.id)!, seedInStage: team.teamNo }));
    return { stage, teams, matches, entries };
  };
  const u13 = robin('stage-u13', 'div-u13', '循環賽', false);
  const grouped = robin('stage-cycles', 'div-cycles', '分組循環', true);
  const doubleStages = brackets.stages.filter((stage) => stage.id !== 'stage-se');
  const [double] = doubleStages;
  const doublePlacements = ['s1', 's2', 'f', 't'].map((purpose) => game(double, `pl:de:p5-8:${purpose}`, 7, null, null, null));
  const matches = [
    ...swiss.matches.filter((match) => match.stageId === swissStage.id).map((match) => match.matchKey === 'swiss:r3:m1'
      ? { ...match, status: 'playing' as const, scoreA: null, scoreB: null } : match),
    ...singleMatches, ...u13.matches, ...grouped.matches,
    ...brackets.matches.filter((match) => match.stageId !== 'stage-se'), ...doublePlacements,
  ].map((match, index): MatchRecord => {
    if (match.courtNo === null) return { ...match, matchNo: null, scheduledAt: null, actualStartedAt: null };
    const offset = match.stageId === swissStage.id ? (match.roundNo - 1) * 45 : match.stageId === single.id ? 145 + (match.roundNo - 1) * 40 : 210 + (match.roundNo - 1) * 30;
    const scheduledAt = new Date(Date.parse(`${O5_DAY}T09:00:00+08:00`) + offset * 60_000).toISOString();
    return {
      ...match, matchNo: index + 1, scheduledAt, courtNo: (index % 2) + 1,
      actualStartedAt: match.status === 'pending' ? null : scheduledAt,
    };
  });

  return {
    ...base,
    tournament: { ...base.tournament, name: '星芽盃 · O5 驗收', publicSlug: O5_CODE },
    stages: [swissStage, single, u13.stage, grouped.stage, ...doubleStages],
    teams: [...openTeams, ...u13.teams, ...grouped.teams, ...brackets.teams.filter((team) => team.divisionId !== 'div-se')],
    matches,
    entries: [
      ...swiss.entries.filter((entry) => entry.stageId === swissStage.id),
      ...openTeams.map((team) => ({ stageId: single.id, teamId: team.id, groupNo: null, seedInStage: team.teamNo })),
      ...u13.entries, ...grouped.entries, ...brackets.entries.filter((entry) => entry.stageId !== 'stage-se'),
    ],
    schedule: {
      ...base.schedule,
      days: [{ ...day, date: O5_DAY }],
      divisions: [
        division, { ...division, id: 'div-u13', name: 'U13' }, { ...division, id: 'div-cycles', name: '雙循環組' },
        ...brackets.schedule.divisions.filter((item) => item.id !== 'div-se'),
      ].map((item, index) => ({ ...item, divisionOrder: index + 1 })),
    },
    readAt: `${O5_DAY}T02:35:00.000Z`,
  };
}
