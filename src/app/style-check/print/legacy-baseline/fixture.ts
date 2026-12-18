import { fixtureCourts } from '@/lib/divisions/fixtures';
import type { EventSchedule } from '@/lib/divisions/types';
import {
  generateDoubleElimination, generateRoundRobin, generateSingleElimination,
  type GeneratedMatch,
} from '@/lib/engine';
import { NEW_SWISS_TIEBREAK_RULE } from '@/lib/engine';
import { defaultStageConfig } from '@/lib/stages/config';
import { eventTimestamp } from '@/lib/stages/mapping';
import type { MatchRecord, StageRecord } from '@/lib/stages/types';
import type { TeamRecord } from '@/lib/teams/repository';
import { EMPTY_TEAM_STAFF } from '@/lib/teams/staff';

export const baselineSamples = {
  'single-elim': '單敗淘汰',
  'double-elim': '雙敗淘汰',
  'round-robin': '循環賽',
  swiss: '瑞士制',
  schedule: '賽程表',
} as const;

type BaselineSample = keyof typeof baselineSamples;

export function baselineSample(value: string | undefined): BaselineSample {
  return (Object.keys(baselineSamples) as BaselineSample[]).find(sample => sample === value) ?? 'single-elim';
}

const date = '2026-12-07';
const division = {
  id: 'open', name: '公開組', divisionOrder: 1, courtNos: [1, 2, 3],
  dayIndexes: [0], dayWindows: [],
};

const schedule: EventSchedule = {
  divisions: [division],
  courts: fixtureCourts(3),
  days: [{
    id: 'day-1', date, dayOrder: 1, startMinute: 540, endMinute: 600, breaks: [],
  }],
};

export function legacyBaselineFixture(sample: BaselineSample) {
  const format = sample === 'single-elim' ? 'single_elim'
    : sample === 'double-elim' ? 'double_elim'
    : sample === 'swiss' ? 'swiss' : 'round_robin';
  const teamCount = format === 'single_elim' ? 16 : format === 'round_robin' ? 4 : 8;
  const teams: TeamRecord[] = Array.from({ length: teamCount }, (_, index) => ({
    ...EMPTY_TEAM_STAFF, id: `team-${index + 1}`, divisionId: division.id,
    name: `溪光${String(index + 1).padStart(2, '0')}隊`, org: null,
    seed: index + 1, teamNo: index + 1,
  }));

  const stage: StageRecord = {
    id: 'stage-1', divisionId: division.id, stageOrder: 1, name: baselineSamples[sample],
    format, status: 'active', config: {
      ...defaultStageConfig(format),
      time: { mode: 'timed', minutes: 25, bufferMinutes: 5 },
      ...(format === 'swiss' ? { roundCount: 3, tiebreakRule: NEW_SWISS_TIEBREAK_RULE } : {}),
      ...(format === 'round_robin' ? { tiebreakRule: 'h2h-ratio-v1' as const } : {}),
    },
  };

  const swissPairings = [
    [0, 4, 1, 5, 2, 6, 3, 7],
    [0, 1, 2, 3, 4, 5, 6, 7],
    [0, 2, 1, 3, 4, 6, 5, 7],
  ];
  const draw: GeneratedMatch[] = format === 'swiss'
    ? swissPairings.flatMap((order, roundIndex) => Array.from({ length: 4 }, (_, index) => ({
      key: `swiss:r${roundIndex + 1}:m${index + 1}`, round: roundIndex + 1,
      a: { kind: 'team', teamId: teams[order[2 * index]].id },
      b: { kind: 'team', teamId: teams[order[2 * index + 1]].id },
    })))
    : (format === 'single_elim' ? generateSingleElimination
      : format === 'double_elim' ? generateDoubleElimination : generateRoundRobin)(teams, stage.config).matches;

  const selectedDraw = sample === 'schedule' ? draw.filter(match => match.round <= 2) : draw;
  const matches: MatchRecord[] = selectedDraw.map((match, index) => ({
    id: match.key, stageId: stage.id, matchKey: match.key, roundNo: match.round,
    groupNo: match.group ?? null,
    teamAId: match.a.kind === 'team' ? match.a.teamId : null,
    teamBId: match.b.kind === 'team' ? match.b.teamId : null,
    scoreA: null, scoreB: null, matchNo: index + 1,
    courtNo: (index % 3) + 1,
    scheduledAt: eventTimestamp(date, 540 + 30 * (match.round - 1)),
    exactTime: true, conditional: match.conditional ?? false, status: 'pending',
  }));

  return { division, schedule, stages: [stage], matches, teams, eventName: '2026 星芽盃' };
}
