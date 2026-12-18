import draw from './draw-input.json';
import { scheduleMatches } from '@/lib/engine/scheduler';
import { generateTournamentSchedule, type GenerationInput } from '@/lib/stages/generate';
import { toDivisionSchedule, toScheduleOptions } from '@/lib/stages/types';
import { pinnedBaselineCases } from './pinned-baseline';

export const courtSharingModes = [
  { name: 'sequential', policy: { mode: 'sequential', fillIdleCourts: true } },
  { name: 'alternate-fill', policy: { mode: 'alternate', fillIdleCourts: true } },
  { name: 'alternate-no-fill', policy: { mode: 'alternate', fillIdleCourts: false } },
] as const;

export function f3bUnpinnedDatasets() {
  const seed = pinnedBaselineCases();
  const seedInput = seed.generation[0].input;
  const [seedDivisions] = seed.scheduler[0].args;

  const original = structuredClone(draw.input) as GenerationInput;
  const shared: GenerationInput = {
    ...original,
    resources: {
      ...original.resources,
      days: original.resources.days.map((day, index) => index === 1 ? { ...day, endMinute: 1140 } : day),
    },
    divisions: original.divisions.map((entry, index) => index === 2 ? {
      ...entry, division: { ...entry.division, courtNos: [1, 2, 3, 4, 5, 6, 7, 8] },
    } : entry),
  };

  return [
    { name: 'seed-test-all', input: seedInput, divisions: seedDivisions },
    ...[
      { name: 'starfield', input: original },
      { name: 'starfield-shared', input: shared },
    ].map(({ name, input }) => ({
      name,
      input,
      divisions: input.divisions.map(({ division }, index) => toDivisionSchedule(
        input.resources, division, structuredClone(draw.stages[index]) as Parameters<typeof toDivisionSchedule>[2],
      )),
    })),
  ];
}

export function f3bUnpinnedCases() {
  return f3bUnpinnedDatasets().flatMap(({ name, input, divisions }) =>
    courtSharingModes.map(({ name: mode, policy }) => {
      const resources = { ...input.resources, courtSharing: policy };
      return {
        name: `${name}/${mode}`,
        input: { ...input, resources },
        divisions,
        options: toScheduleOptions(resources, null),
      };
    }));
}

export function buildF3bUnpinnedBaseline(engineCommit: string) {
  const cases = f3bUnpinnedCases();
  return {
    engineCommit,
    scheduler: cases.map(({ name, divisions, options }) => {
      const outcome = scheduleMatches(divisions, options);
      if (outcome.unplaced.length > 0) throw new Error(`${name} did not fit in the scheduler`);
      return { name, outcome };
    }),
    generation: cases.map(({ name, input }) => {
      const outcome = generateTournamentSchedule(input);
      if (!outcome.ok) throw new Error(`${name}: ${outcome.error}`);
      return { name, outcome };
    }),
  };
}
