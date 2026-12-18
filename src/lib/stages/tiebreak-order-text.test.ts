import { describe, expect, it } from 'vitest';
import { computeStandings, NEW_RR_ORDER_RULE, NEW_SWISS_ORDER_RULE, NEW_SWISS_TIEBREAK_RULE, type TiebreakRule } from '@/lib/engine';
import { formatTiebreakOrder, TIEBREAK_PRESETS } from '@/lib/engine/tiebreak-order';
import { printTiebreakLine } from '@/lib/print/tiebreak-line';
import { decidedByLabel, shortTiebreakSteps, shortTiebreakWords, standingDecidedByLabel, standingsIntro, tiebreakNote, tiebreakWords } from './ranking-text';

const relatedSteps = [
  { short: '相關積分', full: '相關隊伍積分', text: '只算相關隊伍彼此之間的比賽，得到的積分。' },
  { short: '相關商率', full: '相關隊伍商率', text: '只算相關隊伍彼此之間的比賽，得分除以失分。' },
  { short: '相關分差', full: '相關隊伍分差', text: '只算相關隊伍彼此之間的比賽，得分減失分。' },
  { short: '相關得分', full: '相關隊伍得分', text: '只算相關隊伍彼此之間的比賽，總得分。' },
];
const swissSteps = [
  { short: 'BHN', full: '對手勝場（BHN）' },
  { short: 'fBHN', full: '對手的對手勝場（fBHN）' },
  { short: '分差', full: '分差' },
];
const rrBye = '輪空算一勝，但不計得失分。';
const related = '積分相同時，比的是相關隊伍之間的成績。';
const oldSummaryEnd = '比序都相同時，依大會的加賽或抽籤結果；沒有結果就並列。';
const oldEnd = '比序全部用完仍然相同時，依主辦方記錄的加賽或抽籤結果排序；沒有紀錄的並列同一個名次。';

