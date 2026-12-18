'use client';

import { roundRobinGroupWatermark, ROUND_ROBIN_WATERMARK_WEIGHT, ROUND_ROBIN_WATERMARK_LINE_HEIGHT } from '@participant/model/roundRobinWatermark';

import type { KeyboardEvent, MouseEvent, MouseEventHandler } from 'react';
import { roundRobinLabelBounds, roundRobinMatchAtPoint, ROUND_ROBIN_HIT_WIDTH, ROUND_ROBIN_PLAYING_LABEL, ROUND_ROBIN_SCORE_RADIUS } from '@participant/model/roundRobinHit';
import type { RoundRobinGroup } from '@participant/model/bracket';
import { roundRobinDiagramLayout, roundRobinTeamLines } from '@participant/ui/roundRobinLabels';
import styles from './bracket.module.css';

/** SVG 裡的「按鈕」：`<g role="button">`，滑鼠、觸控與鍵盤（Enter／空白鍵）都能開。 */
function press(onPress: () => void, onClick: MouseEventHandler<SVGGElement> = onPress) {
  return {
    role: 'button' as const,
    tabIndex: 0,
    onClick,
    onKeyDown: (event: KeyboardEvent<SVGGElement>) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      onPress();
    },
  };
}

const LEGEND = ['已完賽', '勝方', '進行中', '未開始'] as const;

/** 以目前300圖的螢幕字級為基準，放大到表格對應字級1.2倍為止。 */
export const scaledRoundRobinFont = (baseAt300: number, size: number, maximum: number) => Math.min(baseAt300 * size / 300, maximum);

/**
 * 循環賽「圖」（同 App `RoundRobinDiagram`）：隊伍排成正多邊形，每場比賽一條線。固定座標系
 * `-30 0 420 420`，等比縮放進容器。點線開比賽面板、點頂點開隊伍面板。
 */
