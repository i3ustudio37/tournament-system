/** #67 B1: Swiss ranking rules in words. */
import { describe, expect, it } from 'vitest';

import { NEW_SWISS_TIEBREAK_RULE, SWISS_TEMPLATE_RULES, templateOf, type TiebreakRule } from '@/lib/engine';

import {
  SWISS_TEMPLATE_OPTIONS,
  decidedByLabel,
  standingDecidedByLabel,
  standingsIntro,
  tiebreakNote,
  tiebreakRuleOf,
  tiebreakWords,
} from './ranking-text';

const OPPONENT_WINS = SWISS_TEMPLATE_RULES['opponent-wins'];

describe('tiebreakRuleOf', () => {
  it('reads a Swiss stage key', () => {
    expect(tiebreakRuleOf({ format: 'swiss', tiebreakRule: OPPONENT_WINS })).toBe(OPPONENT_WINS);
    expect(tiebreakRuleOf({ format: 'swiss' })).toBe('diff-v1');
  });

  it('treats a value the format does not allow as diff-v1', () => {
    expect(tiebreakRuleOf({ format: 'swiss', tiebreakRule: 'h2h-ratio-v1' })).toBe('diff-v1');
    expect(tiebreakRuleOf({ format: 'swiss', tiebreakRule: 'swiss-v1:ow.ow;self=zero;opp=full' })).toBe('diff-v1');
    expect(tiebreakRuleOf({ format: 'round_robin', tiebreakRule: OPPONENT_WINS })).toBe('diff-v1');
    expect(tiebreakRuleOf({ format: 'round_robin', tiebreakRule: 'h2h-diff-v1' })).toBe('h2h-diff-v1');
    expect(tiebreakRuleOf({ format: 'single_elim', tiebreakRule: 'h2h-diff-v1' })).toBe('diff-v1');
  });
});

describe('Swiss rule words', () => {
  it('describes the four V2 default levels with the existing Swiss wording', () => {
    expect(tiebreakWords(NEW_SWISS_TIEBREAK_RULE)).toEqual([
      '勝場數',
      '對手勝場（所有對手的勝場加總；自己輪空那輪當作對上和自己同勝場的對手，對手的輪空勝算 1）',
      '對手的對手勝場（每個對手的對手勝場加總）',
      '得失分差（得分減失分）',
    ]);
  });

  it('lists the picked steps with the bye options on the first opponent criterion', () => {
    expect(tiebreakWords(OPPONENT_WINS)).toEqual([
      '勝場數',
      '對手勝場（所有對手的勝場加總；自己輪空那輪算 0，對手的輪空勝算 1）',
      '得失分差（得分減失分）',
      '得分',
      '兩隊對戰成績',
    ]);
  });

  it('says the chess bye options', () => {
    expect(tiebreakWords(SWISS_TEMPLATE_RULES.chess)).toEqual([
      '勝場數',
      '對手勝場去最低（去掉最弱那一輪再加總；自己輪空那輪當作對上和自己同勝場的對手，對手的輪空勝算半個）',
      '對手勝場（所有對手的勝場加總）',
      '打敗對手的勝場（只加總被你打敗的對手的勝場）',
      '兩隊對戰成績',
    ]);
  });

  it('leaves the bye options out when no criterion reads opponents', () => {
    expect(tiebreakWords('swiss-v1:pd.pf;self=zero;opp=full')).toEqual(['勝場數', '得失分差（得分減失分）', '得分']);
  });

  it('notes the recorded play-off and the provisional opponent values', () => {
    expect(tiebreakNote(OPPONENT_WINS)).toBe(
      '對手勝場與累進分只算已完成的比賽，全部輪次打完前為暫定。' +
        '比序全部用完仍然相同時，依主辦方記錄的加賽或抽籤結果排序；沒有紀錄的並列同一個名次。' +
        '輪空算一勝，但不計得失分。',
    );
    expect(tiebreakNote('swiss-v1:pd.pf;self=zero;opp=full')).not.toContain('暫定');
  });

  it('gives V2 byes the complete standard-score explanation', () => {
    expect(tiebreakNote(NEW_SWISS_TIEBREAK_RULE)).toContain(
      '輪空算一勝，標準比分計入得失分。13 分制記 13：7，其他分制以目標分數為得分，失分為目標分數的一半取整後加一。',
    );
    expect(standingsIntro(NEW_SWISS_TIEBREAK_RULE)).toContain(tiebreakNote(NEW_SWISS_TIEBREAK_RULE));
    expect(tiebreakWords('diff-v1', false, 'swiss')).toEqual(['勝場數', '得失分差（得分減失分）', '得分', '兩隊對戰成績']);
  });

  it('builds the standings intro from the words and the note', () => {
    expect(standingsIntro(OPPONENT_WINS)).toBe(
      `積分榜排名依序比較：${tiebreakWords(OPPONENT_WINS).join(' → ')}。${tiebreakNote(OPPONENT_WINS)}`,
    );
  });

  it('keeps diff-v1 text unchanged', () => {
    expect(tiebreakWords('diff-v1')).toEqual(['勝場數', '小分差（得分減失分）', '得分', '兩隊對戰成績']);
    expect(standingsIntro('diff-v1')).toBe(
      '積分榜排名依序比較：勝場數 → 小分差（得分減失分）→ 得分 → 兩隊對戰結果。 ' +
        '全部相同的隊伍並列同一個名次。輪空算一勝，但不計得失分。',
    );
  });
});

