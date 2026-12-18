import type { BracketMatchNode, BracketSide } from '@/components/BracketTree';
import { MatchBox, PlaceBox, PrintPage } from '@/ds';
import { seedOrder } from '@/lib/engine';
import { PrintDocument } from '@/lib/print/PrintDocument';
import { layoutBracket, parseBracketKey, REGION_LABELS, type BracketNodeLayout } from '@/lib/stages/bracket';
import { describeMatchKey, GRAND_FINAL_LABELS, matchNumberLabel, stageFormatLabel } from '@/lib/stages/labels';
import { formatScheduledTime } from '@/lib/stages/schedule';
import type { MatchRecord } from '@/lib/stages/types';
import { posterSubtitle } from '@/lib/tournaments/publication-stats';
import type { StageSection } from '../model';
import { Sheet } from './LegacySheet';
import type { PrintSheetProps, PrintSheetOutput } from './types';
import styles from './EliminationSheet.module.css';

const BRACKET_METRICS = {
  nodeWidth: 176,
  nodeHeight: 70,
  columnGap: 24,
  rowPitch: 88,
  regionGap: 92,
  padding: 50,
};

function shortMatchLabel(node: BracketNodeLayout, single: boolean, matchNo: number | null): string {
  const number = matchNumberLabel(matchNo);
  if (node.region === 'grand_final') return [number, node.round === 1 ? '總決賽' : `總決賽第 ${node.round} 場`].filter(Boolean).join(' · ');
  if (node.region === 'placement') return [number, describeMatchKey(node.key, undefined, single ? 'single_elim' : 'double_elim')].filter(Boolean).join(' · ');
  const roundName = single ? `第 ${node.round} 輪` : `${REGION_LABELS[node.region]} 第 ${node.round} 輪`;
  return [number, `${roundName} · 第 ${node.index} 場`].filter(Boolean).join(' · ');
}

function roundHeading(
  node: BracketNodeLayout,
  maxRound: number,
  doubleElimination: boolean,
): string {
  if (node.region === 'grand_final') return node.round === 1 ? '總決賽' : `總決賽第 ${node.round} 場`;
  if (node.region === 'placement') return '名次路徑';
  if (node.region !== 'winners') return `敗部 · 第 ${node.round} 輪`;

  const remaining = 2 ** (maxRound - node.round + 1);
  if (node.round === maxRound) return doubleElimination ? '勝部決賽' : '冠軍賽';
  if (remaining >= 4) return `${remaining} 強`;
  return `第 ${node.round} 輪`;
}

const PLACEMENT_RANK_LABELS = ['冠軍', '亞軍', '季軍', '殿軍'];

/** The places the stage promises to decide (名次範圍), and no more. */
export function printedPlacementRanks(placementScope: number | undefined): number[] {
  return Array.from({ length: placementScope ?? 2 }, (_unused, index) => index + 1);
}

export function placementRankLabel(rank: number): string {
  return PLACEMENT_RANK_LABELS[rank - 1] ?? `第 ${rank} 名`;
}

function diagramSideName(
  name: string,
  teamId: string | null,
  teamNames: ReadonlyMap<string, string>,
  isLosersBracket: boolean,
): string {
  if (teamId !== null) return teamNames.get(teamId) ?? '（已刪除的隊伍）';
  if (name === '輪空' || name === '不用打') return name;
  if (isLosersBracket && name.includes('敗者')) return name;
  return name;
}

