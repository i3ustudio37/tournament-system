/**
 * #19, #70, #14, #135, #330, #285: the v1 contract only gains fields (ADR 0005). Every value path
 * in the frozen fixture snapshots (pre-#19 and pre-#14) must still exist in the
 * current snapshot, with the same JSON type and — for everything that is not
 * new — the same value except for the planned format summary copy. The frozen copies are never updated.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { fixtureBoard, fixtureRules } from '../contract-fixture';
import { toPublicTournamentV1 } from './to-v1';
import type { PublicFinalPlacementsV1, PublicOverallPlacementsV1 } from './v1';

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

function kind(value: Json): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function walk(value: Json, at: string, out: Map<string, Json>) {
  out.set(at, value);
  if (Array.isArray(value)) {
    if (/^\$\.summary\[\d+\]\.stages\[\d+\]\.items$/.test(at)) {
      for (const item of value as { label: string; value: string }[]) walk(item, `${at}.${item.label}`, out);
    } else value.forEach((item, index) => walk(item, `${at}[${index}]`, out));
  } else if (value !== null && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) walk(item, `${at}.${key}`, out);
  }
}

/** #14 additions: the rules object (its inner paths are pinned by to-v1.test.ts) and four division fields. */
const RULES_14_ADDED = [
  '$.rules',
  '$.schedule.divisions[].playFormat',
  '$.schedule.divisions[].playFormatCustom',
  '$.schedule.divisions[].targetDistance',
  '$.schedule.divisions[].targetDistance.max',
  '$.schedule.divisions[].targetDistance.min',
  '$.schedule.divisions[].teamCap',
];

const TIEBREAK_19_ADDED = [
  '$.results.overallPlacements',
  '$.results.standings[].rows[].decidedBy',
  '$.results.standings[].rows[].pointsRatio',
  '$.results.standings[].rows[].tieResolution',
  '$.results.standings[].tiebreakers',
  '$.stages[].progress',
  '$.summary[].stages[].tiebreakNote',
  '$.summary[].stages[].tiebreakers',
];

/** #67 addition: Swiss tiebreak values (always `null` in the shared fixture, so no inner paths). */
const SWISS_67_ADDED = ['$.results.standings[].rows[].tiebreakValues'];

/** #330 addition: whether a table says 「比序相同，由大會加賽決定最終名次」. */
const TIE_NOTICE_330_ADDED = ['$.results.standings[].tiePlayoffNotice'];

/** #285 addition: whether a table’s rankings may still change. */
const PROVISIONAL_285_ADDED = ['$.results.standings[].provisional'];

/** G1 optional additions: absent in the frozen fixture's unfinished groups. */
const CONFIRMATION_G1_ADDED = [
  '$.results.standings[].confirmation',
  '$.results.finalPlacements[].groupConfirmations',
  '$.results.finalPlacements[].groupConfirmations[]',
  '$.results.finalPlacements[].groupConfirmations[].groupNo',
  '$.results.finalPlacements[].groupConfirmations[].confirmation',
];

/** G5 optional additions; old servers and unfinished placements omit these keys. */
const CONFIRMATION_G5_ADDED = [
  '$.results.finalPlacements[].confirmation',
  '$.results.overallPlacements[].confirmation',
];

/** #135 addition: each match's place on its draw (`null` outside elimination). */
const BRACKET_135_ADDED = [
  '$.matches[].bracket',
  '$.matches[].bracket.group',
  '$.matches[].bracket.index',
  '$.matches[].bracket.onLeaderPath',
  '$.matches[].bracket.region',
  '$.matches[].bracket.round',
  '$.matches[].bracket.roundLabel',
];

const TITLE_META_ADDED = [
  '$.matches[].titleMeta',
  '$.matches[].titleMeta.region',
  '$.matches[].titleMeta.bracketRound',
];