describe('Swiss decidedBy labels', () => {
  it('labels every Swiss criterion', () => {
    const rule: TiebreakRule = OPPONENT_WINS;
    expect(decidedByLabel(rule, 'opponentWins')).toBe('對手勝場');
    expect(decidedByLabel(rule, 'opponentWinsCut1')).toBe('對手勝場（去最低）');
    expect(decidedByLabel(rule, 'opponentWinsMedian')).toBe('對手勝場（中間）');
    expect(decidedByLabel(rule, 'opponentsOpponentWins')).toBe('對手的對手勝場');
    expect(decidedByLabel(rule, 'beatenOpponentWins')).toBe('打敗對手的勝場');
    expect(decidedByLabel(rule, 'progressive')).toBe('累進分');
    expect(decidedByLabel(rule, 'pointsDiff')).toBe('得失分差');
    expect(decidedByLabel(rule, 'pointsFor')).toBe('得分');
    expect(decidedByLabel(rule, 'pointsRatio')).toBe('商率');
    expect(decidedByLabel(rule, 'headToHead')).toBe('對戰關係');
    expect(decidedByLabel(rule, 'wins')).toBeNull();
    expect(standingDecidedByLabel(rule, { decidedBy: null, tieResolution: 'lot' })).toBe('抽籤');
  });

  it('keeps the round-robin labels', () => {
    expect(decidedByLabel('h2h-ratio-v1', 'pointsDiff')).toBe('相關隊伍分差');
    expect(decidedByLabel('h2h-ratio-v1', 'pointsRatio')).toBe('相關隊伍商率');
    expect(decidedByLabel('diff-v1', 'pointsDiff')).toBe('小分差');
  });
});

describe('Swiss template options', () => {
  it('recommends the four-level default', () => {
    expect(SWISS_TEMPLATE_OPTIONS.filter(({ label }) => label.endsWith('（建議）'))).toMatchObject([
      { id: 'two-level', label: '雙層對手勝場（建議）' },
    ]);
    expect(SWISS_TEMPLATE_OPTIONS.find(({ id }) => id === 'two-level')?.example.split('。')[0])
      .toBe('勝場 → 對手勝場 → 對手的對手勝場 → 分差');
  });

  it('has one option per template, in plan order', () => {
    expect(SWISS_TEMPLATE_OPTIONS.map((o) => o.id)).toEqual(['opponent-wins', 'diff', 'chess', 'two-level']);
    for (const option of SWISS_TEMPLATE_OPTIONS) {
      expect(templateOf(SWISS_TEMPLATE_RULES[option.id])).toBe(option.id);
    }
  });
});