export function RoundRobinDiagram({ group, followed, onMatch, onTeam, legend = true, size, textLimits }: {
  group: RoundRobinGroup;
  followed: ReadonlySet<string>;
  onMatch: (matchId: string) => void;
  onTeam: (teamId: string) => void;
  legend?: boolean;
  size?: number; textLimits?: { name: number; score: number; node: number };
}) {
  const layout = roundRobinDiagramLayout(group.teams.length);
  const watermark = roundRobinGroupWatermark(group);
  const centerY = group.teams.length === 4 ? 205 : 58 + (group.teams.length === 3 ? 342 / Math.sqrt(3) : 168);

  const edges = layout.edges.flatMap(({ a, b, scores }) => {
    const cell = group.cells[a][b];
    if (!cell) return [];
    const va = layout.vertices[a], vb = layout.vertices[b];
    const mid = { x: (va.x + vb.x) / 2, y: (va.y + vb.y) / 2 };
    const done = cell.row.badge === 'done';
    const playing = cell.row.badge === 'playing';
    const draw = cell.result === 'draw';
    const nums = cell.text.split(' : ');
    const labels = roundRobinLabelBounds(mid, done && nums.length === 2 ? scores : [], playing, draw);
    const target = { matchId: cell.matchId, from: va, to: vb, labels };
    return [{ a, b, scores, cell, va, vb, mid, done, playing, draw, nums, target }];
  });
  const targets = edges.map(({ target }) => target);
  const clickMatch = (event: MouseEvent<SVGGElement>, matchId: string) => {
    // 由鍵盤或輔助技術送出的 click 沒有指標位置，仍選取原本的按鈕。
    const matrix = event.detail > 0 ? event.currentTarget.ownerSVGElement?.getScreenCTM()?.inverse() : undefined;
    if (!matrix) {
      onMatch(matchId);
      return;
    }
    const { clientX, clientY } = event;
    const point = {
      x: matrix.a * clientX + matrix.c * clientY + matrix.e,
      y: matrix.b * clientX + matrix.d * clientY + matrix.f,
    };
    onMatch(roundRobinMatchAtPoint(point, targets) ?? matchId);
  };
  const font = (base: number, kind: 'name' | 'score' | 'node') => size && textLimits ? scaledRoundRobinFont(base * 300 / 420, size, textLimits[kind]) * 420 / size : base;
  return (
    <div className={styles.diagram} data-rr-content={legend || undefined}>
      <svg className={styles.diagramSvg} width="100%" height="100%" viewBox={`-30 0 420 ${layout.plotHeight}`} preserveAspectRatio="xMidYMid meet">
        {watermark && <text data-rr-watermark aria-hidden="true" pointerEvents="none" x={180} y={centerY} textAnchor="middle" dominantBaseline="central" fontSize={watermark.fontSize} fontWeight={ROUND_ROBIN_WATERMARK_WEIGHT} className={styles.groupWatermark}>
          {watermark.lines.map((line, index) => <tspan key={index} x={180} y={centerY + (index - (watermark.lines.length - 1) / 2) * watermark.fontSize * ROUND_ROBIN_WATERMARK_LINE_HEIGHT}>{line}</tspan>)}
        </text>}
        {edges.map(({ a, b, scores, cell, va, vb, mid, done, playing, draw, nums, target }) => {
          const marked = followed.has(group.teams[a].teamId) || followed.has(group.teams[b].teamId);
          const strokeWidth = playing || marked ? 3 : 1.5;

          return (
            <g key={`${a}-${b}`} aria-label={`${group.teams[a].name} 對 ${group.teams[b].name}`} data-edge={`${a}-${b}`} data-state={done ? 'done' : playing ? 'playing' : 'pending'} className={styles.hit} {...press(() => onMatch(cell.matchId), (event) => clickMatch(event, cell.matchId))}>
              {target.labels.map((bounds, index) => <rect {...bounds} key={`label-${index}`} data-label-hit aria-hidden="true" fill="transparent" pointerEvents="all" />)}
              <line x1={va.x} y1={va.y} x2={vb.x} y2={vb.y} stroke="var(--surface)" strokeOpacity={0.01} strokeWidth={ROUND_ROBIN_HIT_WIDTH} />
              <line
                data-edge-focus
                className={styles.edgeFocus}
                aria-hidden="true"
                pointerEvents="none"
                x1={va.x}
                y1={va.y}
                x2={vb.x}
                y2={vb.y}
                stroke="var(--focus-ring)"
                strokeWidth={strokeWidth + 6}
                strokeLinecap="round"
              />
              <line
                data-edge-line
                x1={va.x}
                y1={va.y}
                x2={vb.x}
                y2={vb.y}
                stroke={playing ? 'var(--accent)' : done ? 'var(--text-muted)' : 'var(--border-strong)'}
                strokeWidth={strokeWidth}
                strokeDasharray={done ? undefined : playing ? '7 5' : '3 4'}
              />
              {done && nums.length === 2
                ? scores.map((p, end) => {
                  const win = end === 0 ? cell.result === 'win' : cell.result === 'loss';
                  const from = end === 0 ? va : vb;

                  return (
                    <g key={end} data-end={end}>
                      {win && <line data-win-segment x1={from.x} y1={from.y} x2={p.x} y2={p.y} stroke="var(--success)" strokeWidth={marked ? 5 : 3.5} strokeLinecap="round" />}
                      <circle data-score-badge cx={p.x} cy={p.y} r={ROUND_ROBIN_SCORE_RADIUS} fill={draw ? 'var(--n-300)' : win ? 'var(--success)' : 'var(--surface)'} />
                      <text data-score x={p.x} y={p.y + 4} textAnchor="middle" fontSize={font(12, 'score')} fontWeight={800} fill={draw ? 'var(--on-accent)' : win ? 'var(--on-accent)' : 'var(--text)'}>{nums[end]}</text>
                    </g>
                  );
                })
                : playing && (
                  <g data-playing-pill>
                    <rect x={mid.x - ROUND_ROBIN_PLAYING_LABEL.width / 2} y={mid.y - ROUND_ROBIN_PLAYING_LABEL.height / 2} {...ROUND_ROBIN_PLAYING_LABEL} rx={10} fill="var(--surface)" stroke="var(--accent)" strokeWidth={1} />
                    <text x={mid.x} y={mid.y + 4} textAnchor="middle" fill="var(--accent)" fontSize={font(12, 'score')} fontWeight={600}>進行中</text>
                  </g>
                )}
              {draw && <g data-draw-mark><circle cx={mid.x} cy={mid.y} r={ROUND_ROBIN_SCORE_RADIUS} fill="var(--n-300)" /><text x={mid.x} y={mid.y + 4} textAnchor="middle" fill="var(--on-accent)" fontSize={font(12, 'score')} fontWeight={700}>和</text></g>}
            </g>
          );
        })}
        {layout.vertices.map((vertex, index) => {
          const team = group.teams[index];
          const marked = followed.has(team.teamId);
          const label = layout.labels[index];

          return (
            <g key={team.teamId} aria-label={team.name} data-vertex={team.teamId} data-followed={marked ? '' : undefined} className={styles.hit} {...press(() => onTeam(team.teamId))}>
              <circle data-vertex-circle cx={vertex.x} cy={vertex.y} r={13} fill="var(--text-subtle)" stroke="var(--text-subtle)" />
              <text x={vertex.x} y={vertex.y + 4} textAnchor="middle" fontSize={font(12, 'node')} fontWeight={700} fill="var(--on-accent)">{index + 1}</text>
              <text data-team-name x={label.x + label.width / 2} y={label.y + 12} textAnchor="middle" fontSize={font(14, 'name')} fontWeight={marked ? 800 : 600} fill={marked ? 'var(--info)' : 'var(--text)'} stroke="var(--surface)" strokeWidth={4} paintOrder="stroke" strokeLinejoin="round">{roundRobinTeamLines(team.name).map((line, index) => <tspan key={index} x={label.x + label.width / 2} dy={index ? 16 : 0}>{line}</tspan>)}</text>
            </g>
          );
        })}
      </svg>
      {legend && <RoundRobinLegend />}
    </div>
  );
}

export function RoundRobinLegend() {
  const weights = [1.5, 3.5, 2.5, 1.5];
  const strokes = ['var(--text-muted)', 'var(--success)', 'var(--accent)', 'var(--border-strong)'];
  return (
    <div className={styles.legend} data-rr-legend aria-label="比賽狀態圖例">
      {LEGEND.map((label, index) => (
        <span key={label}>
          <svg width="20" height="6" aria-hidden="true">
            <line x1="0" y1="3" x2="20" y2="3" stroke={strokes[index]}
              strokeWidth={weights[index]} strokeDasharray={index === 2 ? '7 5' : index === 3 ? '3 4' : undefined} />
          </svg>
          <span>{label}</span>
        </span>
      ))}
    </div>
  );
}