function PrintableBracketDiagram({
  section,
  stageMatches,
  teamNames,
}: {
  section: Extract<StageSection, { kind: 'elimination' }>;
  stageMatches: readonly MatchRecord[];
  teamNames: ReadonlyMap<string, string>;
}) {
  const layout = layoutBracket(
    section.nodes.map((node) => node.key),
    BRACKET_METRICS,
  );
  const nodesByKey = new Map(section.nodes.map((node) => [node.key, node]));
  const matchesByKey = new Map(stageMatches.map((match) => [match.matchKey, match]));
  const positionsByColumn = new Map<string, BracketNodeLayout>();

  for (const node of layout.nodes) {
    const key = `${node.region}:${node.column}`;
    const existing = positionsByColumn.get(key);
    if (existing === undefined || node.y < existing.y) positionsByColumn.set(key, node);
  }

  const maxRound = Math.max(1, ...layout.nodes.filter((node) => node.region === 'winners').map((node) => node.round));
  const source = section.championSourceKey === null
    ? undefined
    : layout.nodes.find((node) => node.key === section.championSourceKey);
  const champion = source === undefined
    ? null
    : {
        x: source.x + source.width + BRACKET_METRICS.columnGap,
        y: source.centerY - BRACKET_METRICS.nodeHeight / 2,
      };
  // A double-elimination losers bracket can run more columns than the winners
  // bracket, so the champion box is not always the right-most thing drawn.
  const drawingWidth = champion === null
    ? layout.width
    : Math.max(layout.width, champion.x + BRACKET_METRICS.nodeWidth + BRACKET_METRICS.padding);

  return (
    <div className={`print-bracket-area${section.stage.format === 'double_elim' ? ' print-bracket-area--double' : ''}`}>
      <svg
        className="print-bracket-diagram"
        viewBox={`0 0 ${drawingWidth} ${layout.height}`}
        width={drawingWidth}
        height={layout.height}
        role="img"
        aria-label={`${section.stage.name} 對戰圖`}
      >
        <g className="print-bracket-connectors">
          {layout.edges.map((edge) => (
            <path key={`${edge.from}-${edge.to}`} d={edge.d} />
          ))}
          {source !== undefined && champion !== null && (
            <path d={`M ${source.x + source.width} ${source.centerY} L ${champion.x} ${source.centerY}`} />
          )}
        </g>

        {section.stage.format === 'double_elim' &&
          layout.regions
            .filter((region) => region.region === 'winners' || region.region === 'losers')
            .map((region) => (
              <text
                key={`region-${region.region}`}
                className="print-bracket-region"
                x={region.x}
                y={region.y - 27}
              >
                {region.label}
              </text>
            ))}

        {[...positionsByColumn.entries()].map(([key, node]) => (
          <text
            key={key}
            className="print-bracket-round"
            x={node.x + node.width / 2}
            y={node.y - 12}
            textAnchor="middle"
          >
            {roundHeading(node, maxRound, section.stage.format === 'double_elim')}
          </text>
        ))}

        {layout.nodes.map((position) => {
          const node = nodesByKey.get(position.key);
          const match = matchesByKey.get(position.key);
          if (node === undefined || match === undefined) return null;
          const matchLabel = matchNumberLabel(match.matchNo)
            ?? shortMatchLabel(position, section.stage.format === 'single_elim', null);
          const meta = [
            matchLabel,
            match.courtNo === null ? '場地 —' : `場地 ${match.courtNo}`,
            formatScheduledTime(match) ?? '時間未定',
          ].join(' · ');
          const loserSide = match.status === 'done' && match.scoreA !== null && match.scoreB !== null && match.scoreA !== match.scoreB
            ? (match.scoreA < match.scoreB ? 'a' : 'b')
            : null;
          const note = node.voided
            ? '不用打'
            : node.conditional && match.scoreA === null && match.scoreB === null
              ? '若需要才打'
              : '';

          return (
            <g key={position.key} className="print-bracket-match">
              <rect x={position.x} y={position.y} width={position.width} height={position.height} />
              <line
                x1={position.x}
                y1={position.y + 24}
                x2={position.x + position.width}
                y2={position.y + 24}
              />
              <line
                x1={position.x}
                y1={position.y + 47}
                x2={position.x + position.width}
                y2={position.y + 47}
              />
              <text className="print-bracket-match-meta" x={position.x + 7} y={position.y + 15}>
                {meta}
              </text>
              <text className={loserSide === 'a' ? 'print-bracket-team print-bracket-loser' : 'print-bracket-team'} x={position.x + 7} y={position.y + 40}>
                {diagramSideName(node.a.name, match.teamAId, teamNames, position.region === 'losers')}
              </text>
              <text className="print-bracket-score" x={position.x + position.width - 7} y={position.y + 40} textAnchor="end">
                {match.scoreA ?? '____'}
              </text>
              <text className={loserSide === 'b' ? 'print-bracket-team print-bracket-loser' : 'print-bracket-team'} x={position.x + 7} y={position.y + 63}>
                {diagramSideName(node.b.name, match.teamBId, teamNames, position.region === 'losers')}
              </text>
              <text className="print-bracket-score" x={position.x + position.width - 7} y={position.y + 63} textAnchor="end">
                {match.scoreB ?? '____'}
              </text>
              {note !== '' && (
                <text className="print-bracket-note" x={position.x + position.width - 7} y={position.y + position.height + 11} textAnchor="end">
                  {note}
                </text>
              )}
            </g>
          );
        })}

        {champion !== null && (
          <g className="print-bracket-champion">
            <rect x={champion.x} y={champion.y} width={BRACKET_METRICS.nodeWidth} height={BRACKET_METRICS.nodeHeight} />
            <line
              x1={champion.x}
              y1={champion.y + 24}
              x2={champion.x + BRACKET_METRICS.nodeWidth}
              y2={champion.y + 24}
            />
            <text className="print-bracket-match-meta" x={champion.x + 7} y={champion.y + 15}>冠軍</text>
            <text className="print-bracket-team" x={champion.x + 7} y={champion.y + 51}>
              {section.champion?.name ?? '________________'}
            </text>
          </g>
        )}
      </svg>

      {section.stage.format === 'double_elim' && (
        <aside className="print-placement-list">
          <h2>名次</h2>
          {printedPlacementRanks(section.stage.config.placementScope).map((rank) => (
            <p key={rank}>
              <span>{placementRankLabel(rank)}</span>
              <strong>{(rank === 1 ? section.champion?.name : undefined) ?? '________________'}</strong>
            </p>
          ))}
        </aside>
      )}
    </div>
  );
}
function renderLegacyEliminationSheet({
  section, stageMatches, teamNames, tournamentName, divisionName, eventMeta,
}: PrintSheetProps<'elimination'>): PrintSheetOutput {
  const formatDetail = [
    stageFormatLabel(section.stage.format, section.stage.config.groupCount),
    ...(section.stage.format === 'double_elim'
      ? [GRAND_FINAL_LABELS[section.stage.config.grandFinal ?? 'none']]
      : []),
    `名次範圍前 ${section.stage.config.placementScope ?? 2} 名`,
    `目標 ${section.stage.config.pointsToWin} 分`,
  ].join(' · ');

  return {
    legacy: true,
    content: (
      <Sheet
        key={section.stage.id}
        className="print-sheet--landscape"
        tournamentName={tournamentName}
        divisionName={divisionName}
        eventMeta={eventMeta}
        section={section}
        detail={formatDetail}
        body={<PrintableBracketDiagram section={section} stageMatches={stageMatches} teamNames={teamNames} />}
      />
    ),
  };
}

