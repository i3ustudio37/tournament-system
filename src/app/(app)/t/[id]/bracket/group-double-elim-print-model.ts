import { seedOrder } from '@/lib/engine';
import { matchOutcomeSlotLabel } from '@participant/model/slot-label';
import { buildFeedEdges, layoutBracket, parseBracketKey } from '@/lib/stages/bracket';
import { describeMatchKey } from '@/lib/stages/labels';
import type { GroupEliminationBracket } from './model';

const MATCH_WIDTH = 150;
const COLUMN = 172;
const WINNERS_FINAL_Y = 102;
const LOSERS_FINAL_Y = 239;

type Node = GroupEliminationBracket['nodes'][number];
type Point = { x: number; y: number };
type PositionedMatch = Point & { node: Node };
type Heading = Point & { label: string };

/** Pack small groups four per landscape page, then reduce density for larger brackets. */
export function groupDoubleElimPrintPages(
  groups: readonly GroupEliminationBracket[],
): GroupEliminationBracket[][] {
  if (groups.length === 0) return [];

  const largestBracket = Math.max(...groups.map((group) => group.nodes.length));
  const pageSize = largestBracket <= 5 ? 4 : largestBracket <= 11 ? 2 : 1;
  const pages: GroupEliminationBracket[][] = [];

  for (let start = 0; start < groups.length; start += pageSize) {
    pages.push(groups.slice(start, start + pageSize));
  }

  return pages;
}

