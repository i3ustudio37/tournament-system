import { describe, expect, it, vi } from 'vitest';

import { fixtureSchedule } from '@/lib/divisions/fixtures';
import { generateRoundRobin, type StageConfig } from '@/lib/engine';

import { planNextStageDraw } from './advance';
import { readStageConfig, validateStageInput } from './config';
import { generateTournamentSchedule } from './generate';
import { derivePlaceholderLabels, matchRef } from './schedule';
import { buildStagePlanPreview, parseStagePlanDraft } from './stage-plan';
import type { MatchRecord, StageRecord } from './types';

vi.mock(import('@/lib/engine/round-robin-cycles'), async (importOriginal) => ({
  ...await importOriginal(),
  ROUND_ROBIN_CYCLES_ENABLED: false,
}));

const resources = fixtureSchedule();
const [division] = resources.divisions;
const legacyConfig = {
  format: 'round_robin',
  groupCount: 1,
  pointsToWin: 13,
  time: { mode: 'timed', minutes: 30, bufferMinutes: 0 },
  advanceCount: null,
} satisfies StageConfig;
const storedConfig = { ...legacyConfig, cycleCount: 2 };
const teams = ['A', 'B', 'C'].map((id, index) => ({ id, name: id, seed: index + 1 }));
const singleCycleKeys = ['rr:g1:r1:m1', 'rr:g1:r2:m1', 'rr:g1:r3:m1'];

function stage(raw: unknown = storedConfig): StageRecord {
  return {
    id: '10000000-0000-4000-8000-000000000002',
    divisionId: division.id,
    stageOrder: 1,
    name: '決賽',
    format: 'round_robin',
    status: 'draft',
    config: readStageConfig(raw, 'round_robin'),
  };
}

function draftFor(config: StageConfig) {
  return JSON.stringify({
    divisionId: '10000000-0000-4000-8000-000000000001',
    expectedRevision: 0,
    stages: [{ clientKey: 'final', existingStageId: stage().id, name: '決賽', config }],
  });
}

describe('with the round-robin cycle feature disabled', () => {
  it('reads a stored double cycle as one and omits the key', () => {
    expect(stage().config).not.toHaveProperty('cycleCount');
    expect(stage().config).toEqual(stage(legacyConfig).config);
  });

  it('generates only one cycle even for a direct call with two cycles', () => {
    const bracket = generateRoundRobin(teams, storedConfig);
    expect(bracket.totalRounds).toBe(3);
    expect(bracket.matches.map(({ key }) => key)).toEqual(singleCycleKeys);
  });

  it('generates the same single-cycle tournament schedule for a stored double cycle', () => {
    const generate = (target: StageRecord) => generateTournamentSchedule({
      tournamentId: 'event',
      resources,
      divisions: [{ division, stages: [target], roster: teams }],
    });
    const result = generate(stage());
    if (!result.ok) throw new Error(result.error);
    expect(result.stages[0].bracket.totalRounds).toBe(3);
    expect(result.stages[0].rows.map((row) => row.match_key)).toEqual(singleCycleKeys);
    expect(result).toEqual(generate(stage(legacyConfig)));
  });

  it('derives only single-cycle schedule labels from the stored stage config', () => {
    const source = {
      ...stage(legacyConfig), id: 'source', name: '預賽', config: { ...legacyConfig, advanceCount: 3 },
    } satisfies StageRecord;
    const target = { ...stage(), stageOrder: 2 };
    const labels = derivePlaceholderLabels([source, target]);
    expect([...labels.keys()]).toEqual(singleCycleKeys.map((key) => matchRef(target.id, key)));
    expect(labels.get(matchRef(target.id, singleCycleKeys[0]))).toEqual({
      a: '「預賽」第 2 名', b: '「預賽」第 3 名',
    });
    expect(labels).toEqual(derivePlaceholderLabels([source, { ...target, config: stage(legacyConfig).config }]));
  });

  it('fills the single-cycle fixtures after advancement into the stored stage', () => {
    const target = { ...stage(), stageOrder: 2 };
    const matches: MatchRecord[] = singleCycleKeys.map((matchKey, index) => ({
      id: `match-${index + 1}`,
      stageId: target.id,
      matchKey,
      roundNo: index + 1,
      groupNo: 1,
      teamAId: null,
      teamBId: null,
      scoreA: null,
      scoreB: null,
      matchNo: index + 1,
      courtNo: null,
      scheduledAt: null,
      exactTime: true,
      conditional: false,
      status: 'pending',
    }));
    const order = teams.map(({ id }) => id);
    const result = planNextStageDraw({
      tournamentId: 'event',
      stage: target,
      matches,
      order,
      teamNames: new Map(teams.map(({ id, name }) => [id, name])),
    });
    if (!result.ok) throw new Error(result.error);
    expect(result.value.fills.map(({ matchKey, teamAId, teamBId }) => [matchKey, teamAId, teamBId]))
      .toEqual([
        ['rr:g1:r1:m1', 'B', 'C'],
        ['rr:g1:r2:m1', 'A', 'C'],
        ['rr:g1:r3:m1', 'A', 'B'],
      ]);
  });

  it('previews a stored double cycle as one after reading and validating the draft', () => {
    const parsed = parseStagePlanDraft(draftFor(stage().config));
    if (!parsed.ok) throw new Error(parsed.error);
    const preview = buildStagePlanPreview(parsed.value, 3);
    expect(preview.errors).toEqual([]);
    expect(preview.stages[0]).toMatchObject({ matchCount: 3, playableMatchCount: 3, totalRounds: 3 });
  });

  it('rejects a form or draft requesting two cycles', () => {
    expect(validateStageInput({
      name: '決賽',
      format: 'round_robin',
      cycleCount: 2,
      pointsToWin: '13',
      groupCount: '1',
      advanceCount: '',
      roundCount: '',
      grandFinal: '',
      timeMode: 'timed',
      minutes: '30',
      endsLimit: '',
      minutesPerEnd: '',
      bufferMinutes: '0',
    }, { entrantCount: 3, isLastStage: true })).toEqual({
      ok: false, field: 'cycleCount', error: '「循環次數」目前只能設定為 1。',
    });
    expect(parseStagePlanDraft(draftFor(storedConfig))).toEqual({
      ok: false, error: '階段規劃資料不正確，請重新整理後再試一次。',
    });
  });
});
