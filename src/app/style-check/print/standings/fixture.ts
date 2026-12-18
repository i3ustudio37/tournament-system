import type { ComponentProps } from 'react';
import type { PrintStandingsSheet } from '@/app/(app)/t/[id]/standings/PrintStandingsSheet';
import { planAdvancement } from '@/lib/stages/advance';
import { groupLabel } from '@/lib/stages/labels';
import { buildStageStandings } from '@/lib/stages/results';
import { roundRobinCycleFixture } from '../../organizer-v2/round-robin-cycles/fixture';
import { starfieldFixture } from '../_fixtures/sample-event';

export function printStandingsFixture(sample: 'swiss' | 'round-robin' | 'draws'): ComponentProps<typeof PrintStandingsSheet> {
  const starfield = starfieldFixture();
  if (sample === 'swiss') {
    const stage = starfield.stages.find(stage => stage.format === 'swiss')!;
    const final = starfield.stages.find(stage => stage.format === 'single_elim')!;
    const standings = buildStageStandings({
      stage, teams: starfield.teams,
      matches: starfield.matches.filter(match => match.stageId === stage.id),
      entries: starfield.entries.filter(entry => entry.stageId === stage.id),
      manualRankings: [],
    });
    return {
      eventName: starfield.tournament.name, divisionName: '公開組', detail: '瑞士制 · 40 隊 · 3 輪全部完賽',
      teamNames: new Map(starfield.teams.map(team => [team.id, team.name])),
      groups: [{
        id: stage.id, title: '預賽', table: standings.tables[0], config: stage.config,
        nextStageName: final.name,
        advancedTeamIds: new Set(starfield.entries.filter(entry => entry.stageId === final.id).map(entry => entry.teamId)),
      }],
    };
  }

  const { snapshot, stage } = roundRobinCycleFixture(12, 1, 'all-done', 4);
  const config = { ...stage.config, tiebreakRule: 'ratio-v1' as const, allowDraws: sample === 'draws', advanceCount: 8 };
  const matches = snapshot.matches.map((match, index) => config.allowDraws && index % 3 === 0
    ? { ...match, scoreA: 9, scoreB: 9 }
    : match);
  const standings = buildStageStandings({ stage: { ...stage, config }, teams: snapshot.teams, entries: [], matches, manualRankings: [] });
  const advancedTeamIds = new Set(planAdvancement(standings).qualified.map(row => row.teamId));
  return {
    eventName: starfield.tournament.name, divisionName: '青少年組', detail: '單循環 · 4 組 × 3 隊',
    teamNames: new Map(snapshot.teams.map((team, index) => [team.id, index ? `月影${index + 20}隊` : starfield.teams[0].name])),
    groups: standings.tables.map(table => ({
      id: String(table.group), title: `${groupLabel(table.group ?? 1)} 組`, config,
      table, nextStageName: '決賽', advancedTeamIds,
    })),
  };
}