const SHEET_WIDTH = 1027;
const MATCH_WIDTH = 150;
const MATCH_HEIGHT = 54;
const PLACE_HEIGHT = 34;
const LABEL_OFFSET = 17;
const CENTER_Y = 291;
const TILE_HEIGHT = 620;

type MatchPoint = { x: number; y: number };
type DiagramLine = { from: MatchPoint; to: MatchPoint };
type MatchPosition = MatchPoint & { node: BracketMatchNode; align: 'left' | 'right' | 'center'; label?: string };
type PlacePosition = MatchPoint & { label: string; name?: string };
type RoundHeading = { x: number; label: string; align: 'left' | 'right' };

function singleDrawSize(nodes: readonly BracketMatchNode[]): number {
  const rounds = nodes.flatMap(({ key }) => {
    const position = parseBracketKey(key);
    return position?.region === 'winners' ? [position.round] : [];
  });
  return 2 ** Math.max(1, ...rounds);
}

function singleBracketDiagram(nodes: readonly BracketMatchNode[], size: number) {
  const nodeByKey = new Map(nodes.map(node => [node.key, node]));
  const matches: MatchPosition[] = [];
  const places: PlacePosition[] = [];
  const headings: RoundHeading[] = [];
  const lines: DiagramLine[] = [];
  const finalRound = Math.log2(size);
  const tiled = size > 16;
  const columnStep = MATCH_WIDTH + (tiled ? 24 : 20);
  const rightOrigin = size === 64 ? 1738 : size === 32 ? 1564 : SHEET_WIDTH - MATCH_WIDTH;
  const centerX = size === 64 ? 862 : size === 32 ? 782 : (SHEET_WIDTH - MATCH_WIDTH) / 2;
  const semifinalY = size === 64 ? 581 : size === 32 ? 321 : CENTER_Y;

  function leafY(index: number) {
    if (size === 64 && index >= 8) return 674 + 74 * (index - 8);
    if (tiled) return 62 + 74 * index;
    return CENTER_Y + (index + 0.5 - size / 8) * 142;
  }

  function line(x1: number, y1: number, x2: number, y2: number) {
    lines.push({ from: { x: x1, y: y1 }, to: { x: x2, y: y2 } });
  }

  function side(right: boolean): MatchPoint | undefined {
    const align = right ? 'right' : 'left';
    let previous: (MatchPoint | undefined)[] = [];
    for (let round = 1; round < finalRound; round++) {
      const count = size / 2 ** (round + 1);
      const offset = (round - 1) * columnStep;
      const x = right ? rightOrigin - offset : offset;
      headings.push({ x, align, label: `${count * 4} 強` });
      previous = Array.from({ length: count }, (_, index) => {
        const rowSpan = 2 ** (round - 1);
        const firstLeaf = rowSpan * index;
        const y = size === 64 && round === finalRound - 1
          ? semifinalY : (leafY(firstLeaf) + leafY(firstLeaf + rowSpan - 1)) / 2;
        const node = nodeByKey.get(`se:r${round}:m${index + 1 + (right ? count : 0)}`);
        if (!node) return undefined;
        const inputs = previous.slice(index * 2, index * 2 + 2).filter(point => point !== undefined);
        const targetX = right ? x + MATCH_WIDTH : x;
        const halfGap = (columnStep - MATCH_WIDTH) / 2;
        const joinX = targetX + (right ? halfGap : -halfGap);
        for (const input of inputs) {
          line(right ? input.x : input.x + MATCH_WIDTH, input.y, joinX, input.y);
        }
        if (inputs.length) {
          line(joinX, Math.min(y, ...inputs.map(point => point.y)), joinX, Math.max(y, ...inputs.map(point => point.y)));
          line(joinX, y, targetX, y);
        }
        matches.push({ node, x, y, align });
        return { x, y };
      });
    }
    return previous[0];
  }

  const left = side(false);
  const right = side(true);
  const center = centerX + MATCH_WIDTH / 2;
  if (left && right) line(left.x + MATCH_WIDTH, semifinalY, right.x, semifinalY);
  const final = nodeByKey.get(`se:r${finalRound}:m1`);
  if (final) {
    const y = semifinalY - (tiled ? 60 : 84);
    matches.push({ node: final, x: centerX, y, align: 'center', label: '冠軍賽' });
    if (left && right) line(center, y + MATCH_HEIGHT / 2, center, semifinalY);
    const placeY = y - MATCH_HEIGHT / 2 - 52;
    places.push({ x: centerX, y: placeY, label: '冠軍', name: winningName(final) });
    line(center, placeY + PLACE_HEIGHT / 2, center, y - MATCH_HEIGHT / 2 - LABEL_OFFSET);
  }
  const third = nodeByKey.get('pl:p3-4');
  if (third) {
    const y = size === 64 ? 714 : semifinalY + 104;
    matches.push({ node: third, x: centerX, y, align: 'center', label: '季軍賽' });
    const placeY = y + MATCH_HEIGHT / 2 + 52;
    places.push({ x: centerX, y: placeY, label: '季軍', name: winningName(third) });
    line(center, y + MATCH_HEIGHT / 2, center, placeY - PLACE_HEIGHT / 2 - LABEL_OFFSET);
  }
  for (const node of nodes) {
    if (parseBracketKey(node.key)?.region !== 'placement' || node === third) continue;
    const index = ['pl:p5-8:s1', 'pl:p5-8:s2', 'pl:p5-6', 'pl:p7-8'].indexOf(node.key);
    if (index >= 0) {
      const xs = size === 64 ? [348, 522, 696, 1042] : size === 32 ? [174, 348, 522, 1042] : [170, 349, 528, 707];
      const y = size === 64 ? 1161 : size === 32 ? 550 : 557;
      matches.push({ node, x: xs[index], y, align: 'center', label: describeMatchKey(node.key) });
    }
  }
  return { headings, matches, places, lines };
}

