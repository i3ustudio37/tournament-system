import { appendFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { TiebreakRule } from '@/lib/engine';
import { appRankSummary } from '@participant/model/appRankColumns';
import summarySnapshots from '@participant/model/__fixtures__/tiebreak-order-146.json';
import { buildStandings } from '@participant/model/view';
import { fixtureBoard } from '../contract-fixture';
import { fixtureSwissBoard } from '../contract-fixture-swiss';
import { appRankSummary as rank211 } from './__fixtures__/app-v2.1.1-rank/appRankColumns';
import { rankNumericColumns as columns211 } from './__fixtures__/app-v2.1.1-rank/RankNumericTable';
import { hasWholeTableRatio as ratio211 } from './__fixtures__/app-v2.1.1-rank/ranking';
import { swissRankSummary as chart211 } from './__fixtures__/app-v2.1.1-rank/rankColumns';
import { tieNoticeText as notice211 } from './__fixtures__/app-v2.1.1-rank/tieNotice';
import { buildLookup as lookup211, buildStandings as standings211, matchRow as match211 } from './__fixtures__/app-v2.1.1-rank/view';
import { appRankSummary as rankFe } from './__fixtures__/app-fe371573-rank/appRankColumns';
import { formatCardRanking } from './__fixtures__/app-fe371573-rank/InfoTab';
import { rankNumericColumns as columnsFe } from './__fixtures__/app-fe371573-rank/RankNumericTable';
import { hasWholeTableRatio as ratioFe } from './__fixtures__/app-fe371573-rank/ranking';
import { tieNoticeText as noticeFe } from './__fixtures__/app-fe371573-rank/tieNotice';
import { buildLookup as lookupFe, buildStandings as standingsFe, matchRow as matchFe } from './__fixtures__/app-fe371573-rank/view';
import { toPublicTournamentV1 } from './to-v1';

const RR_PLAYOFF = 'rr-v1:rpt.rpr.rpd.rpf;end=playoff';
const RR_LOT = 'rr-v1:rpt.pr.pd.pf;end=lot';
const SWISS_V3 = 'swiss-v3:ow.oow.pd;end=playoff';
const SWISS_EMPTY = 'swiss-v3:;end=lot';

const cases = [
  ['循環新格式／加賽', RR_PLAYOFF, false],
  ['循環新格式／抽籤', RR_LOT, false],
  ['循環新格式／開和局', RR_LOT, true],
  ['瑞士新格式', SWISS_V3, false],
  ['瑞士新格式／空清單', SWISS_EMPTY, false],
  ['Q3 商率優先', 'h2h-ratio-v1', false],
  ['Q3 分差優先', 'h2h-diff-v1', false],
  ['Q3 總商率制', 'ratio-v1', false],
  ['舊規則／循環', 'diff-v1', false],
  ['舊規則／瑞士 v1', 'swiss-v1:ow.oow.pd;self=virtual;opp=full', false],
  ['舊規則／瑞士 v2', 'swiss-v2:ow.oow.pd;self=virtual;opp=full', false],
] as const satisfies readonly (readonly [string, TiebreakRule, boolean])[];

function wireSnapshot(rule: TiebreakRule, allowDraws: boolean) {
  const board = rule.startsWith('swiss-') ? fixtureSwissBoard() : fixtureBoard();
  const [stage] = board.stages;
  stage.config = { ...stage.config, tiebreakRule: rule, ...(stage.config.format === 'round_robin' ? { allowDraws } : {}) };
  return toPublicTournamentV1(board);
}

function describeWire(snapshot: ReturnType<typeof wireSnapshot>) {
  const table = snapshot.results.standings[0];
  const stage = snapshot.stages.find(({ id }) => id === table.stageId)!;
  const info = snapshot.summary.flatMap(({ stages }) => stages).find(({ stageId }) => stageId === stage.id)!;
  const lookup1 = lookup211(snapshot);
  const lookup2 = lookupFe(snapshot);
  const [v1] = standings211(snapshot, lookup1);
  const [v2] = standingsFe(snapshot, lookup2);
  const rank1 = rank211(v1.rows, v1.tiebreakers ?? [], true, v1.swissCriteria);
  const rank2 = rankFe(v2.rows, v2.tiebreakers ?? [], true, v2.swissCriteria);
  const rankingColumns = (columns: typeof columns211, result: typeof v1) => {
    const rows = result.rows.map((standing) => ({ standing }));
    return {
      columns: columns(rows, true, result.swissCriteria, 'expanded').map(({ label }) => label),
      phoneColumns: columns(rows, false, result.swissCriteria, 'card').map(({ label }) => label),
      chartColumns: result.swissCriteria ? columns(rows, false, result.swissCriteria).map(({ label }) => label) : null,
    };
  };
  const cols1 = rankingColumns(columns211, v1);
  const cols2 = rankingColumns(columnsFe, v2);
  const scores1 = snapshot.matches.map((match) => match211(lookup1, match, snapshot.timeZone));
  const scores2 = snapshot.matches.map((match) => matchFe(lookup2, match, snapshot.timeZone));
  const displayScores = (rows: typeof scores1) => rows.map(({ id, score, byeScore }) => [id, score, byeScore ?? null]);
  const wireScores = snapshot.matches.map(({ id, scoreA, scoreB, reserved, byeScore, teamAId }) => [
    id,
    !reserved && (scoreA !== null || scoreB !== null) ? `${scoreA ?? '—'} : ${scoreB ?? '—'}` : null,
    byeScore ? teamAId === null ? `${byeScore.b} : ${byeScore.a}` : `${byeScore.a} : ${byeScore.b}` : null,
  ]);
  expect(displayScores(scores1)).toEqual(wireScores);
  expect(displayScores(scores2)).toEqual(wireScores);
  const wireRanks = table.rows.map(({ teamId, rank, pointsFor, pointsAgainst }) => [teamId, rank, pointsFor, pointsAgainst]);
  const [current] = buildStandings(snapshot);
  for (const result of [v1, v2, current]) {
    expect(result.rows.map(({ teamId, rank, pointsFor, pointsAgainst }) => [teamId, rank, pointsFor, pointsAgainst])).toEqual(wireRanks);
  }
  expect(v2.rows).toEqual(v1.rows);
  expect(rank2).toEqual(rank1);
  expect(cols2).toEqual(cols1);
  expect(formatCardRanking(info, stage.format)).toEqual({
    bullets: info.tiebreakers?.map((word, i) => `${i + 1}. ${word}`),
    note: info.tiebreakNote,
  });
  return {
    table: table.tiebreakers,
    info: { tiebreakers: info.tiebreakers, tiebreakNote: info.tiebreakNote },
    v211: {
      ...rank1,
      ...cols1,
      swissCriteria: v1.swissCriteria,
      chart: v1.swissCriteria ? chart211(v1.swissCriteria) : null,
      wholeTableRatio: ratio211(v1.tiebreakers),
      tieNotice: v1.tiePlayoff ? notice211(v1.rows) : null,
    },
    fe371573: {
      ...rank2,
      ...cols2,
      swissCriteria: v2.swissCriteria,
      wholeTableRatio: ratioFe(v2.tiebreakers),
      tieNotice: v2.tiePlayoff ? noticeFe(v2.rows) : null,
      formatCard: formatCardRanking(info, stage.format),
    },
    current: appRankSummary(current.rows, current.tiebreakers ?? [], true, current.swissCriteria, current.tiebreakNote),
  };
}

describe('Item 146 舊版 App 讀取網站公開契約', () => {
  it.each(cases)('%s 的兩份凍結模型均可讀取，且名次與得失分取自契約', (name, rule, allowDraws) => {
    const display = describeWire(wireSnapshot(rule, allowDraws));
    expect(display.info).toEqual(summarySnapshots[name]);
    if (process.env.STM_146_APP_COMPAT_REPORT) {
      appendFileSync(process.env.STM_146_APP_COMPAT_REPORT, `${JSON.stringify({ name, ...display })}\n`);
    }
  });

  it.each(['diff-v1', 'swiss-v1:ow.oow.pd;self=virtual;opp=full', 'swiss-v2:ow.oow.pd;self=virtual;opp=full'] as const)(
    '保留 Q3 範圍外規則 %s 的舊版比序與說明', rule => {
      const { current, v211, fe371573 } = describeWire(wireSnapshot(rule, false));
      for (const old of [v211, fe371573]) expect(old).toMatchObject(current);
    },
  );

  it('兩版舊 App 都漏列瑞士 v3 分差，空清單則退回舊三項', () => {
    const full = describeWire(wireSnapshot(SWISS_V3, false));
    const empty = describeWire(wireSnapshot(SWISS_EMPTY, false));
    expect(full.table).toContain('分差');
    expect(empty.table).toEqual(['勝場', '抽籤']);
    for (const old of [full.v211, full.fe371573]) {
      expect(old.swissCriteria).toEqual(['ow', 'oow']);
      expect(old.columns).not.toContain('分差');
      expect(old.phoneColumns).toEqual(['勝', 'BHN', 'fBHN']);
      expect(old.chartColumns).toEqual(['勝', '敗', 'BHN', 'fBHN']);
    }
    for (const old of [empty.v211, empty.fe371573]) {
      expect(old.swissCriteria).toEqual(['pd', 'pf', 'h2h']);
      expect(old.order).toEqual(['勝場', '分差', '得分', '兩隊對戰']);
      expect(old.columns).toEqual(['勝', '分差', '得分', '敗', '失分']);
      expect(old.phoneColumns).toEqual(['勝', '分差', '得分']);
      expect(old.chartColumns).toEqual(['勝', '敗', '分差', '得分']);
    }
    expect(empty.v211.chart?.order).toEqual(empty.v211.order);
    expect(empty.fe371573.formatCard?.bullets).toEqual(['1. 勝場', '2. 抽籤']);
  });

  it('新版 App 從實際瑞士 v3 契約讀出分差，並尊重空清單', () => {
    const full = wireSnapshot(SWISS_V3, false);
    const empty = wireSnapshot(SWISS_EMPTY, false);
    expect(empty.results.standings[0].rows.length).toBeGreaterThan(0);
    expect(empty.results.standings[0].rows.map(({ tiebreakValues }) => tiebreakValues)).toEqual(
      empty.results.standings[0].rows.map(() => []),
    );
    for (const readTableWords of [true, false]) {
      if (!readTableWords) {
        Reflect.deleteProperty(full.results.standings[0], 'tiebreakers');
        Reflect.deleteProperty(empty.results.standings[0], 'tiebreakers');
      }
      expect(buildStandings(full)[0].swissCriteria).toEqual(['ow', 'oow', 'pd']);
      expect(buildStandings(empty)[0].swissCriteria).toEqual([]);
    }
  });

  it('兩版舊 App 保留循環新詞全名、缺少解說並在排名順序列出抽籤', () => {
    const { v211, fe371573 } = describeWire(wireSnapshot(RR_LOT, true));
    for (const old of [v211, fe371573]) {
      expect(old.order).toEqual(['積分', '相關隊伍積分', '全組商率', '全組分差', '全組得分', '抽籤']);
      expect(old.explanations).toContainEqual({ name: '全組商率', detail: undefined });
      expect(old.explanations).toContainEqual({ name: '抽籤', detail: undefined });
      expect(old.columns).toEqual(['勝', '和', '敗', '積分', '賽', '得分', '失分', '分差', '商率']);
    }
  });

  it('兩版舊 App 不把 Q3 的全組商率辨識為規則使用的商率', () => {
    const { v211, fe371573 } = describeWire(wireSnapshot('ratio-v1', false));
    for (const old of [v211, fe371573]) {
      expect(old.order).toEqual(['積分', '全組商率']);
      expect(old.wholeTableRatio).toBe(false);
    }
  });

  it.each(['h2h-ratio-v1', 'h2h-diff-v1', 'ratio-v1'] as const)('新版 App 沿用 Q3 %s 的縮寫與可加賽或抽籤說明', rule => {
    const { current, info } = describeWire(wireSnapshot(rule, false));
    expect(current.order).toEqual(info.tiebreakers?.slice(0, -1));
    expect(current.explanations).toContainEqual({
      name: '加賽', detail: '比序都相同時，依大會的加賽或抽籤結果；沒有結果就並列。',
    });
  });
});
