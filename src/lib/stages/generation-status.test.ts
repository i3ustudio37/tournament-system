import { describe, expect, it } from 'vitest';

import {
  classifyGeneration,
  generateBarModel,
  listDivisionNames,
  NO_DIVISION_TO_GENERATE_ERROR,
  parseBatchMode,
  resolveBatchTargets,
  stagesWithMatchesOf,
  type DivisionGenerationStatus,
  type StatusOfDivision,
} from './generation-status';

const G: DivisionGenerationStatus = { state: 'generated', partial: false, checksFailed: false };
const R: DivisionGenerationStatus = { state: 'ready', partial: false, checksFailed: false };
const U: DivisionGenerationStatus = { state: 'unready', partial: false, checksFailed: false };

const named = (entries: Record<string, DivisionGenerationStatus>): StatusOfDivision[] =>
  Object.entries(entries).map(([name, generation]) => ({ id: `id-${name}`, name, generation }));

describe('classifyGeneration', () => {
  const covered = (...ids: string[]) => stagesWithMatchesOf(ids.map((stageId) => ({ stageId })));

  it('is generated only when every stage has a match row', () => {
    expect(classifyGeneration({ stageIds: ['s1', 's2'], stagesWithMatches: covered('s1', 's2'), checksPass: true }))
      .toEqual(G);
  });

  it('is ready when the four checks pass and nothing is generated', () => {
    expect(classifyGeneration({ stageIds: ['s1'], stagesWithMatches: covered(), checksPass: true })).toEqual(R);
  });

  it('is unready when a check fails and nothing is generated', () => {
    expect(classifyGeneration({ stageIds: ['s1'], stagesWithMatches: covered(), checksPass: false })).toEqual(U);
  });

  it('treats a partly generated division as ready (checks pass) and flags it', () => {
    expect(classifyGeneration({ stageIds: ['s1', 's2'], stagesWithMatches: covered('s1'), checksPass: true }))
      .toEqual({ state: 'ready', partial: true, checksFailed: false, firstMissingStageNo: 2 });
  });

  it('treats a partly generated division whose checks fail as unready and flags it', () => {
    expect(classifyGeneration({ stageIds: ['s1', 's2'], stagesWithMatches: covered('s2'), checksPass: false }))
      .toEqual({ state: 'unready', partial: true, checksFailed: false, firstMissingStageNo: 1 });
  });

  it('keeps a generated division generated when its checks stopped passing, and flags it', () => {
    expect(classifyGeneration({ stageIds: ['s1'], stagesWithMatches: covered('s1'), checksPass: false }))
      .toEqual({ state: 'generated', partial: false, checksFailed: true });
  });

  it('never calls a division without stages generated, and ignores other divisions\' stages', () => {
    expect(classifyGeneration({ stageIds: [], stagesWithMatches: covered('other'), checksPass: false })).toEqual(U);
    expect(classifyGeneration({ stageIds: ['s1'], stagesWithMatches: covered('other'), checksPass: true })).toEqual(R);
  });
});

describe('parseBatchMode', () => {
  it('accepts only ready and all', () => {
    expect(parseBatchMode('ready')).toBe('ready');
    expect(parseBatchMode('all')).toBe('all');
    for (const bad of ['', 'READY', 'everything', null, undefined, 1, ['ready']]) {
      expect(parseBatchMode(bad)).toBeNull();
    }
  });
});

describe('resolveBatchTargets', () => {
  it('ready: the ready divisions only, generated and unready ones are left alone', () => {
    expect(resolveBatchTargets('ready', named({ 公開組: G, 樂活組: R, 女子組: U, 青年組: R })))
      .toEqual({ ok: true, targetDivisionIds: ['id-樂活組', 'id-青年組'] });
  });

  it('ready: a partly generated ready division is a target (the whole division is redone)', () => {
    const partial: DivisionGenerationStatus = { state: 'ready', partial: true, checksFailed: false };
    expect(resolveBatchTargets('ready', [{ id: 'a', name: 'A', generation: partial }]))
      .toEqual({ ok: true, targetDivisionIds: ['a'] });
  });

  it('all: generated and ready divisions, never the unready', () => {
    expect(resolveBatchTargets('all', named({ 公開組: G, 樂活組: R, 女子組: U })))
      .toEqual({ ok: true, targetDivisionIds: ['id-公開組', 'id-樂活組'] });
  });

  it('all: refuses, naming the division, when a generated one no longer passes its checks', () => {
    const failing: DivisionGenerationStatus = { state: 'generated', partial: false, checksFailed: true };
    const result = resolveBatchTargets('all', [
      { id: 'a', name: '公開組', generation: G },
      { id: 'b', name: '女子組', generation: failing },
    ]);

    expect(result).toEqual({ ok: false, error: '「女子組」的檢查沒有通過，請先補齊或修改設定後再重新產生。' });
    // `ready` does not care about generated divisions at all.
    expect(resolveBatchTargets('ready', [{ id: 'b', name: '女子組', generation: failing }]).ok).toBe(false);
  });

  it('refuses when there is nothing to generate', () => {
    expect(resolveBatchTargets('ready', named({ 公開組: G, 女子組: U })))
      .toEqual({ ok: false, error: NO_DIVISION_TO_GENERATE_ERROR });
    expect(resolveBatchTargets('all', named({ 女子組: U }))).toEqual({ ok: false, error: NO_DIVISION_TO_GENERATE_ERROR });
  });
});

