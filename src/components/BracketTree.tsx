/** Elimination draw: existing dependency layout, product tokens and match status. */

import { StartTimingBadge } from '@/components/StartTimingBadge';
import {
  BRACKET_METRICS,
  layoutBracket,
  type BracketNodeLayout,
  type BracketRegion,
} from '@/lib/stages/bracket';

import './BracketTree.css';
import { StatusBadge } from './StatusBadge';
import type { StatusKey } from '@/lib/ui/status';
import type { OverdueWindow, StartTiming } from '@/lib/ui/start-timing';
import { Check } from 'lucide-react';

export interface BracketSide {
  /** A team, a placeholder (`「預賽」第 1 名`), `輪空`, or `待定`. */
  name: string;
  /** The team on this side, for the public board's my-team highlight. Absent for a placeholder. */
  teamId?: string;
  score: number | null;
  won: boolean;
  /** Nobody is on this side of the fixture: the other side walks over. */
  empty: boolean;
  pending?: boolean;
}

export interface BracketMatchNode {
  /** `matches.match_key` — what the layout is derived from. */
  key: string;
  /** Tournament-wide match number. Null for an unplayed bye. */
  matchNo: number | null;
  a: BracketSide;
  b: BracketSide;
  /** The reset grand final, which may turn out not to be needed. */
  conditional: boolean;
  /**
   * Settled without being played: the stage ended before this match was needed.
   * Its sides already say so, so the 「若需要才打」 note is dropped — it is no
   * longer a question.
   */
  voided?: boolean;
  /** On the route the leader has taken through the draw. */
  highlighted: boolean;
  status?: StatusKey;
  time?: string;
  court?: string;
  actualClock?: string | null;
  timing?: StartTiming;
  overdueWindow?: OverdueWindow | null;
}

export interface BracketTreeProps {
  matches: readonly BracketMatchNode[];
  /** Accessible name for the drawing. Never omitted. */
  caption: string;
  /** One line under the drawing, for structure the lines cannot carry. */
  footnote?: string;
  /** The final visible node fed by the match that decides rank 1. */
  champion?: {
    sourceKey: string;
    name: string | null;
  };
  className?: string;
  /** Viewer supplies the single bounded scroller outside the drawing. */
  scroll?: 'contained' | 'external';
  /** Heading for each round column. Defaults to 第 N 輪 (總決賽 for the final). */
  roundHeading?: (position: { region: BracketRegion; round: number }) => string;
  /** Names for the region bands, when the defaults do not fit (e.g. 勝部／敗部 in a group). */
  regionNames?: Partial<Record<BracketRegion, string>>;
}

/*
 * Type sizes and inner offsets, in SVG user units — the same space the layout
 * works in, where one unit is one sixteenth of a rem.
 */
const SIZE = {
  name: 14,
  score: 14,
  round: 11,
  region: 12,
  note: 10,
  /** Height of one side's row inside a node. Two of them make the node. */
  header: 26,
  row: 26,
  /** Width of the score column at the right-hand end of a node. */
  scoreColumn: 34,
  inset: 12,
  /** One unit of the SVG is this fraction of a rem. */
  unitsPerRem: 16,
} as const;

/**
 * Roughly how wide a string renders, in user units.
 *
 * A server component cannot measure text, and a team name that runs past its box
 * is worse than one that is shortened — it lands on the connector beside it. CJK
 * is full-width and Latin averages a little over half, which is close enough to
 * pick a truncation point; the untruncated name is always in the node's
 * `<title>`, so nothing is actually lost.
 */
const FULL_WIDTH =
  /[\u1100-\u11FF\u2E80-\u9FFF\uA960-\uA97F\uAC00-\uD7FF\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6]/;

function textWidth(text: string, fontSize: number): number {
  let units = 0;

  for (const character of text) units += FULL_WIDTH.test(character) ? 1 : 0.55;

  return units * fontSize;
}

function fitText(text: string, maxWidth: number, fontSize: number): string {
  if (textWidth(text, fontSize) <= maxWidth) return text;

  const characters = [...text];
  const ellipsis = textWidth('…', fontSize);
  let width = 0;
  let kept = 0;

  while (kept < characters.length) {
    const next = width + textWidth(characters[kept], fontSize);
    if (next + ellipsis > maxWidth) break;
    width = next;
    kept += 1;
  }

  return `${characters.slice(0, Math.max(1, kept)).join('')}…`;
}