function winningName(node: BracketMatchNode) {
  if (node.status !== 'done' && node.status !== 'bye') return undefined;
  return node.a.won ? node.a.name : node.b.won ? node.b.name : undefined;
}

function singlePrintSeeds(nodes: readonly BracketMatchNode[], size: number) {
  const seedByTeam = new Map<string, number>();
  const order = seedOrder(size);
  for (const node of nodes) {
    const position = parseBracketKey(node.key);
    if (position?.region !== 'winners' || position.round !== 1) continue;
    for (const [index, team] of [node.a, node.b].entries()) {
      if (team.teamId) seedByTeam.set(team.teamId, order[2 * (position.index - 1) + index]);
    }
  }
  return seedByTeam;
}

function printMatchTeam(team: BracketSide, seedByTeam: ReadonlyMap<string, number>) {
  if (!team.teamId && team.name !== '輪空' && team.name !== '不用打') return null;
  return {
    name: team.name,
    seed: team.teamId ? seedByTeam.get(team.teamId) : null,
    score: team.score,
    winner: team.won,
  };
}

function SingleDiagram({ diagram, matchesByKey, seeds, champion }: {
  diagram: ReturnType<typeof singleBracketDiagram>;
  matchesByKey: ReadonlyMap<string, MatchRecord>;
  seeds: ReadonlyMap<string, number>;
  champion: string | undefined;
}) {
  return (
    <div className={styles.diagram}>
      <svg className={styles.lines} aria-hidden="true">
        {diagram.lines.map(({ from, to }, index) => (
          <line key={index} x1={from.x} y1={from.y} x2={to.x} y2={to.y} />
        ))}
      </svg>
      {diagram.headings.map(heading => (
        <span key={heading.x} className={styles.heading} style={{ left: heading.x, textAlign: heading.align }}>
          {heading.label}
        </span>
      ))}
      {diagram.matches.map(({ node, x, y, align, label }) => {
        const match = matchesByKey.get(node.key);
        const metadata = [
          label,
          node.matchNo === null ? null : `#${node.matchNo}`,
          (match && formatScheduledTime(match)) ?? '時間未定',
          match?.courtNo == null ? null : `場地 ${match.courtNo}`,
        ].filter(Boolean).join(' · ');
        return (
          <div key={node.key} className={styles.match} data-match-key={node.key} data-align={align}
            style={{ left: x, top: y - MATCH_HEIGHT / 2 }}>
            <span className={styles.metadata}>{metadata}</span>
            <MatchBox className={styles.matchBox} teams={[printMatchTeam(node.a, seeds), printMatchTeam(node.b, seeds)]} />
          </div>
        );
      })}
      {diagram.places.map(place => (
        <PlaceBox key={place.label} className={styles.place} style={{ left: place.x, top: place.y - PLACE_HEIGHT / 2 }}
          label={<span className={styles.metadata}>{place.label}</span>}>
          {place.label === '冠軍' ? champion ?? place.name : place.name}
        </PlaceBox>
      ))}
    </div>
  );
}