describe('A8 public tiebreak terminology and notes', () => {
  it.each([
    [NEW_RR_ORDER_RULE, '加賽'],
    ['rr-v1:rpt.rpr.rpd.rpf;end=lot', '抽籤'],
  ] as const)('describes the related-team list and its ending for %s', (rule, ending) => {
    const steps = [...relatedSteps.map(({ short, full }) => ({ short, full })), { short: ending, full: ending }];
    const words = ['積分', ...steps.map(({ full }) => full)];
    const end = `全部比完仍同分，依${ending}結果排；沒有結果就並列。`;
    for (const allowDraws of [false, true]) {
      expect(tiebreakWords(rule, allowDraws)).toEqual(words);
      expect(shortTiebreakSteps(rule, allowDraws)).toEqual(steps);
      expect(standingsIntro(rule, allowDraws)).toBe(`積分榜排名依序比較：${words.join(' → ')}。${related}${end}${rrBye}`);
      expect(tiebreakNote(rule)).toBe(end + rrBye);
      const points = allowDraws ? '積分：勝 3、和 1、負 0。' : '';
      expect(tiebreakNote(rule, false, { allowDraws, pointsToWin: 13 })).toBe(
        `${points}${relatedSteps.map(({ short, text }) => `${short}：${text}`).join('')}${end}`,
      );
    }
  });

  it('describes the remaining RR presets and a custom list', () => {
    const rows = [
      ['rr-v1:rpt.rpd.rpf;end=playoff', [relatedSteps[0], relatedSteps[2], relatedSteps[3]]],
      ['rr-v1:pr;end=playoff', [{ short: '商率', full: '全組商率' }]],
      ['rr-v1:pd.pf;end=playoff', [{ short: '分差', full: '全組分差' }, { short: '得分', full: '全組得分' }]],
      ['rr-v1:pd.rpt;end=playoff;from=rel-ratio', [{ short: '分差', full: '全組分差' }, relatedSteps[0]]],
      ['rr-v1:;end=playoff', []],
    ] as const;
    for (const [rule, terms] of rows) {
      expect(tiebreakWords(rule)).toEqual(['積分', ...terms.map(({ full }) => full), '加賽']);
      expect(shortTiebreakSteps(rule)).toEqual([...terms.map(({ short, full }) => ({ short, full })), { short: '加賽', full: '加賽' }]);
    }
    const rule = 'rr-v1:pd.pf;end=playoff';
    const end = '全部比完仍同分，依加賽結果排；沒有結果就並列。';
    expect(standingsIntro(rule)).toBe(`積分榜排名依序比較：積分 → 全組分差 → 全組得分 → 加賽。${end}${rrBye}`);
    expect(tiebreakNote(rule)).toBe(end + rrBye);
    expect(tiebreakNote(rule, false, { pointsToWin: 13 })).toBe(`分差：全組所有比賽，得分減失分。得分：全組所有比賽，總得分。${end}`);
    expect(standingsIntro('rr-v1:;end=lot')).toBe(`積分榜排名依序比較：積分 → 抽籤。全部比完仍同分，依抽籤結果排；沒有結果就並列。${rrBye}`);
  });

  it.each([[13, 7], [11, 6]])('describes Swiss field minima and the %i:%i bye', (pointsToWin, conceded) => {
    const rule = NEW_SWISS_ORDER_RULE;
    const words = ['勝場', ...swissSteps.map(({ full }) => full), '加賽'];
    const notes = '只算打完的比賽，全部輪次打完前是暫定。全部比完仍同分，依加賽結果排；沒有結果就並列。';
    const field = '自己輪空那輪，BHN 加全場最低勝場、fBHN 加全場最低 BHN；對手的輪空勝照算 1 勝。';
    const general = `${notes}輪空算一勝，輪空比分計入得失分（比分見賽制說明）。${field}`;
    expect(tiebreakWords(rule)).toEqual(words);
    expect(shortTiebreakSteps(rule)).toEqual([...swissSteps, { short: '加賽', full: '加賽' }]);
    expect(standingsIntro(rule)).toBe(`積分榜排名依序比較：${words.join(' → ')}。${general}`);
    expect(tiebreakNote(rule)).toBe(general);
    expect(tiebreakNote(rule, false, { pointsToWin })).toBe(
      `BHN：所有對手的勝場加總。fBHN：每個對手的「對手勝場」加總。${notes}輪空算一勝，記 ${pointsToWin}:${conceded}。${field}`,
    );
    expect(tiebreakNote('swiss-v3:pr.pf;end=lot')).not.toContain('暫定');
    expect(tiebreakNote(NEW_SWISS_TIEBREAK_RULE, false, { pointsToWin })).toBe(
      `BHN：對手的勝場加總。fBHN：每個對手的 BHN 加總。分差：得分減失分。只算打完的比賽，全部輪次打完前是暫定。${oldSummaryEnd}輪空算一勝，記 ${pointsToWin}:${conceded}。`,
    );
  });

  it.each([
    ['h2h-ratio-v1', NEW_RR_ORDER_RULE, relatedSteps],
    ['h2h-diff-v1', 'rr-v1:rpt.rpd.rpf;end=playoff', [relatedSteps[0], relatedSteps[2], relatedSteps[3]]],
    ['ratio-v1', 'rr-v1:pr;end=playoff', [{ short: '商率', text: '全組所有比賽，得分除以失分。' }]],
  ] as const)('Q3 renames %s while retaining its flexible recorded ending', (legacy, rule, steps) => {
    const isRelated = legacy !== 'ratio-v1';
    for (const allowDraws of [false, true]) {
      expect(tiebreakWords(legacy, allowDraws)).toEqual(tiebreakWords(rule, allowDraws));
      expect(shortTiebreakSteps(legacy, allowDraws)).toEqual(shortTiebreakSteps(rule, allowDraws));
      const words = tiebreakWords(rule).join(' → ');
      expect(standingsIntro(legacy, allowDraws)).toBe(
        `積分榜排名依序比較：${words}。${isRelated ? related : ''}${!isRelated || !allowDraws ? rrBye : ''}`,
      );
      expect(tiebreakNote(legacy)).toBe(isRelated ? oldEnd + rrBye : oldEnd);
      const legend = steps.map(({ short, text }) => `${short}：${text}`).join('');
      expect(tiebreakNote(legacy, false, { allowDraws, pointsToWin: 13 })).toBe(
        `${allowDraws ? '積分：勝 3、和 1、負 0。' : ''}${legend}${oldSummaryEnd}${isRelated ? rrBye : ''}`,
      );
    }
  });

  it('omits the re-comparison sentence from standings and notes for round-robin rules', () => {
    const presets = Object.values(TIEBREAK_PRESETS).filter((preset) => preset.kind === 'rr-v1');
    const rules: TiebreakRule[] = [
      ...presets.flatMap((preset) => [
        formatTiebreakOrder({ ...preset, end: 'playoff' }),
        formatTiebreakOrder({ ...preset, end: 'lot' }),
      ]),
      'h2h-ratio-v1', 'h2h-diff-v1', 'diff-v1',
    ];

    for (const rule of rules) {
      expect(tiebreakNote(rule), rule).not.toContain('只看彼此重新比');
      for (const allowDraws of [false, true]) {
        expect(standingsIntro(rule, allowDraws), rule).not.toContain('只看彼此重新比');
        expect(tiebreakNote(rule, false, { allowDraws }), rule).not.toContain('只看彼此重新比');
      }
    }
    expect(standingsIntro('diff-v1', true)).toContain('積分相同時，比的是同分隊伍之間的成績。');
  });

  it('labels ranking separators and records without changing the legacy primary separator', () => {
    const steps = ['headToHead', 'pointsRatio', 'pointsDiff', 'pointsFor', 'tieResolution', 'wins', 'points', 'unplayed'] as const;
    const q3 = [
      { rule: 'h2h-ratio-v1', asIs: ['對戰關係', '相關隊伍商率', '相關隊伍分差', '相關隊伍得分', '抽籤', null, null, null], renamed: '相關隊伍積分' },
      { rule: 'h2h-diff-v1', asIs: ['對戰關係', '相關隊伍商率', '相關隊伍分差', '相關隊伍得分', '抽籤', null, null, null], renamed: '相關隊伍積分' },
      { rule: 'ratio-v1', asIs: ['對戰關係', '商率', '小分差', '得分', '抽籤', null, null, null], renamed: '全組商率' },
    ] as const;
    for (const { rule, asIs, renamed } of q3) {
      const expected = [...asIs] as (string | null)[];
      expected[rule === 'ratio-v1' ? 1 : 0] = renamed;
      expect(steps.map((step) => decidedByLabel(rule, step, 'round_robin', 'lot'))).toEqual(expected);
    }
    const orderSteps = ['relatedPoints', 'relatedRatio', 'relatedDiff', 'relatedFor', 'pointsRatio', 'pointsDiff', 'pointsFor', 'wins', 'points'] as const;
    expect(orderSteps.map((step) => decidedByLabel(NEW_RR_ORDER_RULE, step)))
      .toEqual(['相關隊伍積分', '相關隊伍商率', '相關隊伍分差', '相關隊伍得分', '全組商率', '全組分差', '全組得分', null, null]);
    expect(decidedByLabel(NEW_SWISS_ORDER_RULE, 'opponentWins')).toBe('對手勝場（BHN）');
    expect(decidedByLabel(NEW_SWISS_ORDER_RULE, 'opponentsOpponentWins')).toBe('對手的對手勝場（fBHN）');
    expect(decidedByLabel(NEW_SWISS_ORDER_RULE, 'pointsDiff')).toBe('分差');
  });

  it.each([false, true])('labels the deciding RR criterion with draws=%s', (allowDraws) => {
    const teams = ['A', 'B', 'C', 'D'].map((id) => ({ id, name: id }));
    const scores = [
      ['A', 'B', 13, 5], ['A', 'C', 13, 7], ['A', 'D', 13, 5],
      ['B', 'C', 13, 3], ['D', 'B', 13, 7], ['C', 'D', 13, 10],
    ] as const;
    const matches = scores.map(([teamAId, teamBId, scoreA, scoreB]) => ({
      key: `${teamAId}-${teamBId}`, teamAId, teamBId, scoreA, scoreB,
    }));
    const rows = computeStandings(teams, matches, undefined, { rule: NEW_RR_ORDER_RULE, allowDraws });
    expect(rows.slice(0, 2).map((row) => [row.teamId, row.decidedBy, standingDecidedByLabel(NEW_RR_ORDER_RULE, row)])).toEqual([
      ['A', allowDraws ? 'points' : 'wins', null], ['B', 'relatedRatio', '相關隊伍商率'],
    ]);
  });
});

