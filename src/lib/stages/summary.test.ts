import { describe, expect, it } from 'vitest';

import type { StageConfig, StageFormat, TimeConfig, TimeMode } from '@/lib/engine';
import { NEW_SWISS_ORDER_RULE } from '@/lib/engine/tiebreak-order';
import { summaryStageItems } from '@/app/(app)/t/[id]/summary/summary-print-items';

import {
  buildDivisionSummaries,
  buildStageSummary,
  buildTournamentSummary,
  byeScoreItem,
  forfeitScoreItem,
  summaryForWeb,
  TIEBREAKERS,
  TIEBREAK_NOTE,
} from './summary';
import { readStageConfig, toStoredConfig } from './config';
import { standingsIntro, tiebreakNote } from './ranking-text';
import type { StageRecord } from './types';

const TIMED: TimeConfig = { mode: 'timed', minutes: 30, bufferMinutes: 10 };
const ENDS: TimeConfig = { mode: 'ends', endsLimit: 5, minutesPerEnd: 8, bufferMinutes: 10 };
const OPEN: TimeConfig = { mode: 'open', minutes: 45, bufferMinutes: 10 };
const SWISS_RULE = 'swiss-v2:ow.oow.pd;self=virtual;opp=full';

const TIME_BY_MODE: Record<TimeMode, TimeConfig> = { timed: TIMED, ends: ENDS, open: OPEN };

function stage(config: Partial<StageConfig> & { format: StageFormat }, order = 1): StageRecord {
  return {
    id: `stage-${order}`,
    stageOrder: order,
    name: `第 ${order} 階段`,
    format: config.format,
    config: { pointsToWin: 13, time: TIMED, ...config },
    divisionId: 'div-1',
    status: 'draft',
  };
}

function divisionStage(
  id: string,
  divisionId: string,
  config: Partial<StageConfig> & { format: StageFormat },
  order = 1,
): StageRecord {
  return { ...stage(config, order), id, divisionId };
}

/** Every item's value, joined, so a test can assert on the sheet as read. */
function text(summary: ReturnType<typeof buildStageSummary>): string {
  return [
    summary.formatLine,
    ...summary.items.map((item) => `${item.label}：${item.value}`),
    summary.grandFinal?.hint ?? '',
    summary.estimateNote ?? '',
  ].join('\n');
}

describe('forfeitScoreItem', () => {
  const config = stage({ format: 'single_elim' }).config;

  it.each([1, 7, 12])('formats a valid winning score of %s', (forfeitWinScore) => {
    expect(forfeitScoreItem({ ...config, forfeitWinScore })).toEqual({
      label: '棄權比分', value: `勝方 ${forfeitWinScore} 分、棄權方 0 分`,
    });
  });

  it.each([undefined, 0, 7.5, 13, 14, Number.MAX_SAFE_INTEGER + 1])('omits the score %s', (forfeitWinScore) => {
    expect(forfeitScoreItem({ ...config, forfeitWinScore })).toBeNull();
  });

  it('omits missing configs and non-finite targets', () => {
    expect(forfeitScoreItem(undefined)).toBeNull();
    expect(forfeitScoreItem({ ...config, forfeitWinScore: 7, pointsToWin: Infinity })).toBeNull();
  });

  it('shows a custom forfeiting score with the winning score at the target', () => {
    expect(forfeitScoreItem({ ...config, forfeitWinScore: 13, forfeitLoseScore: 0 })).toBeNull();
    expect(forfeitScoreItem({ ...config, forfeitLoseScore: 3 })).toEqual({
      label: '棄權比分', value: '勝方 13 分、棄權方 3 分',
    });
  });

  it.each([7, 8, -1, 2.5, '3', NaN, null])('omits invalid forfeiting score %s', (score) => {
    expect(forfeitScoreItem({ ...config, forfeitWinScore: 7, forfeitLoseScore: score as number })).toBeNull();
  });

  it('keeps the public stage summary items identical with and without an override', () => {
    const record = stage({ format: 'single_elim' });
    const custom = { ...record, config: { ...record.config, forfeitWinScore: 7 } };
    expect(buildStageSummary(custom).items).toEqual(buildStageSummary(record).items);
  });
});