const TILES_32 = [
  { column: 0, row: 0, position: '左' },
  { column: 1, row: 0, position: '右', instruction: '沿左緣虛線剪下，貼齊第 1 張' },
] as const;

const TILES_64 = [
  { column: 0, row: 0, position: '左上' },
  { column: 1, row: 0, position: '右上', instruction: '沿左緣虛線剪下，貼齊第 1 張' },
  { column: 0, row: 1, position: '左下', instruction: '沿上緣虛線剪下，貼齊第 1 張' },
  { column: 1, row: 1, position: '右下', instruction: '沿左緣、上緣虛線剪下，貼齊第 2、3 張' },
] as const;

function diagramTile(diagram: ReturnType<typeof singleBracketDiagram>, column: number, row: number) {
  const xMin = column * SHEET_WIDTH;
  const yMin = row * TILE_HEIGHT;
  const xMax = xMin + SHEET_WIDTH;
  const yMax = yMin + TILE_HEIGHT;
  const local = <T extends MatchPoint>(point: T) => ({ ...point, x: point.x - xMin, y: point.y - yMin });
  const fitsX = (x: number) => x >= xMin && x + MATCH_WIDTH <= xMax;
  const fitsBox = (point: MatchPoint, height: number) =>
    fitsX(point.x) && point.y - height / 2 - LABEL_OFFSET >= yMin && point.y + height / 2 <= yMax;
  const visibleLines = diagram.lines.flatMap(({ from, to }): DiagramLine[] => {
    if (from.x === to.x) {
      if (from.x < xMin || from.x > xMax) return [];
      const start = Math.max(yMin, Math.min(from.y, to.y));
      const end = Math.min(yMax, Math.max(from.y, to.y));
      return start < end ? [{ from: local({ x: from.x, y: start }), to: local({ x: to.x, y: end }) }] : [];
    }
    if (from.y < yMin || from.y > yMax) return [];
    const start = Math.max(xMin, Math.min(from.x, to.x));
    const end = Math.min(xMax, Math.max(from.x, to.x));
    return start < end ? [{ from: local({ x: start, y: from.y }), to: local({ x: end, y: to.y }) }] : [];
  });

  return {
    headings: row === 0 ? diagram.headings.filter(heading => fitsX(heading.x))
      .map(heading => ({ ...heading, x: heading.x - xMin })) : [],
    matches: diagram.matches.filter(match => fitsBox(match, MATCH_HEIGHT)).map(local),
    places: diagram.places.filter(place => fitsBox(place, PLACE_HEIGHT)).map(local),
    lines: visibleLines,
  };
}

