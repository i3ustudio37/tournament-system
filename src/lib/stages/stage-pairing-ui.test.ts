import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { StageFormat } from '@/lib/engine';
import { defaultStageConfig, validateStagePlanConfig, type StageContext } from './config';
import { applyPlanPairingRules } from './plan-pairing-rules';
import type { StagePlanItem } from './stage-plan';
import { byeChoiceErrors, pairingFormValues, pairingUi, planStageContext } from '@/app/(app)/t/[id]/stages/stage-pairing-ui';
import { readStageFields, StagePlanEditor } from '@/app/(app)/t/[id]/stages/StagePlanEditor';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/app/(app)/t/[id]/stages/actions', () => ({ applyStagePlan: vi.fn(), editStage: vi.fn(), removeStage: vi.fn(), reorderStage: vi.fn(), changeStageStructure: vi.fn(), redrawStage: vi.fn(), adjustStageDraw: vi.fn() }));

function context(count = 8, sourceFormat: StageFormat = 'round_robin'): StageContext {
  return { entrantCount: count, isLastStage: true, sourceEntrantCount: 16,
    sourceConfig: { ...defaultStageConfig(sourceFormat), groupCount: 4, advanceCount: count } };
}
const item = (existingStageId: string | null, config = defaultStageConfig('single_elim')): StagePlanItem => ({ clientKey: existingStageId ?? 'new', existingStageId, name: '決賽', config });
describe('advancement pairing UI contract', () => {
  it.each(['single_elim', 'double_elim'] as const)('shows %s only for a grouped predecessor', (format) => {
    for (const source of ['round_robin', 'group_double_elim'] as const) expect(pairingUi(format, context(8, source), {}, false, false).visible).toBe(true);
    expect(pairingUi(format, context(8, 'swiss'), {}, false, false).visible).toBe(false);
    expect(pairingUi(format, { entrantCount: 8, isLastStage: true }, {}, false, false).visible).toBe(false);
    expect(pairingUi(format, { ...context(), sourceConfig: { ...context().sourceConfig!, groupCount: 1 } }, {}, false, false).visible).toBe(false);
  });
  it.each(['round_robin', 'swiss', 'group_double_elim'] as const)('hides settings for target %s', (format) => {
    expect(pairingUi(format, context(), {}, false, false).visible).toBe(false);
  });
  it('independently gates stored pairing and bye keys, including locks', () => {
    expect(pairingUi('single_elim', context(), {}, false, false)).toMatchObject({ pairingEditable: true, byeEditable: true });
    expect(pairingUi('single_elim', context(), {}, true, false)).toMatchObject({ pairingEditable: false, byeEditable: false, pairingRule: 'avoid-v1' });
    expect(pairingUi('single_elim', context(), { pairingRule: 'draw-v1' }, true, false)).toMatchObject({ pairingEditable: true, byeEditable: false });
    expect(pairingUi('single_elim', context(6), { byeRule: 'draw' }, true, false)).toMatchObject({ pairingEditable: false, byeEditable: true });
    expect(pairingUi('single_elim', context(6), { pairingRule: 'draw-v1', byeRule: 'draw' }, true, true)).toMatchObject({ pairingEditable: false, byeEditable: false });
  });
  it('defaults to crossover for powers of two and draw for six incoming qualifiers', () => {
    expect(pairingUi('single_elim', context(), {}, false, false)).toMatchObject({ needsByes: false, crossoverDisabled: false, pairingRule: 'crossover-v1' });
    expect(pairingUi('single_elim', context(6), {}, false, false)).toMatchObject({ needsByes: true, crossoverDisabled: true, pairingRule: 'draw-v1', nextRank: 2 });
    expect(pairingUi('single_elim', { ...context(6), entrantCount: 8 }, {}, false, false).needsByes).toBe(true);
  });
  it('submits only present editable keys and clears an existing bye rule on power-of-two input', () => {
    expect(pairingFormValues(pairingUi('single_elim', context(6), {}, false, false), 'draw-v1', 'fill-best-next')).toEqual({ pairingRule: 'draw-v1', byeRule: 'fill-best-next' });
    expect(pairingFormValues(pairingUi('single_elim', context(6), { pairingRule: 'draw-v1' }, true, false), 'draw-v1', 'draw')).toEqual({ pairingRule: 'draw-v1' });
    expect(pairingFormValues(pairingUi('single_elim', context(6), {}, true, false), 'draw-v1', 'draw')).toEqual({});
    expect(pairingFormValues(pairingUi('single_elim', context(), { pairingRule: 'draw-v1', byeRule: 'draw' }, true, false), 'draw-v1', 'draw')).toEqual({ pairingRule: 'draw-v1', byeRule: '' });
    expect(pairingFormValues(pairingUi('single_elim', context(6), { pairingRule: 'draw-v1', byeRule: 'draw' }, true, true), 'draw-v1', 'draw')).toEqual({});
  });
  it('writes the new form choice into plan JSON and passes real validation', () => {
    const data = new FormData(); data.set('pairingRule', 'draw-v1'); data.set('byeRule', 'fill-best-next');
    const stage = readStageFields(item(null), data, true, context(6));
    expect(JSON.parse(JSON.stringify(stage)).config).toMatchObject({ pairingRule: 'draw-v1', byeRule: 'fill-best-next' });
    expect(validateStagePlanConfig(stage.name, stage.config, context(6), true).ok).toBe(true);
    const noBye = readStageFields(item(null), new FormData(), true, context(6));
    expect(validateStagePlanConfig(noBye.name, noBye.config, context(6), true)).toMatchObject({ ok: false, field: 'byeRule' });
  });
  it('preserves missing stored keys even when a crafted form sends them', () => {
    const legacy = defaultStageConfig('single_elim'); delete legacy.pairingRule;
    const data = new FormData(); data.set('pairingRule', 'draw-v1'); data.set('byeRule', 'draw');
    const result = readStageFields(item('stored', legacy), data, true, context(6));
    expect(result.config.pairingRule).toBeUndefined(); expect(result.config.byeRule).toBeUndefined();
  });
  it('keeps explicitly edited rules and omits legacy keys in the autosave JSON', () => {
    const stored = item('stored', { ...defaultStageConfig('single_elim'), pairingRule: 'crossover-v1' });
    const edited = item('stored', { ...stored.config, pairingRule: 'draw-v1', byeRule: 'draw' });
    const fresh = item(null, { ...edited.config, byeRule: 'fill-best-next' });
    const draft = applyPlanPairingRules(
      { divisionId: 'd', expectedRevision: 7, stages: [edited, fresh] },
      [{ id: 'stored', config: stored.config }],
    );
    const sent = JSON.parse(JSON.stringify(draft));
    expect(sent.stages[0].config.pairingRule).toBe('draw-v1');
    expect(sent.stages[0].config).not.toHaveProperty('byeRule');
    expect(sent.stages[1].config).toMatchObject({ pairingRule: 'draw-v1', byeRule: 'fill-best-next' });
    expect(edited.config.byeRule).toBe('draw');
  });
  it('creates context from loaded plan input counts and renders inline pairing state when expanded', () => {
    const source = item('source', { ...defaultStageConfig('round_robin'), groupCount: 4, advanceCount: 6 });
    const target = item('target', { ...defaultStageConfig('single_elim'), pairingRule: 'draw-v1', byeRule: 'draw' });
    expect(planStageContext([source, target], 1, 16)).toEqual(context(6));
    const html = renderToStaticMarkup(createElement(StagePlanEditor, {
      tournamentId: 't',
      divisionId: 'd',
      divisionName: '公開組',
      rosterCount: 16,
      expectedRevision: 7,
      initialStages: [source, target],
      initialSelectedStageId: 'target',
      initialAdvancedOpen: true,
      locked: true,
      previewOnly: true,
    }));
    expect(html).toContain('階段規劃已鎖定');
    expect(html).toContain('晉級配對');
    expect(html).toContain('隨機抽籤');
    expect(html).toContain('輪空處理');
  });
});