describe('B3–B4 Swiss v3 bye score summary', () => {
  const record = stage({ format: 'swiss', tiebreakRule: NEW_SWISS_ORDER_RULE, forfeitWinScore: 11 });

  it.each([
    [{}, '13:7'],
    [{ byeLoseScore: 5 }, '13:5'],
    [{ byeWinScore: 5 }, '5:4'],
  ])('writes the effective stored bye score %j as %s only in summary notes', (scores, expected) => {
    const config = readStageConfig(toStoredConfig({ ...record.config, ...scores }), 'swiss');
    const nonSummary = '輪空算一勝，輪空比分計入得失分（比分見賽制說明）。自己輪空那輪，BHN 加全場最低勝場、fBHN 加全場最低 BHN；對手的輪空勝照算 1 勝。';
    expect(tiebreakNote(NEW_SWISS_ORDER_RULE, false, config)).toContain(`輪空算一勝，記 ${expected}。`);
    expect(buildStageSummary({ ...record, config }).tiebreakNote).toContain(`輪空算一勝，記 ${expected}。`);
    for (const note of [standingsIntro(config.tiebreakRule!), tiebreakNote(config.tiebreakRule!)]) {
      expect(note).toContain(nonSummary);
      expect(note).not.toMatch(/\d+[:：]\d+/);
    }
  });

  it('shows one-sided overrides and omits effective defaults and old rules', () => {
    const { config } = record;
    expect(byeScoreItem(config)).toBeNull();
    expect(byeScoreItem({ ...config, pointsToWin: 9, byeLoseScore: 5 })).toBeNull();
    expect(byeScoreItem({ ...config, tiebreakRule: SWISS_RULE, byeLoseScore: 5 })).toBeNull();
    expect(byeScoreItem({ ...config, byeWinScore: 0, byeLoseScore: 13 })).toBeNull();
    expect(byeScoreItem({ ...config, byeLoseScore: 5 })).toEqual({ label: '輪空比分', value: '得分 13、失分 5' });
    expect(byeScoreItem({ ...config, byeWinScore: 11 })).toEqual({ label: '輪空比分', value: '得分 11、失分 7' });
  });

  it('adds one print item next to the forfeit item only with a Swiss v3 override', () => {
    const items = (config: StageConfig) => {
      const source = { ...record, config };
      return summaryStageItems(buildStageSummary(source), source, undefined, undefined, { forPrint: true });
    };
    const defaults = items(record.config);
    const custom = items({ ...record.config, byeLoseScore: 5 });
    const forfeitIndex = defaults.findIndex(({ label }) => label === '棄權比分');
    expect(custom[forfeitIndex + 1]).toEqual({ label: '輪空比分', value: '得分 13、失分 5' });
    expect(custom.filter(({ label }) => label !== '輪空比分')).toEqual(defaults);
    expect(items({ ...record.config, tiebreakRule: SWISS_RULE, byeLoseScore: 5 })).toEqual(defaults);
  });
});

describe('summaryStageItems — forfeit score', () => {
  it.each([false, true])('adds one item before advancement when forPrint is %s', (forPrint) => {
    const record = stage({ format: 'single_elim', advanceCount: null });
    const custom = { ...record, config: { ...record.config, forfeitWinScore: 7 } };
    const summary = buildStageSummary(custom);
    const defaultItems = summaryStageItems(summary, record, undefined, undefined, { forPrint });
    expect(defaultItems.map(({ label }) => label)).toEqual(['輪次', '分數', '晉級', '時間']);

    const expected = [...defaultItems];
    expected.splice(2, 0, { label: '棄權比分', value: '勝方 7 分、棄權方 0 分' });
    expect(summaryStageItems(summary, custom, undefined, undefined, { forPrint })).toEqual(expected);
  });
});

