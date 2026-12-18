import {
  generateDoubleElimination,
  generateGroupDoubleElimination,
  generateSingleElimination,
  previewEliminationPlacements,
  type EliminationPlacementPreview,
} from '@/lib/engine/elimination';
import type { StageConfig } from '@/lib/engine';
import { MAX_TEAMS } from '@/lib/teams/types';

import { LIMITS } from './config';
import { numberOverallBands } from './overall';
import { finalRankingRuleOf } from './ranking-text';
import { placeholderEntrants } from './types';

type Format = 'single_elim' | 'double_elim' | 'group_double_elim';

function places(first: number, last: number) {
  return first === last ? `第 ${first} 名` : `第 ${first}–${last} 名`;
}

function roundLabel(format: Format, entrantCount: number, rounds: readonly number[]) {
  if (format === 'single_elim') {
    const bracketRounds = Math.ceil(Math.log2(entrantCount));
    return rounds.map((round) => `${2 ** (bracketRounds - round + 1)} 強`).join('與');
  }
  return `敗部第 ${rounds.join('、')} 輪`;
}

function tieModeText(plan: EliminationPlacementPreview, format: Format, entrantCount: number) {
  const clauses = plan.decisions.flatMap(({ ranks, rounds, teams, playoff }) => {
    if (teams <= 1) return [];
    const first = ranks[0];
    const last = ranks.at(-1)!;
    const losers = `${roundLabel(format, entrantCount, rounds)}輸的 ${teams} 隊`;
    if (playoff) {
      if (format === 'single_elim' && first === 3 && last === 4 && rounds.length === 1) {
        return [`${losers}打季軍賽，分出第 3、4 名`];
      }
      return [`${losers}打名次戰，分出${places(first, last)}`];
    }
    const next = numberOverallBands([teams, 1], first - 1)[1].place;
    return [`${losers}並列第 ${first}，下一名是第 ${next}`];
  });
  return clauses.join('；');
}

export function stageRankingPreview(
  config: StageConfig,
  entrantCount: number | null,
  rosterCount: number,
): { tieMode?: string; finalRankingRule?: string } {
  const { format } = config;
  if (format !== 'single_elim' && format !== 'double_elim' && format !== 'group_double_elim') return {};
  if (entrantCount === null || !Number.isSafeInteger(entrantCount) || entrantCount < 2 || entrantCount > MAX_TEAMS) return {};
  const scope = config.placementScope ?? 2;
  const groupCount = config.groupCount ?? 2;
  const grouped = format === 'group_double_elim';
  if (grouped && (!Number.isSafeInteger(groupCount) || groupCount < 2 ||
    groupCount > LIMITS.groups.max || scope > Math.floor(entrantCount / groupCount) ||
    entrantCount < groupCount * 2)) return {};
  if (!grouped && scope > entrantCount) return {};

  const generate = {
    single_elim: generateSingleElimination,
    double_elim: generateDoubleElimination,
    group_double_elim: generateGroupDoubleElimination,
  }[format];
  const bracket = generate(placeholderEntrants(entrantCount), config);
  const plans = previewEliminationPlacements(bracket, scope);
  const sizes = plans.map(({ officialRanks, outside }) =>
    officialRanks.length + outside.reduce((size, band) => size + band.teams, 0),
  );
  // Only show a prediction when every team can be accounted for by the graph.
  if (sizes.reduce((total, size) => total + size, 0) !== entrantCount) return {};

  const perSize = new Map<number, string>();
  plans.forEach((plan, index) => {
    const size = sizes[index];
    perSize.set(size, tieModeText(plan, format, size) || '名次範圍內沒有同輪淘汰的隊伍需要加賽或並列');
  });
  const descriptions = [...perSize.values()];
  const tieMode = !grouped ? descriptions[0]
    : new Set(descriptions).size === 1 ? `各組${descriptions[0]}`
      : [...perSize].sort(([a], [b]) => a - b).map(([size, text]) => `每組 ${size} 隊時，${text}`).join('；');
  const preview: { tieMode?: string; finalRankingRule?: string } = { tieMode: `目前：${tieMode}。` };
  if (grouped) return preview;

  const { officialRanks, outside } = plans[0];
  if (finalRankingRuleOf(config) === 'scope-only') {
    const range = places(1, officialRanks.length);
    preview.finalRankingRule = Math.max(rosterCount, entrantCount) > officialRanks.length
      ? `目前：只公布${range}，其他隊伍沒有名次。`
      : `目前：公布${range}。`;
    return preview;
  }

  const earlier = Math.max(0, rosterCount - entrantCount);
  const bands = numberOverallBands([...outside.map(({ teams }) => teams), earlier], officialRanks.length);
  const clauses = outside.map(({ round, teams }, index) => {
    const { place } = bands[index];
    if (round === null) return `亞軍排第 ${place} 名`;
    const losers = `${roundLabel(format, entrantCount, [round])}輸的 ${teams} 隊`;
    return teams > 1 ? `${losers}並列第 ${place}` : `${losers}排第 ${place} 名`;
  });
  if (earlier > 0) {
    clauses.push(`前面階段未晉級的 ${earlier} 隊從第 ${bands.at(-1)!.place} 名起排名`);
  }
  preview.finalRankingRule = clauses.length > 0
    ? `目前：${clauses.join('，')}。`
    : '目前：所有隊伍都在名次範圍內。';
  return preview;
}