function roundLabel(region: BracketRegion, round: number): string {
  if (region === 'grand_final') return round === 1 ? '總決賽' : '總決賽 第 2 場';

  return `第 ${round} 輪`;
}

interface SideRowProps {
  side: BracketSide;
  node: BracketNodeLayout;
  /** Top of this side's row within the node. */
  top: number;
  /** The other side has won, so this one is the loser (#193). */
  loser?: boolean;
}

function SideRow({ side, node, top, loser = false }: SideRowProps) {
  const nameWidth = node.width - SIZE.inset * 2 - SIZE.scoreColumn - 26;
  const baseline = top + SIZE.row / 2 + SIZE.name * 0.36;

  return (
    <>
      {/* Transparent until the public board's my-team rule fills it. */}
      {side.teamId !== undefined && (
        <rect
          data-team-id={side.teamId}
          x={node.x + 1}
          y={top + 1}
          width={node.width - 2}
          height={SIZE.row - 1}
          fill="none"
          aria-hidden="true"
        />
      )}
      <text
        className={[
          'bracket-node-name',
          side.won ? 'bracket-node-name--winner' : null,
          loser ? 'bracket-node-name--loser' : null,
          side.empty || side.pending ? 'bracket-node-name--empty' : null,
        ]
          .filter((part) => part !== null)
          .join(' ')}
        x={node.x + SIZE.inset}
        y={baseline}

      >
        {fitText(side.name, nameWidth, SIZE.name)}
        <title>{side.name}</title>
      </text>

      {side.won && <g className="bracket-node-win" transform={`translate(${node.x + node.width - SIZE.scoreColumn - 22} ${top + 7})`}><Check width={12} height={12} /><text x={13} y={10}>勝</text></g>}

      {side.score !== null && (
        <text
          className={`bracket-node-score${side.won ? ' bracket-node-score--winner' : ''}`}
          x={node.x + node.width - SIZE.inset}
          y={baseline}

          textAnchor="end"
        >
          {side.score}
        </text>
      )}
    </>
  );
}