export function renderEliminationSheet(props: PrintSheetProps<'elimination'> & {
  eventDates: readonly string[];
  venue: string | null;
}): PrintSheetOutput {
  const { section, stageMatches, tournamentName, divisionName, eventDates, venue } = props;
  const size = singleDrawSize(section.nodes);
  if (section.stage.format === 'double_elim' || size > 64) return renderLegacyEliminationSheet(props);

  const detail = posterSubtitle(eventDates, venue);
  const diagram = singleBracketDiagram(section.nodes, size);
  const matchesByKey = new Map(stageMatches.map(match => [match.matchKey, match]));
  const seeds = singlePrintSeeds(section.nodes, size);
  const champion = section.champion?.name;
  const documentName = `對戰圖 · ${divisionName} ${size} 強`;
  const tiles = size === 64 ? TILES_64 : size === 32 ? TILES_32 : null;

  return {
    legacy: false,
    content: (
      <PrintDocument key={section.stage.id} orientation="landscape">
        {tiles ? tiles.map((tile, index) => (
          <PrintPage key={tile.position} className={styles.tilePage} eventName={index === 0 ? tournamentName : ''}
            documentName={documentName} detail={detail} range={`拼貼 · ${tile.position}`}
            data-tile={tile.position} data-first-tile={index === 0 || undefined}>
            <div className={styles.tile} data-horizontal-seam={tile.column === 0 ? 'right' : 'left'}
              data-vertical-seam={size === 64 ? tile.row === 0 ? 'bottom' : 'top' : undefined}>
              <SingleDiagram diagram={diagramTile(diagram, tile.column, tile.row)}
                matchesByKey={matchesByKey} seeds={seeds} champion={champion} />
            </div>
            {'instruction' in tile && <p className={styles.tileInstruction}>{tile.instruction}</p>}
          </PrintPage>
        )) : (
          <PrintPage className={styles.page} eventName={tournamentName} documentName={documentName} detail={detail}>
            <SingleDiagram diagram={diagram} matchesByKey={matchesByKey} seeds={seeds} champion={champion} />
          </PrintPage>
        )}
      </PrintDocument>
    ),
  };
}
