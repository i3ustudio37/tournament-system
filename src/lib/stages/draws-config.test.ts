import { writeFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { StageConfig, StageFormat, TimeConfig } from '@/lib/engine';
import { readStageFields } from '@/app/(app)/t/[id]/stages/StagePlanEditor';
import { readStageConfig, toStoredConfig, validateStageConfig } from './config';
import { parseStagePlanDraft } from './stage-plan';

vi.mock('@/app/(app)/t/[id]/stages/actions', () => ({
  applyStagePlan: vi.fn(), changeStageStructure: vi.fn(), editStage: vi.fn(),
  previewStageStructureChange: vi.fn(), removeStage: vi.fn(), reorderStage: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));

const timed: TimeConfig = { mode: 'timed', minutes: 30, bufferMinutes: 5 };
const ends: TimeConfig = { mode: 'ends', endsLimit: 4, minutesPerEnd: 5, bufferMinutes: 5 };
const rr: StageConfig = { format: 'round_robin', pointsToWin: 13, groupCount: 1, advanceCount: null, time: timed };
const drawConfig: StageConfig = { ...rr, allowDraws: true, time: { ...timed, extraEnds: 1 } };
const divisionId = 'f31b0000-0000-4000-8000-000000000021';
const item = (config: StageConfig) => ({ clientKey: 'rr', existingStageId: null, name: '循環賽', config });

// Same acceptance table as draws_test.sql (5)/(5b), including false/nonboolean keys.
const cases: [string, StageConfig, boolean][] = [
  ['RR timed draw + extraEnds 1', drawConfig, true],
  ['RR ends draw', { ...rr, allowDraws: true, time: ends }, true],
  ...(['swiss', 'single_elim'] as StageFormat[]).flatMap((format): [string, StageConfig, boolean][] => {
    const config: StageConfig = { format, pointsToWin: 13, advanceCount: null, time: timed,
      ...(format === 'swiss' ? { roundCount: 1 } : { placementScope: 2 }) };
    return [true, false].map((allowDraws) => [`${format} allowDraws ${allowDraws}`, { ...config, allowDraws }, false]);
  }),
  ['extraEnds 3', { ...rr, time: { ...timed, extraEnds: 3 } } as unknown as StageConfig, false],
  ['ends extraEnds', { ...rr, time: { ...ends, extraEnds: 1 } }, false],
  ['RR open draw', { ...rr, allowDraws: true, time: { ...timed, mode: 'open' } }, false],
  ['RR open false', { ...rr, allowDraws: false, time: { ...timed, mode: 'open' } }, true],
  ['nonboolean draw', { ...rr, allowDraws: 'true' } as unknown as StageConfig, false],
  ['extraEnds 0', { ...rr, time: { ...timed, extraEnds: 0 } }, true],
  ['extraEnds 2', { ...rr, time: { ...timed, extraEnds: 2 } }, true],
  ['open extraEnds', { ...drawConfig, time: { ...drawConfig.time, mode: 'open' } }, false],
  ['fraction extraEnds', { ...rr, time: { ...timed, extraEnds: 1.5 } } as unknown as StageConfig, false],
  ['negative extraEnds', { ...rr, time: { ...timed, extraEnds: -1 } } as unknown as StageConfig, false],
  ['string extraEnds', { ...rr, time: { ...timed, extraEnds: '1' } } as unknown as StageConfig, false],
  ['legacy RR', rr, true],
];

describe('draw configuration mirrors SQL (5)/(5b)', () => {
  it.each(cases)('%s', (_label, config, valid) => {
    expect(validateStageConfig('循環賽', config, { entrantCount: 4, isLastStage: true }).ok).toBe(valid);
    const parsed = parseStagePlanDraft(JSON.stringify({ divisionId, expectedRevision: 0, stages: [item(config)] }));
    expect(parsed.ok).toBe(valid);
    if (parsed.ok) expect(parsed.value.stages[0].config).toMatchObject(config);
  });

  it('round-trips the exact serializer config used by the local DB integration', () => {
    expect(toStoredConfig(drawConfig)).toEqual(drawConfig);
    expect(readStageConfig(toStoredConfig(drawConfig), 'round_robin')).toEqual(drawConfig);
    if (process.env.R10B_WRITE_CONFIG === '1') {
      writeFileSync('tmp-r10b/stage-config.json', `${JSON.stringify(toStoredConfig(drawConfig), null, 2)}\n`);
      console.log(JSON.stringify(toStoredConfig(drawConfig)));
    }
    const legacy = readStageConfig(rr, 'round_robin');
    expect(legacy.allowDraws).toBeUndefined();
    expect(legacy.time.extraEnds).toBeUndefined();
    // Stored capability survives an old update changing mode, as in SQL helper.
    expect(readStageConfig({ ...drawConfig, time: { ...timed, mode: 'open' } }, 'round_robin').allowDraws).toBe(true);
    expect(toStoredConfig({ ...drawConfig, format: 'swiss', time: { ...ends, extraEnds: 1 } })).not.toHaveProperty('allowDraws');
    expect(toStoredConfig({ ...drawConfig, time: { ...ends, extraEnds: 1 } })).not.toHaveProperty('time.extraEnds');
  });

  it('submits the two organizer fields into stage-plan config', () => {
    const form = new FormData();
    form.set('format', 'round_robin'); form.set('timeMode', 'timed');
    form.set('allowDraws', 'true'); form.set('extraEnds', '1');
    expect(readStageFields(item(rr), form, true).config).toMatchObject({ allowDraws: true, time: { extraEnds: 1 } });
    form.set('timeMode', 'ends');
    expect(readStageFields(item(rr), form, true).config).not.toHaveProperty('time.extraEnds');
    form.set('timeMode', 'open');
    expect(readStageFields(item(rr), form, true).config).not.toHaveProperty('allowDraws');
  });

});