// ---------------------------------------------------------------------------
// The four formats
// ---------------------------------------------------------------------------

describe('buildStageSummary — formats', () => {
  it('describes a grouped round robin by its group count', () => {
    const summary = buildStageSummary(stage({ format: 'round_robin', groupCount: 4 }));

    expect(summary.formatLabel).toBe('分組循環');
    expect(summary.formatLine).toBe('分成 4 組，同組每隊互打一場，依成績排名。');
    expect(summary.items).toContainEqual({ label: '分組', value: '4 組' });
    expect(summary.grandFinal).toBeNull();
  });

  it('says so when a round robin runs as a single table', () => {
    const summary = buildStageSummary(stage({ format: 'round_robin', groupCount: 1 }));

    expect(summary.items).toContainEqual({ label: '分組', value: '不分組' });
    expect(summary.formatLine).toBe('每隊和其他隊各打一場，依成績排名。');
  });

  it('describes a Swiss stage by its round count', () => {
    const summary = buildStageSummary(stage({ format: 'swiss', roundCount: 5 }));

    expect(summary.formatLabel).toBe('瑞士制');
    expect(summary.items).toContainEqual({ label: '輪次', value: '共 5 輪' });
    expect(summary.formatLine).toBe('每輪和成績相近的隊伍對戰，不會碰到同一隊兩次；輸了不淘汰，打完全部輪次依成績排名。');
  });

  it('describes single elimination, and does not invent a round count', () => {
    const summary = buildStageSummary(stage({ format: 'single_elim' }));

    expect(summary.formatLabel).toBe('單敗淘汰');
    expect(summary.formatLine).toBe('輸一場就淘汰，贏的晉級下一輪。');
    expect(summary.items).toContainEqual({
      label: '輪次',
      value: '輪數依參賽隊數決定，不足的位置輪空',
    });
    expect(summary.grandFinal).toBeNull();
  });

  it.each([
    ['none' as const, '不打冠軍賽', '勝部冠軍直接第 1 名'],
    ['single' as const, '單場決勝', '加賽一場定勝負'],
    ['reset' as const, '敗部需連勝兩場', '必須連贏勝部冠軍兩場'],
  ])('states the grand-final rule in force for double elimination (%s)', (mode, label, hint) => {
    const summary = buildStageSummary(stage({ format: 'double_elim', grandFinal: mode }));

    expect(summary.formatLabel).toBe('雙敗淘汰');
    expect(summary.items).toContainEqual({ label: '輪次', value: '輪數依參賽隊數決定，不足的位置輪空' });
    expect(summary.grandFinal?.label).toBe(label);
    expect(summary.grandFinal?.hint).toContain(hint);
  });

  it('keeps the winners and losers bracket champions in the ordinary double-elimination explanation on the web', () => {
    const summary = summaryForWeb(buildTournamentSummary([stage({ format: 'double_elim', grandFinal: 'single' })]));

    expect(summary.stages[0]?.formatLine).toBe(
      '輸兩場才淘汰；勝部冠軍和敗部冠軍打冠軍賽。',
    );
  });

  it('defaults a double-elimination stage with no grand-final setting to 不打冠軍賽', () => {
    const summary = buildStageSummary(stage({ format: 'double_elim' }));

    expect(summary.grandFinal?.label).toBe('不打冠軍賽');
  });
});