export function buildGroupDoubleElimPrintDiagram(group: GroupEliminationBracket) {
  const matches: PositionedMatch[] = [];
  const headings: Heading[] = [];
  const places: (Heading & { name?: string })[] = [];
  const nodes = group.nodes.flatMap(node => {
    const position = parseBracketKey(node.key);
    return position && position.region !== 'grand_final' ? [{ node, ...position }] : [];
  });
  const lastWinnerRound = Math.max(1, ...nodes.filter(node => node.region === 'winners').map(node => node.round));
  const lastLoserRound = Math.max(0, ...nodes.filter(node => node.region === 'losers').map(node => node.round));
  const compact = nodes.length <= 5 && lastWinnerRound <= 2 && lastLoserRound <= 2
    && nodes.every(node => node.region !== 'placement');
  const headingsTop: Heading[] = [
    { x: COLUMN, y: 0, label: '勝部決賽' },
    { x: 2 * COLUMN, y: 0, label: '第 1 名' },
  ];
  const keys = nodes.map(({ node }) => node.key);
  const flows = buildFeedEdges(keys);
  const seedByTeam = new Map<string, number>();
  const order = seedOrder(2 ** lastWinnerRound);
  const dropped: Record<string, string> = {};
  let width = 2 * COLUMN + MATCH_WIDTH;
  let height = 292;

  if (compact) {
    headingsTop.unshift({ x: 0, y: 0, label: '勝部第 1 輪' });
    headings.push(
      { x: 0, y: 167, label: '敗部第 1 輪' },
      { x: COLUMN, y: 167, label: '敗部決賽' },
      { x: 2 * COLUMN, y: 167, label: '第 2 名' },
    );
    for (const { node, region, round, index } of nodes) {
      const winners = region === 'winners';
      const final = round === (winners ? lastWinnerRound : lastLoserRound);
      const x = final ? COLUMN : 0;
      const y = winners ? final ? WINNERS_FINAL_Y : 67 + (index - 1) * 70 : final ? LOSERS_FINAL_Y : 225;
      matches.push({ x, y, node });
    }
  } else {
    const layout = layoutBracket(keys, {
      padding: 0, nodeWidth: MATCH_WIDTH, columnGap: COLUMN - MATCH_WIDTH, nodeHeight: 54, rowPitch: 90, regionGap: 64,
    });
    const top = 40;
    const matchByKey = new Map(nodes.map(({ node }) => [node.key, node]));
    const seenColumns = new Set<string>();
    headingsTop.length = 0;
    for (const position of layout.nodes) {
      const { key, region, round, x, centerY } = position;
      const node = matchByKey.get(key);
      if (!node) continue;
      matches.push({ x, y: centerY + top, node });
      const columnKey = `${region}:${x}`;
      if (seenColumns.has(columnKey)) continue;
      seenColumns.add(columnKey);
      if (region === 'winners') {
        headingsTop.push({ x, y: 0, label: round === lastWinnerRound ? '勝部決賽' : `勝部第 ${round} 輪` });
      } else {
        const regionY = layout.regions.find(entry => entry.region === region)?.y ?? 0;
        const label = region === 'placement' ? describeMatchKey(key)
          : round === lastLoserRound ? '敗部決賽' : `敗部第 ${round} 輪`;
        headings.push({ x, y: regionY + top - 36, label });
      }
    }
    width = Math.max(width, layout.width + COLUMN);
    height = Math.max(height, layout.height + top + 16);
  }

  const matchPositions = new Map(matches.map(match => [match.node.key, match]));
  const byRegion = new Map(nodes.map(node => [node.node.key, node.region]));
  const paths = flows.flatMap(edge => {
    if (edge.kind !== 'winner' || byRegion.get(edge.from) !== byRegion.get(edge.to)) return [];
    const from = matchPositions.get(edge.from);
    const to = matchPositions.get(edge.to);
    if (!from || !to) return [];
    const start = from.x + MATCH_WIDTH;
    const elbow = (start + to.x) / 2;
    const targetY = compact && byRegion.get(edge.to) === 'losers' ? from.y : to.y;
    return [`M ${start} ${from.y} H ${elbow} V ${targetY} H ${to.x}`];
  });

  for (const { node, region, round, index } of nodes) {
    if (region === 'winners' && round === 1) {
      [node.a, node.b].forEach((side, sideIndex) => {
        if (side.teamId) seedByTeam.set(side.teamId, order[(index - 1) * 2 + sideIndex]);
      });
    }
    if (region !== 'losers') continue;

    const incoming = flows.filter(edge => edge.to === node.key && byRegion.get(edge.from) !== undefined);
    if (!incoming.some(edge => edge.kind === 'loser')) continue;
    const sources = [...incoming].sort((a, b) => Number(a.kind === 'loser') - Number(b.kind === 'loser'))
      .flatMap(edge => {
        const source = matchPositions.get(edge.from)?.node;
        if (source?.matchNo == null || (edge.kind === 'loser' && source.status === 'bye')) return [];
        return [matchOutcomeSlotLabel(source.matchNo, edge.kind)];
      });
    if (sources.length) dropped[node.key] = sources.join(' 對 ');
  }

  for (const { rank, region, round, label, y } of [
    { rank: 1, region: 'winners', round: lastWinnerRound, label: '分組冠軍', y: WINNERS_FINAL_Y },
    { rank: 2, region: 'losers', round: lastLoserRound, label: '分組亞軍', y: LOSERS_FINAL_Y },
  ]) {
    const terminal = nodes.find(entry => entry.region === region && entry.round === round);
    const final = terminal && matchPositions.get(terminal.node.key);
    const x = compact ? COLUMN * 2 : final ? final.x + COLUMN : width - MATCH_WIDTH;
    const center = final?.y ?? y;
    if (final) paths.push(`M ${final.x + MATCH_WIDTH} ${center} H ${x}`);
    places.push({ x, y: center, label, name: group.placements.find(place => place.rank === rank)?.team?.name });
    if (!compact && rank === 1) headingsTop.push({ x, y: 0, label: '第 1 名' });
    if (!compact && rank === 2 && final) {
      const firstLoser = Math.min(...matches.filter(match => byRegion.get(match.node.key) === 'losers').map(match => match.y));
      headings.push({ x, y: firstLoser - 63, label: '第 2 名' });
    }
  }

  return { width, height, headingsTop, headings, matches, paths, places, dropped, seedByTeam };
}