describe('A8 print and summary', () => {
  it.each([
    [NEW_RR_ORDER_RULE, '積分 → 相關積分 → 相關商率 → 相關分差 → 相關得分 → 加賽', '相關積分｜相關隊伍積分　相關商率｜相關隊伍商率　相關分差｜相關隊伍分差　相關得分｜相關隊伍得分'],
    ['rr-v1:rpt.rpr.rpd.rpf;end=lot', '積分 → 相關積分 → 相關商率 → 相關分差 → 相關得分 → 抽籤', '相關積分｜相關隊伍積分　相關商率｜相關隊伍商率　相關分差｜相關隊伍分差　相關得分｜相關隊伍得分'],
    ['rr-v1:pr;end=playoff', '積分 → 商率 → 加賽', '商率｜全組商率'],
    ['rr-v1:pd.pf;end=playoff', '積分 → 分差 → 得分 → 加賽', '分差｜全組分差　得分｜全組得分'],
    [NEW_SWISS_ORDER_RULE, '勝 → BHN → fBHN → 分差 → 加賽', 'BHN｜對手勝場（BHN）　fBHN｜對手的對手勝場（fBHN）'],
    ['diff-v1', '勝 → 分差 → 得分 → 兩隊對戰', '分差｜小分差（得分減失分）　兩隊對戰｜兩隊對戰成績'],
    ['swiss-v1:pd.pf;self=zero;opp=full', '勝 → 分差 → 得分', '分差｜得分減失分　得分｜總得分'],
  ] as const)('uses the prescribed primary, steps and legend for %s', (rule, line, legend) => {
    const format = rule.startsWith('swiss') ? 'swiss' : 'round_robin';
    expect(printTiebreakLine({ format, tiebreakRule: rule, allowDraws: false })).toEqual({ line: `比序：${line}`, legend });
    const [first, ...steps] = line.split(' → ');
    expect(shortTiebreakWords(rule)).toEqual([first === '勝' ? '勝場' : first, ...steps]);
  });

  it.each(['h2h-ratio-v1', 'h2h-diff-v1', 'ratio-v1'] satisfies TiebreakRule[])('prints points first for Q3 rule %s', (rule) => {
    expect(shortTiebreakWords(rule)[0]).toBe('積分');
    expect(printTiebreakLine({ format: 'round_robin', tiebreakRule: rule }).line).toMatch(/^比序：積分 → /);
  });
});