describe.each([
  // `v1-fixture.pre19.json` and `v1-fixture.pre14.json` are frozen copies; do not update them.
  { frozen: 'v1-fixture.pre19.json', added: [...TIEBREAK_19_ADDED, ...RULES_14_ADDED, ...SWISS_67_ADDED, ...BRACKET_135_ADDED, ...TITLE_META_ADDED, ...TIE_NOTICE_330_ADDED, ...PROVISIONAL_285_ADDED, '$.announcements', '$.advancementAdjustments'] },
  { frozen: 'v1-fixture.pre14.json', added: [...RULES_14_ADDED, ...SWISS_67_ADDED, ...BRACKET_135_ADDED, ...TITLE_META_ADDED, ...TIE_NOTICE_330_ADDED, ...PROVISIONAL_285_ADDED, '$.announcements', '$.advancementAdjustments'] },
])('public contract v1 — additive only since $frozen', ({ frozen, added: expectedAdded }) => {
  const before = JSON.parse(
    readFileSync(path.join(__dirname, '__snapshots__', frozen), 'utf8'),
  ) as Json;
  const now = JSON.parse(JSON.stringify(toPublicTournamentV1({ ...fixtureBoard(), announcements: [] }, fixtureRules()))) as Json;
  const oldPaths = new Map<string, Json>();
  const newPaths = new Map<string, Json>();
  walk(before, '$', oldPaths);
  walk(now, '$', newPaths);
  const removedCourtPaths = [0, 1].flatMap((index) => {
    const at = `$.summary[0].stages[${index}].items.場地`;
    return [at, `${at}.label`, `${at}.value`];
  });

  it('keeps every old path with the same JSON type', () => {
    const missing: string[] = [];
    const retyped: string[] = [];
    for (const [at, value] of oldPaths) {
      if (!newPaths.has(at)) missing.push(at);
      else if (kind(newPaths.get(at)!) !== kind(value)) retyped.push(at);
    }
    expect(missing).toEqual(removedCourtPaths);
    expect(retyped).toEqual([]);
  });

  it('changes only the expected format summary leaf values', () => {
    const changed: Record<string, Json> = {};
    for (const [at, value] of oldPaths) {
      if (removedCourtPaths.includes(at) || (value !== null && typeof value === 'object')) continue;
      if (newPaths.get(at) !== value) changed[at] = newPaths.get(at)!;
    }
    const note = '分差：得分減失分。兩隊對戰：兩隊對戰成績。四項全部比完仍然相同的隊伍並列同一個名次，不再另外抽籤。輪空算一勝，但不計得失分。';
    expect(changed).toEqual({
      '$.summary[0].tiebreakers[0]': '勝場',
      '$.summary[0].tiebreakers[1]': '分差',
      '$.summary[0].tiebreakers[3]': '兩隊對戰',
      '$.summary[0].tiebreakNote': note,
      '$.summary[0].stages[0].formatLine': '每隊和其他隊各打一場，依成績排名。',
      '$.summary[0].stages[0].items.分組.value': '不分組',
      '$.summary[0].stages[0].items.分數.value': '先拿到 13 分者勝',
      '$.summary[0].stages[0].items.時間.value': '每場限時 30 分鐘搶 13 分，時間到得分高者勝，同分加賽一局。',
      '$.summary[0].stages[0].items.晉級.value': '前 2 名晉級 決賽',
      '$.summary[0].stages[1].formatLine': '輸一場就淘汰，贏的晉級下一輪。',
      '$.summary[0].stages[1].items.輪次.value': '輪數依參賽隊數決定，不足的位置輪空',
      '$.summary[0].stages[1].items.分數.value': '先拿到 13 分者勝',
      '$.summary[0].stages[1].items.時間.value': '每場限時 30 分鐘搶 13 分，時間到得分高者勝，同分加賽一局。',
      ...(frozen === 'v1-fixture.pre14.json' ? {
        '$.summary[0].stages[0].tiebreakers[0]': '勝場',
        '$.summary[0].stages[0].tiebreakers[1]': '分差',
        '$.summary[0].stages[0].tiebreakers[3]': '兩隊對戰',
        '$.summary[0].stages[0].tiebreakNote': note,
      } : {}),
    });
  });

  it('only adds the expected fields', () => {
    const added = [...newPaths.keys()]
      .filter((at) => !oldPaths.has(at))
      .map((at) => at.replace(/\[\d+\]/g, '[]'))
      .filter((at, index, all) => all.indexOf(at) === index)
      .filter((at) => !/\.(tiebreakers|tiebreakNote)\[\]$/.test(at))
      .filter((at) => !at.startsWith('$.rules.'));
    expect(added.sort()).toEqual([...expectedAdded, ...[...CONFIRMATION_G1_ADDED, ...CONFIRMATION_G5_ADDED].filter(at => added.includes(at))].sort());
  });
});

describe('public contract v1 — G5 optional placement confirmation', () => {
  const final: PublicFinalPlacementsV1 = { stageId: 'final', scope: 2, complete: true, outstanding: 0, places: [] };
  const overall: PublicOverallPlacementsV1 = { divisionId: 'division', rule: 'bands-v1', complete: true, places: [] };

  it('accepts older placement objects without confirmation', () => {
    expect(final).not.toHaveProperty('confirmation');
    expect(overall).not.toHaveProperty('confirmation');
  });

  it.each(['reference', 'confirmed'] as const)('adds %s without changing existing placement fields', confirmation => {
    const newFinal: PublicFinalPlacementsV1 = { ...final, confirmation };
    const newOverall: PublicOverallPlacementsV1 = { ...overall, confirmation };
    for (const [before, after] of [[final, newFinal], [overall, newOverall]]) {
      const { confirmation: value, ...rest } = JSON.parse(JSON.stringify(after));
      expect(value).toBe(confirmation);
      expect(rest).toEqual(before);
    }
  });
});

describe('public contract v1 — #19 fields carry values under the new rules', () => {
  it('h2h rule text and decidedBy, overall placements for bands-v1', () => {
    const board = fixtureBoard();
    const ordered = [...board.stages].sort((x, y) => x.stageOrder - y.stageOrder);
    const lastId = ordered.at(-1)!.id;
    const stages = board.stages.map((stage) => {
      if (stage.format === 'round_robin') return { ...stage, config: { ...stage.config, tiebreakRule: 'h2h-ratio-v1' as const } };
      if (stage.id === lastId) return { ...stage, config: { ...stage.config, finalRankingRule: 'bands-v1' as const } };
      return stage;
    });
    const dto = toPublicTournamentV1({ ...board, stages, tieResolutions: [] });
    const table = dto.results.standings[0]!;
    expect(table.tiebreakers[0]).toBe('積分');
    // Fixture wins are all distinct, so no step past wins is named.
    expect(table.rows.every((row) => row.decidedBy === null)).toBe(true);
    expect(dto.summary[0]!.stages.find((stage) => stage.tiebreakers !== null)!.tiebreakers![0]).toBe('積分');
    expect(dto.results.overallPlacements).toHaveLength(1);
    expect(dto.results.overallPlacements[0]!.rule).toBe('bands-v1');
  });
});