export function BracketTree({
  matches,
  caption,
  footnote,
  champion,
  className,
  scroll = 'contained',
  roundHeading,
  regionNames,
}: BracketTreeProps) {
  // Half a row pitch between the winners and losers bands (was 180, a large empty gap).
  const metrics = { ...BRACKET_METRICS, nodeWidth: 232, nodeHeight: 104, rowPitch: 140, regionGap: 70 };
  const layout = layoutBracket(matches.map((match) => match.key), metrics);

  if (layout.nodes.length === 0) return null;

  const nodeData = new Map(matches.map((match) => [match.key, match]));
  const highlighted = new Set(
    matches.filter((match) => match.highlighted).map((match) => match.key),
  );
  const championSource =
    champion === undefined
      ? undefined
      : layout.nodes.find((node) => node.key === champion.sourceKey);
  const championNode =
    champion === undefined || championSource === undefined
      ? null
      : {
          x:
            championSource.x + championSource.width + BRACKET_METRICS.columnGap,
          y: championSource.centerY - metrics.nodeHeight / 2,
          width: metrics.nodeWidth,
          height: metrics.nodeHeight,
          centerY: championSource.centerY,
        };
  const drawingWidth =
    championNode === null
      ? layout.width
      : Math.max(
          layout.width,
          championNode.x + championNode.width + BRACKET_METRICS.padding,
        );
  const accessibleCaption =
    championNode === null
      ? caption
      : `${caption}，冠軍：${champion?.name ?? '待定'}`;

  /*
   * Round headings, one per column of each region. Taken from the region's own
   * round numbers rather than from the column index: the columns are positions
   * in the dependency order, and telling a director that the losers' final is
   * "round 5" when the draw sheet in their hand says 敗部 第 4 輪 is worse than
   * saying nothing.
   */
  const headings = layout.regions.flatMap((region) => {
    const seen = new Map<number, BracketNodeLayout>();

    for (const node of layout.nodes) {
      if (node.region !== region.region) continue;
      if (!seen.has(node.column)) seen.set(node.column, node);
    }

    return [...seen.values()].map((node) => ({
      key: `${region.region}-${node.column}`,
      x: node.x,
      y: region.y - 14,
      text: roundHeading ? roundHeading({ region: node.region, round: node.round }) : roundLabel(node.region, node.round),
    }));
  });

  const regionLabels: Record<BracketRegion, string> = { winners: '冠軍路徑', losers: '敗部', grand_final: '總決賽', placement: '名次路徑', ...regionNames };

  return (
    <figure className={className}>
      {/* Only the drawing scrolls; the footnote below stays whole (#189). */}
      <div
        tabIndex={scroll === 'external' ? undefined : 0}
        role={scroll === 'external' ? undefined : 'region'}
        aria-label={scroll === 'external' ? caption : `${caption}，可捲動`}
        className={scroll === 'external' ? 'bracket-external' : 'bracket-scroll'}
      >
      <svg
        className="bracket-svg"
        viewBox={`0 0 ${drawingWidth} ${layout.height}`}
        role="img"
        aria-label={accessibleCaption}
        /* Sized in rem so the drawing follows the reader's text size. The
           container scrolls; the page does not. Print overrides both. */
        style={{
          width: `${drawingWidth / SIZE.unitsPerRem}rem`,
          height: `${layout.height / SIZE.unitsPerRem}rem`,
        }}
      >
        <title>{caption}</title>

        {layout.regions.filter((region) => region.region !== 'grand_final').map((region) => (
            <rect
              key={`band-${region.region}`}
              x={region.x - SIZE.inset * 2}
              y={region.y - 30}
              width={region.width + SIZE.inset * 4}
              height={region.height + 46}
              className="bracket-region-band bracket-rounded"
            />
          ))}

        {layout.regions.map((region) => (
            <text
              key={`label-${region.region}`}
              className="bracket-region-label"
              x={region.x - SIZE.inset * 2}
              y={region.y - 40}

            >
              {regionLabels[region.region]}
            </text>
          ))}

        <g>
          {headings.map((heading) => (
            <text
              key={heading.key}
              className="bracket-round-label"
              x={heading.x}
              y={heading.y}

            >
              {heading.text}
            </text>
          ))}
        </g>

        {/* Plain connectors first, so a shared corner reads as the highlighted
            path continuing rather than as the grey line drawn over it. */}
        <g>
          {layout.edges
            .map((edge) => ({
              ...edge,
              lit: highlighted.has(edge.from) && highlighted.has(edge.to),
            }))
            .sort((x, y) => Number(x.lit) - Number(y.lit))
            .map((edge) => (
              <path
                key={`${edge.from}>${edge.to}`}
                className={`bracket-edge${edge.lit ? ' bracket-edge--path' : ''}`}
                d={edge.d}
              />
            ))}
          {championNode !== null && championSource !== undefined && (
            <path
              className={`bracket-champion-connector${champion?.name !== null ? ' bracket-champion-connector--decided' : ''}`}
              d={`M ${championSource.x + championSource.width} ${championSource.centerY} L ${championNode.x} ${championNode.centerY}`}
            />
          )}
        </g>

        {layout.nodes.map((node) => {
          const data = nodeData.get(node.key);

          if (!data) return null;

          // A live match shows neither side as the winner yet.
          const sideA = data.status === 'live' ? { ...data.a, won: false } : data.a;
          const sideB = data.status === 'live' ? { ...data.b, won: false } : data.b;

          return (
            <g
              key={node.key}
              className={[
                'bracket-node',
                data.highlighted ? 'bracket-node--path' : null,
                data.status === 'live' ? 'bracket-node--live' : null,
                data.conditional ? 'bracket-node--conditional' : null,
              ]
                .filter((part) => part !== null)
                .join(' ')}
            >
              <rect
                className="bracket-node-box bracket-rounded"
                x={node.x}
                y={node.y}
                width={node.width}
                height={node.height}
              />
      {data.status === 'live' && <foreignObject x={node.x} y={node.y} width={node.width} height={node.height} overflow="visible"><div className="bracket-live-ring bocce-live-pulse" /></foreignObject>}
      {data.matchNo !== null && (
        <text
          className="bracket-node-number"
          x={node.x + SIZE.inset}
          y={node.y + 11}

        >
          場次 {data.matchNo}
        </text>
      )}
      <text className="bracket-node-meta" data-start-timing-scheduled={data.actualClock ? 'hidden' : 'visible'} x={node.x + SIZE.inset} y={node.y + 22}><title>{[data.time, data.court].filter(Boolean).join(' · ')}</title>{fitText([data.time, data.court].filter(Boolean).join(' · '), node.width - SIZE.inset * 2, SIZE.note)}</text>
      {data.actualClock != null && <text className="bracket-node-meta" data-start-timing x={node.x + SIZE.inset} y={node.y + 22}><title>{[data.time && `預定 ${data.time}`, `實際 ${data.actualClock}`, data.court].filter(Boolean).join(' · ')}</title>{fitText([`實際 ${data.actualClock}`, data.court].filter(Boolean).join(' · '), node.width - SIZE.inset * 2, SIZE.note)}</text>}
      <line
        className="bracket-node-rule"
        x1={node.x}
        y1={node.y + SIZE.header}
        x2={node.x + node.width}
        y2={node.y + SIZE.header}
      />
      <line
        className="bracket-node-rule"
        x1={node.x}
        y1={node.y + SIZE.header + SIZE.row}
        x2={node.x + node.width}
        y2={node.y + SIZE.header + SIZE.row}
      />

      <SideRow side={sideA} loser={!sideA.won && sideB.won} node={node} top={node.y + SIZE.header} />
      <SideRow side={sideB} loser={!sideB.won && sideA.won} node={node} top={node.y + SIZE.header + SIZE.row} />
      <foreignObject x={node.x + 8} y={node.y + 80} width={node.width - 16} height={24}>
        <div className="bracket-node-status"><StatusBadge status={data.status ?? (data.voided ? 'nop' : 'sched')} /><StartTimingBadge timing={data.timing ?? null} overdueWindow={data.overdueWindow ?? null} />{data.conditional && !data.voided && <span>條件場次</span>}</div>
      </foreignObject>

              {/* 「若需要才打」 is a question about a match nobody has played
                  yet. Once the answer is in — it was played, or the stage ended
                  without it — the note is dropped rather than left contradicting
                  the score beside it. */}
              {data.conditional &&
                data.voided !== true &&
        data.a.score === null &&
                data.b.score === null && (
                  <text
                    className="bracket-node-note"
                    x={node.x}
                    y={node.y + node.height + 14}

                  >
                    若需要才打
                  </text>
                )}
            </g>
          );
        })}

        {championNode !== null && (
          <g
            className={`bracket-champion${champion?.name !== null ? ' bracket-champion--decided' : ''}`}
          >
            <title>{`冠軍：${champion?.name ?? '待定'}`}</title>
            <rect
              className="bracket-champion-box bracket-rounded"
              x={championNode.x}
              y={championNode.y}
              width={championNode.width}
              height={championNode.height}
            />
            <line
              className="bracket-node-rule"
              x1={championNode.x}
              y1={championNode.y + SIZE.row}
              x2={championNode.x + championNode.width}
              y2={championNode.y + SIZE.row}
            />
            <text
              className="bracket-champion-rank"
              x={championNode.x + SIZE.inset}
              y={championNode.y + SIZE.row / 2 + SIZE.round * 0.36}

            >
              冠軍
            </text>
            <text
              className="bracket-champion-name"
              x={championNode.x + SIZE.inset}
              y={championNode.y + SIZE.row + SIZE.row / 2 + SIZE.name * 0.36}

            >
              {fitText(champion?.name ?? '待定', championNode.width - SIZE.inset * 2, SIZE.name)}
            </text>
          </g>
        )}
      </svg>

      {scroll === 'external' && <details className="bracket-full-names">
        <summary>查看完整隊名與對戰</summary>
        <ul>{matches.map((match) => <li key={match.key}>{match.matchNo === null ? '未編號場次' : `#${match.matchNo}`} · {match.a.name} {match.a.score ?? '—'}：{match.b.score ?? '—'} {match.b.name}</li>)}</ul>
      </details>}
      </div>
      {footnote !== undefined && (
        <figcaption
          style={{
            font: 'var(--fw-regular) var(--fs-sm)/var(--lh-normal) var(--font-sans)',
            color: 'var(--text-muted)',
            marginTop: 'var(--space-3)',
          }}
        >
          {footnote !== undefined && <p>{footnote}</p>}
        </figcaption>
      )}
    </figure>
  );
}
