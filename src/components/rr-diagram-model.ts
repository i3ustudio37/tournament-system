/**
 * Pure geometry and status for the round-robin diagram — no React, so server
 * components (print sheets) can share it with the interactive client diagram.
 */
import type { CrossCell } from '@/app/(app)/t/[id]/bracket/model';

export type RRLineStatus = 'done' | 'live' | 'sched' | 'nop';

export function rrLineStyle(status: RRLineStatus) {
  return {
    done: { stroke: 'var(--text)', strokeWidth: 2, strokeDasharray: 'none' },
    live: { stroke: 'var(--accent)', strokeWidth: 4, strokeDasharray: '10 3' },
    sched: { stroke: 'var(--text-muted)', strokeWidth: 1.5, strokeDasharray: '5 4' },
    nop: { stroke: 'var(--text-muted)', strokeWidth: 1, strokeDasharray: '2 4' },
  }[status];
}

export function rrCellStatus(cell: CrossCell): RRLineStatus {
  if (cell.status === 'nop' || cell.outcome === 'walkover') return 'nop';
  if (cell.status === 'live') return 'live';
  if (cell.status === 'done' || (cell.status === undefined && cell.outcome !== 'pending')) return 'done';
  return 'sched';
}

const SQUARE = [[40, 40], [260, 40], [40, 260], [260, 260]] as const;

type Point = readonly [number, number];

/** A match label box (場次 N) plus a little air, in drawing units. */
const LABEL_CLEARANCE = { x: 48, y: 32 } as const;
const BASE_RADIUS = 115;
const MARGIN = 35;

export interface RRLayout {
  /** Width and height of the drawing (viewBox units; 300 for the four-team square). */
  size: number;
  vertices: Point[];
  /** Label centre for the line between teams `a` and `b` (a < b). */
  labels: Map<string, Point>;
}

function overlaps(p: Point, q: Point): boolean {
  return Math.abs(p[0] - q[0]) < LABEL_CLEARANCE.x && Math.abs(p[1] - q[1]) < LABEL_CLEARANCE.y;
}

/**
 * Where the teams and match labels go.
 *
 * Four teams keep the approved square (1 2 over 3 4, diagonal labels at 40%
 * so the two crossing ones separate). For 3, 5 and 6 teams the teams sit on a
 * regular polygon, first team at the top, and every label sits at the exact
 * middle of its line. When labels would cover each other the polygon grows —
 * the drawing gets bigger, never overlapping. Only lines whose middles fall on
 * the same point (a hexagon's three long diagonals) move apart along their
 * own line, by just enough to clear the label already there.
 */
export function rrLayout(count: number): RRLayout {
  if (count === 4) {
    const vertices = SQUARE.map((corner) => corner as Point);
    const labels = new Map<string, Point>();
    for (let a = 0; a < 4; a += 1) for (let b = a + 1; b < 4; b += 1) {
      const [x1, y1] = vertices[a];
      const [x2, y2] = vertices[b];
      const t = x1 !== x2 && y1 !== y2 ? 0.4 : 0.5;
      labels.set(`${a}:${b}`, [x1 + (x2 - x1) * t, y1 + (y2 - y1) * t]);
    }
    return { size: 300, vertices, labels };
  }

  for (let radius = BASE_RADIUS; ; radius += 5) {
    const centre = radius + MARGIN;
    const vertices = Array.from({ length: count }, (_, index): Point => {
      const angle = -Math.PI / 2 + (index * 2 * Math.PI) / count;
      return [centre + radius * Math.cos(angle), centre + radius * Math.sin(angle)];
    });
    const labels = new Map<string, Point>();
    const placed: Point[] = [];
    const sameMiddle = new Map<string, number>();
    for (let a = 0; a < count; a += 1) for (let b = a + 1; b < count; b += 1) {
      const [x1, y1] = vertices[a];
      const [x2, y2] = vertices[b];
      const middle: Point = [(x1 + x2) / 2, (y1 + y2) / 2];
      const key = `${Math.round(middle[0])}:${Math.round(middle[1])}`;
      const shared = sameMiddle.get(key) ?? 0;
      sameMiddle.set(key, shared + 1);
      let spot = middle;
      if (shared > 0) {
        const length = Math.hypot(x2 - x1, y2 - y1);
        const ux = (x2 - x1) / length;
        const uy = (y2 - y1) / length;
        const step = Math.min(
          Math.abs(ux) > 1e-6 ? LABEL_CLEARANCE.x / Math.abs(ux) : Infinity,
          Math.abs(uy) > 1e-6 ? LABEL_CLEARANCE.y / Math.abs(uy) : Infinity,
        ) + 1;
        const distance = Math.ceil(shared / 2) * step * (shared % 2 === 1 ? 1 : -1);
        spot = [middle[0] + ux * distance, middle[1] + uy * distance];
      }
      labels.set(`${a}:${b}`, spot);
      placed.push(spot);
    }
    const clear = placed.every((p, i) => placed.every((q, j) => j <= i || !overlaps(p, q)));
    if (clear || radius > 600) return { size: 2 * centre, vertices, labels };
  }
}

/** Groups of 3–6 have a readable complete graph. */
export const RR_DIAGRAM_SIZES = { min: 3, max: 6 } as const;

