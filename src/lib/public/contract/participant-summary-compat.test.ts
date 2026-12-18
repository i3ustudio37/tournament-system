import { describe, expect, it } from 'vitest';
import { buildStandings } from '@participant/model/view';
import { stageInfo } from '@participant/ui/stageInfo';
import type { TiebreakRule, TimeConfig } from '@/lib/engine';
import type { StageRecord } from '@/lib/stages/types';
import { fixtureBoard } from '../contract-fixture';
import { fixtureSwissBoard } from '../contract-fixture-swiss';
import { toPublicTournamentV1 } from './to-v1';
import type { PublicTournamentV1 } from './v1';

const ENDS: TimeConfig = { mode: 'ends', endsLimit: 7, minutesPerEnd: 6, bufferMinutes: 8 };
const ENDS_METRICS = [
  { label: '分數', value: '13 分' },
  { label: '局數', value: '7 局' },
  { label: '局數到', value: '得分高者勝' },
  { label: '同分', value: '加賽一局' },
];
const SWISS_RULE = 'swiss-v2:ow.oow.pd;self=virtual;opp=full';
const SWISS_WORDS = [
  '勝場數',
  '對手勝場（所有對手的勝場加總；自己輪空那輪當作對上和自己同勝場的對手，對手的輪空勝算 1）',
  '對手的對手勝場（每個對手的對手勝場加總）',
  '得失分差（得分減失分）',
];

function summaryFixture(rule: TiebreakRule = SWISS_RULE, scoring: { time?: TimeConfig; pointsToWin?: number; allowDraws?: boolean } = {}) {
  const board = fixtureSwissBoard();
  const [first, second] = board.stages;
  const swiss = { ...first, name: '瑞士制', config: { ...first.config, tiebreakRule: rule, time: ENDS, advanceCount: 16 } };
  const knockout: StageRecord = {
    ...second, name: '16 強淘汰', format: 'single_elim',
    config: { format: 'single_elim', pointsToWin: 13, time: ENDS, placementScope: 4 },
  };
  const robin: StageRecord = {
    ...fixtureBoard().stages[0], divisionId: 'div-2', name: 'U13 循環',
    config: {
      format: 'round_robin', pointsToWin: 13, time: ENDS, groupCount: 1, cycleCount: 2,
      allowDraws: true, ...scoring,
    },
  };
  return toPublicTournamentV1({
    ...board,
    schedule: {
      ...board.schedule,
      divisions: [...board.schedule.divisions, { ...board.schedule.divisions[0], id: 'div-2', divisionOrder: 2, name: 'U13' }],
    },
    stages: [swiss, knockout, robin],
    matches: board.matches.filter(({ stageId }) => stageId === swiss.id),
    entries: board.entries.filter(({ stageId }) => stageId === swiss.id),
  });
}

function findStage(snapshot: PublicTournamentV1, name: string) {
  return snapshot.summary.flatMap(({ stages }) => stages).find((stage) => stage.name === name)!;
}