describe('listDivisionNames', () => {
  it('lists up to three names and abbreviates beyond that', () => {
    expect(listDivisionNames(['公開組', '樂活組'])).toBe('公開組、樂活組');
    expect(listDivisionNames(['甲', '乙', '丙'])).toBe('甲、乙、丙');
    expect(listDivisionNames(['女子組', '甲', '乙', '丙'])).toBe('女子組等 4 組');
  });
});

describe('generateBarModel (plan §5 table)', () => {
  it('G=0, R>0, U=0: generate the whole event', () => {
    const bar = generateBarModel(named({ 公開組: R, 樂活組: R }), false);
    expect(bar).toMatchObject({
      kind: 'generate_all',
      text: null,
      primary: { label: '產生整場賽程', action: { type: 'generate', mode: 'ready' }, disabled: false },
      secondary: null,
    });
  });

  it('G=0, R>0, U>0: generate the ready ones, the rest will fill the gaps later', () => {
    const bar = generateBarModel(named({ 公開組: R, 樂活組: R, 女子組: U }), false);
    expect(bar).toMatchObject({
      kind: 'generate_ready',
      text: '女子組尚未就緒，可以先產生另外 2 組；女子組之後補齊，會排進剩下的空檔',
      primary: { label: '產生公開組、樂活組賽程', action: { type: 'generate', mode: 'ready' } },
      secondary: null,
    });
  });

  it('G=0, R=0: a disabled generate button', () => {
    const bar = generateBarModel(named({ 女子組: U }), false);
    expect(bar).toMatchObject({
      kind: 'none_ready',
      text: '還沒有組別可以產生賽程，請先補齊檢查清單',
      primary: { label: '產生賽程', action: null, disabled: true },
      secondary: null,
    });
  });

  it('G>0, R>0: fill the gaps, with regenerate-all as the secondary action', () => {
    const bar = generateBarModel(named({ 公開組: G, 樂活組: G, 女子組: R }), false);
    expect(bar).toMatchObject({
      kind: 'fill_gaps',
      text: '公開組、樂活組已有賽程；女子組會排進剩下的空檔，不會移動已排好的場次',
      primary: { label: '把女子組補進空檔', action: { type: 'generate', mode: 'ready' } },
      secondary: { label: '全部重新產生', action: { type: 'generate', mode: 'all' } },
    });
  });

  it('G>0, R=0, U>0: go and complete the unready division', () => {
    const bar = generateBarModel(named({ 公開組: G, 樂活組: G, 女子組: U }), false);
    expect(bar).toMatchObject({
      kind: 'fix_unready',
      text: '公開組、樂活組已有賽程；女子組補齊後可以補進空檔（發布前每個組別都要有賽程）',
      primary: { label: '前往補齊女子組 →', action: { type: 'fix_unready' }, disabled: false },
      secondary: { label: '重新產生已排好的組別', action: { type: 'generate', mode: 'all' } },
    });
  });

  it('G>0, R=0, U=0: regenerate', () => {
    const bar = generateBarModel(named({ 公開組: G, 樂活組: G }), false);
    expect(bar).toMatchObject({
      kind: 'regenerate',
      text: null,
      primary: { label: '重新產生', action: { type: 'generate', mode: 'all' } },
      secondary: null,
    });
  });

  it('published: locked, whatever the divisions are', () => {
    const bar = generateBarModel(named({ 公開組: G, 女子組: R }), true);
    expect(bar).toMatchObject({
      kind: 'published',
      text: '已發布，設定已鎖定',
      primary: { action: null, disabled: true },
      secondary: null,
    });
  });

  it('abbreviates more than three names', () => {
    const bar = generateBarModel(named({ 公開組: G, 甲: R, 乙: R, 丙: R, 丁: R }), false);
    expect(bar.primary.label).toBe('把甲等 4 組補進空檔');
  });

  it('a ready division that will not fit is still ready: the button is unchanged', () => {
    // 「時間」不影響狀態：排不排得下只在按下去之後（或試排）才知道。
    const unfit = named({ 公開組: G, 女子組: R });
    expect(generateBarModel(unfit, false).primary.label).toBe('把女子組補進空檔');
  });
});
