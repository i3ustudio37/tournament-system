import { describe, expect, it } from 'vitest';

import {
  describeMatchKey,
  describeStageMatchKey,
  describeOccupancy,
  FORMAT_LABELS,
  formatStartTime,
  groupLetter,
  groupLabel,
  matchNumberLabel,
  stageFormatLabel,
} from './labels';
import { defaultStageConfig } from './config';
import type { StageRecord } from './types';

describe('describeMatchKey', () => {
  it('reads every key shape the generators emit', () => {
    expect(describeMatchKey('rr:g1:r3:m2')).toBe('A 組 · 第 3 輪 第 2 場');
    expect(describeMatchKey('swiss:r2:m5')).toBe('第 2 輪 第 5 場');
    expect(describeMatchKey('se:r1:m4')).toBe('第 1 輪 第 4 場');
    expect(describeMatchKey('de:wb:r2:m1')).toBe('勝部 · 第 2 輪 第 1 場');
    expect(describeMatchKey('de:lb:r3:m1')).toBe('敗部 · 第 3 輪 第 1 場');
    expect(describeMatchKey('de:gf:1')).toBe('冠軍賽');
    expect(describeMatchKey('de:gf:2')).toBe('冠軍賽 第 2 場');
    expect(describeMatchKey('pl:p3-4')).toBe('季軍賽');
    expect(describeMatchKey('pl:p5-8:s1')).toBe('5–8名賽');
    expect(describeMatchKey('pl:p5-8:s2')).toBe('5–8名賽');
    expect(describeMatchKey('pl:p5-6')).toBe('5–6名賽');
    expect(describeMatchKey('pl:p7-8')).toBe('7–8名賽');
    expect(describeMatchKey('pl:de:p5-6')).toBe('5–6名賽');
    expect(describeMatchKey('pl:de:p5-8:s1')).toBe('5–8名賽');
    expect(describeMatchKey('pl:de:p5-8:s2')).toBe('5–8名賽');
    expect(describeMatchKey('pl:de:p5-8:f')).toBe('5–6名賽');
    expect(describeMatchKey('pl:de:p5-8:t')).toBe('7–8名賽');
    expect(describeMatchKey('gde:g1:wb:r1:m1')).toBe('A 組 勝部第 1 輪第 1 場');
    expect(describeMatchKey('gde:g2:lb:r3:m2')).toBe('B 組 敗部第 3 輪第 2 場');
    expect(describeMatchKey('gde:g1:pl:p3-4')).toBe('A 組 3–4名賽');
    expect(describeMatchKey('gde:g2:pl:p5-8:s1')).toBe('B 組 5–8名賽');
    expect(describeMatchKey('gde:g2:pl:p5-8:s2')).toBe('B 組 5–8名賽');
    expect(describeMatchKey('gde:g2:pl:p5-8:f')).toBe('B 組 5–6名賽');
    expect(describeMatchKey('gde:g2:pl:p5-8:t')).toBe('B 組 7–8名賽');
  });

  it('returns an unrecognised key unchanged rather than hiding it', () => {
    expect(describeMatchKey('something:new')).toBe('something:new');
  });

  it.each([
    ['pl:de:p3-4', '3–4名賽'],
    ['pl:de:p9-16:s1', '9–16名賽'],
    ['pl:de:p9-12:s1', '9–12名賽'],
    ['pl:de:p13-16:s2', '13–16名賽'],
    ['pl:de:p9-12:f', '9–10名賽'],
    ['pl:de:p9-12:t', '11–12名賽'],
    ['pl:de:p5-7:f', '5–6名賽'],
    ['pl:', '名次賽'],
    ['pl:de:', '名次賽'],
    ['gde:g1:pl:', 'A 組 名次賽'],
  ])('names placement key %s as %s', (key, expected) => {
    expect(describeMatchKey(key)).toBe(expected);
  });
});

describe('FORMAT_LABELS', () => {
  it('labels grouped double elimination', () => {
    expect(FORMAT_LABELS.group_double_elim).toBe('分組雙敗淘汰');
  });
});

describe('stageFormatLabel (#93 W3)', () => {
  it('calls a one-group round robin plain 循環', () => {
    expect(stageFormatLabel('round_robin', 1)).toBe('循環');
    expect(stageFormatLabel('round_robin', undefined)).toBe('循環');
    expect(stageFormatLabel('round_robin', null)).toBe('循環');
  });

  it('keeps 分組循環 for two or more groups and every other format as is', () => {
    expect(stageFormatLabel('round_robin', 2)).toBe('分組循環');
    expect(stageFormatLabel('single_elim', undefined)).toBe('單敗淘汰');
    expect(stageFormatLabel('group_double_elim', 2)).toBe('分組雙敗淘汰');
  });

  it('leaves the contract table alone', () => {
    expect(FORMAT_LABELS.round_robin).toBe('分組循環');
  });
});