describe('bye choices offered only when the server would accept them', () => {
  const groupedContext = (source: StageContext['sourceConfig'], sourceEntrantCount: number): StageContext => ({
    entrantCount: source?.advanceCount ?? null, isLastStage: false, sourceConfig: source, sourceEntrantCount,
  });

  it('rejects both choices when empty slots outnumber the source groups', () => {
    const source = { ...defaultStageConfig('round_robin'), groupCount: 2, advanceCount: 10 };
    const errors = byeChoiceErrors('single_elim', groupedContext(source, 20));
    expect(errors.draw).toContain('輪空數量超過分組冠軍數');
    expect(errors['fill-best-next']).toContain('補位數量超過分組數');
  });

  it('rejects best-next filling when a grouped double elimination never decides that rank', () => {
    const source = { ...defaultStageConfig('group_double_elim'), groupCount: 3, advanceCount: 6, placementScope: 2 as const };
    const errors = byeChoiceErrors('double_elim', groupedContext(source, 12));
    expect(errors.draw).toBeUndefined();
    expect(errors['fill-best-next']).toContain('無法決定每組第 3 名');
  });

  it('accepts both choices for a valid grouped source', () => {
    const source = { ...defaultStageConfig('round_robin'), groupCount: 4, advanceCount: 12 };
    expect(byeChoiceErrors('single_elim', groupedContext(source, 32))).toEqual({});
  });
});