describe('participant App 2.1.1 with abbreviated format summaries', () => {
  it('keeps the Swiss card metrics and advancement, with the new explanation in details', () => {
    const snapshot = summaryFixture();
    const swiss = findStage(snapshot, '瑞士制');
    const { metrics, facts, details } = stageInfo(swiss, snapshot);

    expect(metrics).toEqual(ENDS_METRICS);
    expect(facts).toEqual([
      { label: '輪次', value: '共 3 輪' },
      { label: '晉級', value: '前 16 名晉級 16 強淘汰' },
    ]);
    expect(details).toContainEqual({
      label: '說明',
      value: '每輪和成績相近的隊伍對戰，不會碰到同一隊兩次；輸了不淘汰，打完全部輪次依成績排名。',
    });
    expect(swiss.tiebreakers).toEqual(['勝場', 'BHN', 'fBHN', '分差']);
  });

  it('still recognizes a fixed-ends round robin that permits draws', () => {
    const snapshot = summaryFixture();
    const robin = findStage(snapshot, 'U13 循環');

    expect(stageInfo(robin, snapshot).metrics).toEqual([
      ...ENDS_METRICS.slice(0, 3), { label: '同分', value: '平手' },
    ]);
  });

  it('puts the final knockout round information only in details and omits court occupancy', () => {
    const snapshot = summaryFixture();
    const knockout = findStage(snapshot, '16 強淘汰');
    const { metrics, facts, details } = stageInfo(knockout, snapshot);

    expect(metrics).toEqual(ENDS_METRICS);
    expect(facts).toEqual([]);
    expect(details).toContainEqual({ label: '輪空', value: '輪數依參賽隊數決定，不足的位置輪空' });
    for (const name of ['瑞士制', '16 強淘汰', 'U13 循環']) {
      const stage = findStage(snapshot, name);
      expect(stageInfo(stage, snapshot).details.map(({ label }) => label)).not.toContain('場地佔用');
      expect(stage.estimateNote).toBeNull();
    }
  });

  it.each([
    [undefined, false, '得分高者勝', '加賽一局'],
    [0, false, '得分高者勝', '加賽一局'],
    [1, false, '再打 1 局', '加賽一局'],
    [0, true, '得分高者勝', '平手'],
    [1, true, '再打 1 局', '平手'],
  ] as const)('recognizes timed cards with extraEnds=%s and allowDraws=%s', (extraEnds, allowDraws, atLimit, tied) => {
    const snapshot = summaryFixture(SWISS_RULE, { time: { mode: 'timed', minutes: 40, extraEnds, bufferMinutes: 8 }, allowDraws });

    expect(stageInfo(findStage(snapshot, 'U13 循環'), snapshot).metrics).toEqual([
      { label: '分數', value: '13 分' },
      { label: '時間', value: '40 分鐘' },
      { label: '時間到', value: atLimit },
      { label: '同分', value: tied },
    ]);
  });

  it('shows only the points and time metrics for open play', () => {
    const snapshot = summaryFixture(SWISS_RULE, { time: { mode: 'open', minutes: 30, bufferMinutes: 8 } });

    expect(stageInfo(findStage(snapshot, 'U13 循環'), snapshot).metrics).toEqual([
      { label: '分數', value: '13 分' }, { label: '時間', value: '不限時' },
    ]);
  });

  it('extracts the configured points and ends when they differ from the Starfield Cup defaults', () => {
    const snapshot = summaryFixture(SWISS_RULE, { time: { ...ENDS, endsLimit: 5 }, pointsToWin: 11, allowDraws: false });
    const stage = findStage(snapshot, 'U13 循環');

    expect(stage.items).toContainEqual({ label: '時間', value: '每場 5 局搶 11 分，局數到得分高者勝，同分加賽一局。' });
    expect(stageInfo(stage, snapshot).metrics).toEqual([
      { label: '分數', value: '11 分' }, { label: '局數', value: '5 局' }, ...ENDS_METRICS.slice(2),
    ]);
  });

  it('shows the group count and per-group qualifiers for grouped double elimination', () => {
    const board = fixtureBoard();
    const [first, next] = board.stages;
    const grouped: StageRecord = {
      ...first, format: 'group_double_elim',
      config: { format: 'group_double_elim', pointsToWin: 13, time: ENDS, groupCount: 3, advanceCount: 6 },
    };
    const snapshot = toPublicTournamentV1({ ...board, stages: [grouped, next] });
    const stage = findStage(snapshot, first.name);

    expect(stage.items).toContainEqual({
      label: '晉級', value: `共 6 隊晉級 ${next.name}，各組名額相同；總名額須可被組數整除`,
    });
    expect(stageInfo(stage, snapshot).facts).toEqual([
      { label: '分組', value: '3 組' }, { label: '晉級', value: '每組取 2 名晉級下一階段' },
    ]);
  });

  it('uses the table wording to preserve the Swiss standings columns, even without row values', () => {
    const snapshot = summaryFixture();
    expect(snapshot.results.standings[0].tiebreakers).toEqual(SWISS_WORDS);
    expect(buildStandings(snapshot)[0].swissCriteria).toEqual(['ow', 'oow', 'pd']);

    snapshot.results.standings[0].rows = [];
    expect(buildStandings(snapshot)[0].swissCriteria).toEqual(['ow', 'oow', 'pd']);
  });

  it('falls back to row values when the table words are absent and the summary has only abbreviations', () => {
    const snapshot = summaryFixture();
    Reflect.deleteProperty(snapshot.results.standings[0], 'tiebreakers');

    expect(buildStandings(snapshot)[0].swissCriteria).toEqual(['ow', 'oow', 'pd']);
  });

  it('falls back to the legacy criteria when table words and row values are absent', () => {
    const snapshot = summaryFixture();
    Reflect.deleteProperty(snapshot.results.standings[0], 'tiebreakers');
    snapshot.results.standings[0].rows = [];

    expect(buildStandings(snapshot)[0].swissCriteria).toEqual(['pd', 'pf', 'h2h']);
  });

  it('prefers even a partial match of summary words over row values when there are no table words', () => {
    const snapshot = summaryFixture('swiss-v2:ow.pd.pf.h2h;self=virtual;opp=full');
    Reflect.deleteProperty(snapshot.results.standings[0], 'tiebreakers');

    expect(findStage(snapshot, '瑞士制').tiebreakers).toEqual(['勝場', 'BHN', '分差', '得分', '兩隊對戰']);
    expect(buildStandings(snapshot)[0].swissCriteria).toEqual(['pf', 'h2h']);
  });
});