describe('groupLabel', () => {
  it('uses spreadsheet-style letters beyond Z', () => {
    expect(groupLabel(1)).toBe('A');
    expect(groupLabel(26)).toBe('Z');
    expect(groupLabel(27)).toBe('AA');
    expect(groupLabel(28)).toBe('AB');
  });
});

describe('groupLetter', () => {
  function stage(
    id: string,
    stageOrder: number,
    format: StageRecord['format'],
    groupCount = 1,
    divisionId = 'division-1',
  ): StageRecord {
    const config = defaultStageConfig(format);
    if (format === 'round_robin' || format === 'group_double_elim') config.groupCount = groupCount;
    return { id, divisionId, stageOrder, name: id, format, config, status: 'draft' };
  }

  it('continues group letters across grouped stages in the same division', () => {
    const stages = [
      stage('qualifying', 1, 'round_robin', 4),
      stage('quarter-final', 2, 'group_double_elim', 2),
      stage('final', 3, 'single_elim'),
      stage('other-division', 1, 'round_robin', 5, 'division-2'),
    ];

    expect(groupLetter(stages, 'quarter-final', 1)).toBe('E');
    expect(groupLetter(stages, 'quarter-final', 2)).toBe('F');
    expect(groupLetter(stages, 'final', 1)).toBe('G');
    expect(groupLetter(stages, 'other-division', 1)).toBe('A');
    expect(describeStageMatchKey('gde:g2:lb:r1:m1', stages, 'quarter-final'))
      .toBe('F 組 敗部第 1 輪第 1 場');
  });

  it('skips ungrouped stages and uses AA after 26 earlier groups', () => {
    const stages = [
      stage('groups', 1, 'round_robin', 26),
      stage('single-knockout', 2, 'single_elim'),
      stage('double-knockout', 3, 'double_elim'),
      stage('swiss', 4, 'swiss'),
      stage('later-groups', 5, 'group_double_elim', 2),
    ];

    expect(groupLetter(stages, 'later-groups', 1)).toBe('AA');
    expect(groupLetter(stages, 'later-groups', 2)).toBe('AB');
  });

  it('distinguishes the shared bronze-placement key by stage format', () => {
    const stages = [
      stage('single-knockout', 1, 'single_elim'),
      stage('double-knockout', 2, 'double_elim'),
    ];

    expect(describeStageMatchKey('pl:p3-4', stages, 'single-knockout')).toBe('季軍賽');
    expect(describeStageMatchKey('pl:p3-4', stages, 'double-knockout')).toBe('3–4名賽');
    expect(describeStageMatchKey('pl:p3-4', stages, 'missing-stage')).toBe('季軍賽');
  });
});

describe('matchNumberLabel', () => {
  it('omits numbers for automatic byes', () => {
    expect(matchNumberLabel(null)).toBeNull();
    expect(matchNumberLabel(12)).toBe('場次 12');
  });
});

describe('describeOccupancy', () => {
  it('shows the arithmetic behind a fixed number of ends', () => {
    expect(
      describeOccupancy({ mode: 'ends', endsLimit: 5, minutesPerEnd: 8, bufferMinutes: 10 }),
    ).toBe('5 局 × 8 分鐘 + 10 分鐘緩衝 = 每場地 50 分鐘');
  });

  it('marks an open-ended match as an estimate', () => {
    expect(describeOccupancy({ mode: 'open', minutes: 45, bufferMinutes: 10 })).toBe(
      '預估 45 分鐘 + 10 分鐘緩衝 = 每場地 55 分鐘',
    );
  });

  it('states a timed match without hedging', () => {
    expect(describeOccupancy({ mode: 'timed', minutes: 40, bufferMinutes: 10 })).toBe(
      '40 分鐘 + 10 分鐘緩衝 = 每場地 50 分鐘',
    );
  });
});

describe('formatStartTime', () => {
  it('hedges exactly when the clock time is an estimate', () => {
    expect(formatStartTime('10:30', true)).toBe('10:30');
    expect(formatStartTime('10:30', false)).toBe('約 10:30');
  });
});
