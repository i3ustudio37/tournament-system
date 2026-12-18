import type { BracketCard, BracketSection, EliminationChart } from '@participant/model/bracket';
import type { RankGroup } from '@participant/model/rankView';

/** 只改樹的顯示（手機／寬版）；contract 的 roundLabel 仍由 buildCharts 原樣提供。 */
export function mobileTreeChart(chart: EliminationChart, bronzeId?: string) {
  const bronze = chart.sections.flatMap((section) => section.rounds.flatMap((round) => round.matches)).find((card) => card.row.id === bronzeId);
  const sections = chart.sections.filter((section) => section.region !== 'grand_final').map((section) => {
    const last = Number(section.rounds.at(-1)?.key.split(':').at(-1)) || section.rounds.length;
    const rounds = section.rounds.map((round, index) => ({ ...round,
      matches: round.matches.filter((card) => card !== bronze),
      title: section.region === 'placement' ? round.title : chart.doubleElim
        ? `${section.region === 'losers' ? '敗部' : '勝部'} 第 ${Number(round.key.split(':').at(-1)) || index + 1} 輪`
        : index === section.rounds.length - 1 ? '冠軍賽' : `${2 ** (last - (Number(round.key.split(':').at(-1)) || index + 1) + 1)} 強`,
    })).filter((round) => round.matches.length > 0);
    if (chart.doubleElim && (section.region === 'winners' || section.region === 'losers')) {
      rounds.push(...chart.sections.filter((item) => item.region === 'grand_final' && item.group === section.group)
        .flatMap((item) => item.rounds.map((round) => ({ ...round, title: '總決賽' }))));
    }
    return { ...section, rounds };
  }).filter((section) => section.rounds.length > 0);
  return { chart: { ...chart, sections }, bronze };
}

export interface PodiumRow { place: number; label: string; teamId: string | null; name: string }
const decided = (card: BracketCard | undefined, winner: boolean) => card?.row.badge === 'done' && (card.row.a.winner || card.row.b.winner)
  ? [card.row.a, card.row.b].find((side) => side.winner === winner) : undefined;

/** 名次先照既有排名 RankGroup；缺項只讀已判定的決賽勝負，不累計或另做排序。 */
export function treePodium(chart: EliminationChart, section: BracketSection, groups: readonly RankGroup[], bronze?: BracketCard): PodiumRow[] {
  const rows = groups.find((group) => group.id === String(section.group ?? 'all'))?.rows ?? [];
  const sameGroup = chart.sections.filter((item) => item.group === section.group);
  const winners = sameGroup.find((item) => item.region === 'winners')?.rounds.at(-1)?.matches[0];
  const losers = sameGroup.find((item) => item.region === 'losers')?.rounds.at(-1)?.matches[0];
  const final = sameGroup.find((item) => item.region === 'grand_final')?.rounds.at(-1)?.matches[0];
  const count = chart.doubleElim ? 3 : bronze ? 4 : 2;
  return Array.from({ length: count }, (_, index) => {
    const place = index + 1;
    const ranked = rows.find((row) => row.rank === place && row.teamId !== null);
    const side = place === 1 ? decided(final ?? winners, true) : place === 2
      ? decided(final ?? (chart.doubleElim ? losers : winners), final ? false : !!chart.doubleElim)
      : chart.doubleElim ? decided(losers, false) : decided(bronze, place === 3);
    return { place, label: ['冠軍', '亞軍', '季軍', '第 4 名'][index], teamId: ranked?.teamId ?? side?.teamId ?? null, name: ranked?.team ?? side?.name ?? '待定' };
  });
}

export const treeScrollIndex = (left: number, stride: number, count: number, max: number) =>
  max > 0 && left >= max - 1 ? count - 1 : Math.max(0, Math.min(count - 1, Math.round(left / stride)));
