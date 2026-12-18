import {
  injectRepository,
  inspectTestAllFixture,
} from '../../../../scripts/demo/seed-test-all';
import { fixtureDivisionWith, fixtureSchedule } from '@/lib/divisions/fixtures';
import type { GeneratedMatch, StageConfig } from '@/lib/engine';
import { drawSwissOrder } from '@/lib/engine';
import { scheduleMatches } from '@/lib/engine/scheduler';
import { generateTournamentSchedule, type GenerationInput } from '@/lib/stages/generate';
import { eventTimestamp } from '@/lib/stages/mapping';
import {
  buildAtomicSchedulePayload,
  buildStagePlanWritePayload,
  buildSwissRoundPayload,
} from '@/lib/stages/repository';
import { matchRef } from '@/lib/stages/schedule';
import { toDivisionSchedule, toScheduleOptions } from '@/lib/stages/types';

export function pinnedBaselineCases() {
  injectRepository({ buildAtomicSchedulePayload, buildStagePlanWritePayload, buildSwissRoundPayload });
  const testAll = inspectTestAllFixture('2026-11-15');
  const scale: GenerationInput = {
    tournamentId: testAll.tournamentId,
    resources: testAll.resources,
    divisions: testAll.divisions.map(({ id, order, spec, teams, stages }) => ({
      division: {
        id,
        divisionOrder: order,
        name: spec.name,
        courtNos: testAll.resources.courts.map(({ courtNo }) => courtNo),
        dayIndexes: testAll.resources.days.map((_day, index) => index),
        dayWindows: testAll.resources.days.map(({ id, startMinute, endMinute }) => ({
          eventDayId: id, startMinute, endMinute,
        })),
      },
      stages,
      roster: teams,
    })),
    drawSnapshots: testAll.draws,
  };
  const generation = [
    { name: 'seed-test-all', input: scale },
    ...[0, 1, 2, 6].map((index) => {
      const entry = scale.divisions[index];
      return {
        name: entry.stages[0].format === 'round_robin' ? 'round_robin_and_finals' : entry.stages[0].format,
        input: { ...scale, divisions: [entry] },
      };
    }),
  ];
  const retained = scale.divisions[3];
  const target = scale.divisions[6];
  const scheduledAt = eventTimestamp(scale.resources.days[0].date, 480);
  generation.push({
    name: 'retained-batch',
    input: {
      ...scale,
      targetDivisionIds: [target.division.id],
      retainedMatches: [{
        id: 'retained', divisionId: retained.division.id, stageId: retained.stages[0].id, stageOrder: 1,
        matchKey: 'rr:g1:r1:m1', matchNo: 12, courtNo: 1, scheduledAt, startMinute: 480,
        occupancyMinutes: 60, playMinutes: 50, teamIds: retained.roster.slice(0, 2).map(({ id }) => id),
        renumberable: true,
      }],
    },
  });

  const testAllOptions = toScheduleOptions(scale.resources, null);
  const scaleDivisions = scale.divisions.map(({ division }) =>
    toDivisionSchedule(scale.resources, division, testAll.generated
      .filter(({ stage }) => stage.divisionId === division.id)
      .map(({ stage, bracket, rows }) => {
        const reservations: GeneratedMatch[] = rows
          .filter(({ match_key, round_no }) => match_key.startsWith('swiss:') && round_no > 1)
          .map(({ match_key, round_no }) => ({
            key: match_key, round: round_no, a: { kind: 'bye' }, b: { kind: 'bye' }, reserved: true,
          }));
        return {
          stageOrder: stage.stageOrder,
          config: stage.config,
          matches: [...bracket.matches, ...reservations].map((match) => ({
            ...match, key: matchRef(stage.id, match.key),
          })),
        };
      })));

  const courtSharing = { mode: 'alternate', fillIdleCourts: false } as const;
  const fallbackResources = fixtureSchedule({ courtCount: 4, dayEndMinute: 720 });
  const fallbackOptions = toScheduleOptions({ ...fallbackResources, courtSharing }, null);
  const config: StageConfig = {
    format: 'swiss', pointsToWin: 13, roundCount: 3,
    time: { mode: 'timed', minutes: 50, bufferMinutes: 10 },
  };
  const fallbackDivisions = [4, 3].map((perRound, index) => {
    const divisionId = `division-${index}`;
    const matches = Array.from({ length: 3 }, (_unused, roundIndex) =>
      Array.from({ length: perRound }, (_slot, matchIndex): GeneratedMatch => {
        const key = `${divisionId}:r${roundIndex + 1}:m${matchIndex + 1}`;
        return {
          key,
          round: roundIndex + 1,
          a: roundIndex === 0 ? { kind: 'team', teamId: `${key}-a` } : { kind: 'bye' },
          b: roundIndex === 0 ? { kind: 'team', teamId: `${key}-b` } : { kind: 'bye' },
          ...(roundIndex === 0 ? {} : { reserved: true }),
        };
      })).flat();
    return {
      divisionId, order: index + 1, courtNos: [1, 2, 3, 4], dayIndexes: [0],
      stages: [{ stageOrder: 1, config, matches }],
    };
  });
  const fallbackRosters = fallbackDivisions.map(({ divisionId }, index) =>
    Array.from({ length: index === 0 ? 8 : 6 }, (_unused, teamIndex) => ({
      id: `${divisionId}-team-${teamIndex + 1}`, name: `Team ${teamIndex + 1}`,
    })));
  generation.push({
    name: 'alternate-fallback',
    input: {
      tournamentId: 'fallback',
      resources: { ...fallbackResources, courtSharing },
      drawSnapshots: Object.fromEntries(fallbackDivisions.map(({ divisionId }, index) => [
        `${divisionId}-swiss`, drawSwissOrder(fallbackRosters[index], () => 0.5),
      ])),
      divisions: fallbackDivisions.map(({ divisionId, order, courtNos }, index) => ({
        division: fixtureDivisionWith(fallbackResources.days, {
          id: divisionId, name: divisionId, divisionOrder: order, courtNos,
        }),
        stages: [{
          id: `${divisionId}-swiss`, divisionId, stageOrder: 1, name: 'Swiss',
          format: 'swiss', status: 'draft', config,
        }],
        roster: fallbackRosters[index],
      })),
    },
  });

  const scheduler: Array<{ name: string; args: Parameters<typeof scheduleMatches> }> = [
    { name: 'seed-test-all', args: [scaleDivisions, testAllOptions] },
    ...generation.slice(1, 5).map(({ name, input }) => ({
      name,
      args: [
        scaleDivisions.filter(({ divisionId }) => divisionId === input.divisions[0].division.id),
        testAllOptions,
      ] satisfies Parameters<typeof scheduleMatches>,
    })),
    { name: 'alternate-fallback', args: [fallbackDivisions, fallbackOptions] },
    {
      name: 'retained-batch',
      args: [
        scaleDivisions.filter(({ divisionId }) => divisionId === target.division.id),
        testAllOptions,
        { courts: [{ court: 1, start: 480, end: 540 }], teams: [], courtGaps: true },
      ],
    },
  ];
  return { scheduler, generation };
}

export function buildPinnedBaseline() {
  const { scheduler, generation } = pinnedBaselineCases();
  const placed = scheduler.map(({ name, args }) => ({ name, outcome: scheduleMatches(...args) }));
  if (!placed.find(({ name }) => name === 'alternate-fallback')?.outcome.fillFallback) {
    throw new Error('The fixture must exercise the alternate fallback.');
  }
  const generated = generation.map(({ name, input }) => {
    const outcome = generateTournamentSchedule(input);
    if (name === 'alternate-fallback') {
      const fallback = outcome.ok ? outcome.fillFallback : 'diagnostics' in outcome && outcome.diagnostics?.fillFallback;
      if (!fallback) throw new Error('The generation fixture must also exercise the alternate fallback.');
    } else if (!outcome.ok) {
      throw new Error(`${name}: ${outcome.error}`);
    }
    return { name, outcome };
  });
  return { scheduler: placed, generation: generated };
}