describe('buildStageSummary — grouped double elimination', () => {
  it('describes independent group brackets without a championship match', () => {
    const record = stage({ format: 'group_double_elim', groupCount: 3, advanceCount: 6 });
    const summary = buildStageSummary(record);
    const web = summaryForWeb(buildTournamentSummary([record]));

    expect(summary.formatLabel).toBe('分組雙敗淘汰');
    expect(summary.formatLine).toBe(
      '各組各打雙敗淘汰，輸兩場才淘汰；勝部冠軍為分組第 1 名，敗部冠軍為分組第 2 名，不打冠軍賽。',
    );
    expect(web.stages[0]?.formatLine).toBe(summary.formatLine);
    expect(summary.items).toContainEqual({ label: '分組', value: '3 組' });
    expect(summary.items).toContainEqual({
      label: '輪次',
      value: '各組輪數依組內參賽隊數決定，不足的位置輪空',
    });
    expect(summary.items).toContainEqual({
      label: '晉級',
      value: '共 6 隊晉級下一個階段，各組名額相同；總名額須可被組數整除',
    });
    expect(summary.grandFinal).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// The three time modes
// ---------------------------------------------------------------------------

describe('buildStageSummary — time modes', () => {
  it('gives a timed stage the actual limit, and calls its times exact', () => {
    const summary = buildStageSummary(stage({ format: 'round_robin', time: TIMED }));

    expect(summary.items).toContainEqual({ label: '分數', value: '先拿到 13 分者勝' });
    expect(summary.items).toContainEqual({ label: '時間', value: '每場限時 30 分鐘搶 13 分，時間到得分高者勝，同分加賽一局。' });
    expect(summary.estimated).toBe(false);
    expect(summary.estimateNote).toBeNull();
  });

  it.each([
    [0, false, '時間到得分高者勝，同分加賽一局。'],
    [2, false, '時間到再打 2 局，得分高者勝，同分加賽一局。'],
    [0, true, '時間到得分高者勝，同分記平手。'],
    [2, true, '時間到再打 2 局，得分高者勝，同分記平手。'],
  ] as const)('states the timed rule with %i extra ends and draws set to %s', (extraEnds, allowDraws, finish) => {
    const summary = buildStageSummary(stage({
      format: 'round_robin', pointsToWin: 11, time: { ...TIMED, extraEnds }, allowDraws,
    }));

    expect(summary.items).toContainEqual({ label: '分數', value: '先拿到 11 分者勝' });
    expect(summary.items).toContainEqual({ label: '時間', value: `每場限時 30 分鐘搶 11 分，${finish}` });
  });

  it('gives a fixed-ends stage both numbers, and calls its times estimates', () => {
    const summary = buildStageSummary(stage({ format: 'swiss', time: ENDS, pointsToWin: 11 }));

    expect(summary.items).toContainEqual({ label: '分數', value: '先拿到 11 分者勝' });
    expect(summary.items).toContainEqual({ label: '時間', value: '每場 5 局搶 11 分，局數到得分高者勝，同分加賽一局。' });
    expect(summary.estimated).toBe(true);
    expect(summary.estimateNote).toBeNull();
  });

  it('states that tied scores count as draws in a fixed-ends round robin with draws enabled', () => {
    const summary = buildStageSummary(stage({
      format: 'round_robin',
      allowDraws: true,
      time: { ...ENDS, endsLimit: 7, minutesPerEnd: 6 },
    }));

    expect(summary.items).toContainEqual({ label: '分數', value: '先拿到 13 分者勝' });
    expect(summary.items).toContainEqual({ label: '時間', value: '每場 7 局搶 13 分，局數到得分高者勝，同分記平手。' });
  });

  it('gives an open stage the points cap and keeps its estimated flag', () => {
    const summary = buildStageSummary(
      stage({ format: 'round_robin', time: OPEN, pointsToWin: 11 }),
    );

    expect(summary.items).toContainEqual({ label: '分數', value: '先拿到 11 分者勝' });
    expect(summary.items).toContainEqual({ label: '時間', value: '不限時搶 11 分，先拿到 11 分者勝。' });
    expect(summary.estimated).toBe(true);
  });

  const formats: StageFormat[] = ['round_robin', 'swiss', 'single_elim', 'double_elim', 'group_double_elim'];
  const modes: TimeMode[] = ['timed', 'ends', 'open'];

  it('states the points cap and a time rule for every format in every time mode', () => {
    for (const format of formats) {
      for (const mode of modes) {
        const summary = buildStageSummary(stage({ format, time: TIME_BY_MODE[mode] }));
        const rendered = text(summary);

        expect(rendered).toContain('先拿到 13 分');
        expect(summary.items.map((item) => item.label)).toEqual([
          ...(format === 'group_double_elim' ? ['分組', '輪次'] : [format === 'round_robin' ? '分組' : '輪次']),
          '分數',
          '時間',
          '晉級',
        ]);
        expect(summary.estimated).toBe(mode !== 'timed');
        expect(summary.estimateNote).toBeNull();
        expect(rendered).not.toContain('undefined');
        expect(rendered).not.toContain('NaN');
      }
    }
  });
});

// ---------------------------------------------------------------------------
// Advancement
// ---------------------------------------------------------------------------

describe('buildStageSummary — advancement', () => {
  it('says how many advance', () => {
    const summary = buildStageSummary(stage({ format: 'round_robin', advanceCount: 8 }));

    expect(summary.items).toContainEqual({ label: '晉級', value: '前 8 名晉級下一個階段' });
  });

  it('warns that leftover places cross the groups', () => {
    const summary = buildStageSummary(
      stage({ format: 'round_robin', groupCount: 3, advanceCount: 8 }),
    );

    expect(summary.items.find((item) => item.label === '晉級')?.value).toContain(
      '除不盡的名額',
    );
  });

  it('does not mention leftover places when they divide evenly (#93 W6)', () => {
    const summary = buildStageSummary(
      stage({ format: 'round_robin', groupCount: 2, advanceCount: 4 }),
    );

    expect(summary.items).toContainEqual({
      label: '晉級',
      value: '前 4 名晉級下一個階段',
    });
  });

  it('calls the last stage the last stage', () => {
    const record = stage({ format: 'single_elim', advanceCount: null });
    const summary = buildStageSummary(record);

    expect(summary.items).toContainEqual({
      label: '晉級',
      value: '這是最後一個階段，成績即為最終名次',
    });
    expect(summaryStageItems(summary, record)).toContainEqual({
      label: '晉級', value: '「第 1 階段」是最後一個階段，成績即為最終名次',
    });
    expect(summaryStageItems(summary, record, undefined, undefined, { forPrint: true })).toContainEqual({
      label: '晉級', value: '成績即為最終名次',
    });
  });

  it('names the next stage in the same division, even when stages arrive out of order', () => {
    const swiss = stage({ format: 'swiss', advanceCount: 16 });
    const next = { ...stage({ format: 'single_elim' }, 3), name: '16 強淘汰' };
    const { stages } = buildTournamentSummary([next, divisionStage('u13', 'div-2', { format: 'round_robin' }, 2), swiss]);
    const advancement = { label: '晉級', value: '前 16 名晉級 16 強淘汰' };

    expect(stages[0].items).toContainEqual(advancement);
    expect(summaryStageItems(stages[0], swiss, undefined, next)).toContainEqual(advancement);
  });

  it('keeps a next stage name that itself contains the legacy wording when printing', () => {
    const group = stage({ format: 'group_double_elim', groupCount: 3, advanceCount: 6 });
    const next = { ...stage({ format: 'single_elim' }, 2), name: '下一個階段（淘汰）' };
    const { stages } = buildTournamentSummary([group, next]);
    const advancement = { label: '晉級', value: '共 6 隊晉級 下一個階段（淘汰），各組名額相同；總名額須可被組數整除' };

    expect(stages[0].items).toContainEqual(advancement);
    expect(summaryStageItems(stages[0], group, undefined, next)).toContainEqual(advancement);
  });

  it('keeps the generic advancement when the next stage is missing from the division', () => {
    const { stages } = buildTournamentSummary([
      stage({ format: 'swiss', advanceCount: 16 }),
      divisionStage('other', 'div-2', { format: 'single_elim' }, 2),
    ]);

    expect(stages[0].items).toContainEqual({ label: '晉級', value: '前 16 名晉級下一個階段' });
  });
});

// ---------------------------------------------------------------------------
// The whole sheet
// ---------------------------------------------------------------------------

describe('buildTournamentSummary', () => {
  it('lists the stages in running order, not the order the rows arrived', () => {
    const summary = buildTournamentSummary([
      stage({ format: 'single_elim' }, 2),
      stage({ format: 'round_robin', groupCount: 2 }, 1),
    ]);

    expect(summary.stages.map((entry) => entry.stageOrder)).toEqual([1, 2]);
  });

  it('states the tiebreaker order that computeStandings actually applies', () => {
    const summary = buildTournamentSummary([stage({ format: 'round_robin' })]);

    expect(TIEBREAKERS).toEqual([
      '勝場數',
      '小分差（得分減失分）',
      '得分',
      '兩隊對戰成績',
    ]);
    expect(summary.tiebreakers).toEqual(['勝場', '分差', '得分', '兩隊對戰']);
    expect(summary.stages[0].tiebreakers).toEqual(summary.tiebreakers);
    expect(summary.tiebreakNote).toBe(`分差：得分減失分。兩隊對戰：兩隊對戰成績。${TIEBREAK_NOTE}`);
    expect(summary.tiebreakNote).toContain('並列同一個名次');
  });

  it('omits the tournament estimate note even when some stages are estimated', () => {
    const timedOnly = buildTournamentSummary([stage({ format: 'round_robin', time: TIMED })]);
    const mixed = buildTournamentSummary([
      stage({ format: 'round_robin', time: TIMED }, 1),
      stage({ format: 'single_elim', time: ENDS }, 2),
    ]);

    expect(timedOnly.estimateNote).toBeNull();
    expect(mixed.estimateNote).toBeNull();
  });

  it('is empty, not broken, for a tournament with no stages yet', () => {
    const summary = buildTournamentSummary([]);

    expect(summary.stages).toEqual([]);
    expect(summary.estimateNote).toBeNull();
    expect(summary.tiebreakers).toHaveLength(4);
  });
});

describe('round-robin summary tiebreak notes', () => {
  const oldResult = '依主辦方記錄的加賽或抽籤結果排序；沒有紀錄的並列同一個名次。';
  const newResult = '依大會的加賽或抽籤結果；沒有結果就並列。';
  const bye = '輪空算一勝，但不計得失分。';

  it.each([
    ['ratio-v1', false, `比序全部用完仍然相同時，${oldResult}`, `比序都相同時，${newResult}`],
    ['h2h-ratio-v1', false, `比序全部用完仍然相同時，${oldResult}${bye}`, `比序都相同時，${newResult}${bye}`],
    ['h2h-diff-v1', false, `比序全部用完仍然相同時，${oldResult}${bye}`, `比序都相同時，${newResult}${bye}`],
    ['diff-v1', true, `四項全部比完仍然相同的隊伍，${oldResult}${bye}`, `四項全部比完仍然相同的隊伍，${newResult}${bye}`],
  ] as const)('uses the revised tie result only in the %s summary', (rule, hasResolutions, oldCopy, newCopy) => {
    expect(tiebreakNote(rule, hasResolutions)).toBe(oldCopy);
    expect(tiebreakNote(rule, hasResolutions, {}).endsWith(newCopy)).toBe(true);
  });
});

describe('Swiss summary tiebreakers and notes', () => {
  it('uses the shared abbreviations and explains the active criteria and bye score in order', () => {
    const summary = buildTournamentSummary([stage({ format: 'swiss', tiebreakRule: SWISS_RULE })]);
    const words = ['勝場', 'BHN', 'fBHN', '分差'];
    const note =
      'BHN：對手的勝場加總。fBHN：每個對手的 BHN 加總。分差：得分減失分。' +
      '只算打完的比賽，全部輪次打完前是暫定。' +
      '比序都相同時，依大會的加賽或抽籤結果；沒有結果就並列。輪空算一勝，記 13:7。';

    expect(summary.tiebreakers).toEqual(words);
    expect(summary.tiebreakNote).toBe(note);
    expect(summary.stages[0]).toMatchObject({ tiebreakers: words, tiebreakNote: note });
    expect(tiebreakNote(SWISS_RULE)).toBe(
      '對手勝場與累進分只算已完成的比賽，全部輪次打完前為暫定。' +
      '比序全部用完仍然相同時，依主辦方記錄的加賽或抽籤結果排序；沒有紀錄的並列同一個名次。' +
      '輪空算一勝，標準比分計入得失分。13 分制記 13：7，其他分制以目標分數為得分，失分為目標分數的一半取整後加一。',
    );
  });

  it('shows the provisional note for progressive scores and uses this stage’s target score', () => {
    const summary = buildStageSummary(stage({
      format: 'swiss', pointsToWin: 10, tiebreakRule: 'swiss-v2:prog.pd;self=zero;opp=full',
    }));

    expect(summary.tiebreakers).toEqual(['勝場', '累進', '分差']);
    expect(summary.tiebreakNote).toContain('只算打完的比賽，全部輪次打完前是暫定。');
    expect(summary.tiebreakNote).toContain('輪空算一勝，記 10:6。');
    expect(summary.tiebreakNote).not.toContain('BHN');
  });

  it('keeps the v1 bye rule and omits the provisional note for score-only criteria', () => {
    const summary = buildStageSummary(stage({ format: 'swiss', tiebreakRule: 'swiss-v1:pd.pf;self=zero;opp=full' }));

    expect(summary.tiebreakNote).toBe(
      '分差：得分減失分。得分：總得分。' +
      '比序都相同時，依大會的加賽或抽籤結果；沒有結果就並列。輪空算一勝，但不計得失分。',
    );
  });
});

describe('buildDivisionSummaries', () => {
  it('groups by exact trusted division id and sorts each division independently', () => {
    const summaries = buildDivisionSummaries(
      [
        { id: 'division-b', divisionOrder: 2, name: '女子組' },
        { id: 'division-a', divisionOrder: 1, name: '公開組' },
      ],
      [
        divisionStage('b-stage-2', 'division-b', { format: 'single_elim' }, 2),
        divisionStage('a-stage-2', 'division-a', { format: 'single_elim' }, 2),
        divisionStage('b-stage-1', 'division-b', { format: 'round_robin' }, 1),
        divisionStage('a-stage-1', 'division-a', { format: 'round_robin' }, 1),
      ],
    );

    expect(summaries.map((summary) => summary.divisionId)).toEqual([
      'division-a',
      'division-b',
    ]);
    expect(summaries.map((summary) => summary.stages.map((entry) => entry.id))).toEqual([
      ['a-stage-1', 'a-stage-2'],
      ['b-stage-1', 'b-stage-2'],
    ]);
  });

  it('keeps trusted empty divisions visible', () => {
    const [summary] = buildDivisionSummaries(
      [{ id: 'division-empty', divisionOrder: 3, name: '新人組' }],
      [],
    );

    expect(summary).toMatchObject({
      divisionId: 'division-empty',
      divisionName: '新人組',
      stages: [],
    });
  });

  it('does not leak an orphan stage into another trusted division', () => {
    const [summary] = buildDivisionSummaries(
      [{ id: 'division-real', divisionOrder: 1, name: '公開組' }],
      [divisionStage('orphan', 'division-missing', { format: 'round_robin' })],
    );

    expect(summary.stages).toEqual([]);
  });
});
