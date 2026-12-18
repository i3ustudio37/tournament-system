interface Point { x: number; y: number }

export interface RoundRobinMatchSegment {
  matchId: string;
  from: Point;
  to: Point;
}

export const ROUND_ROBIN_HIT_WIDTH = 20;

/** 輸入需依圖面繪製順序排列。等距時保留先畫的場次。 */
export function nearestRoundRobinMatch(point: Point, segments: readonly RoundRobinMatchSegment[]): string | undefined {
  const radiusSquared = (ROUND_ROBIN_HIT_WIDTH / 2) ** 2;
  let nearest: string | undefined;
  let best = Infinity;
  for (const { matchId, from, to } of segments) {
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const lengthSquared = dx * dx + dy * dy;
    const ratio = lengthSquared === 0 ? 0 : Math.min(1, Math.max(0,
      ((point.x - from.x) * dx + (point.y - from.y) * dy) / lengthSquared));
    const distanceSquared = (point.x - (from.x + dx * ratio)) ** 2 + (point.y - (from.y + dy * ratio)) ** 2;
    // 三角函式產生的頂點帶有浮點誤差，讓幾何上等距的觸點同樣保留繪製順序。
    if (distanceSquared <= radiusSquared && distanceSquared < best - 1e-9) {
      nearest = matchId;
      best = distanceSquared;
    }
  }
  return nearest;
}

export interface RoundRobinLabelBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const ROUND_ROBIN_SCORE_RADIUS = 10;
export const ROUND_ROBIN_PLAYING_LABEL = { width: 52, height: 20 };

function centeredBounds({ x, y }: Point, width: number, height: number): RoundRobinLabelBounds {
  return { x: x - width / 2, y: y - height / 2, width, height };
}

export function roundRobinLabelBounds(
  midpoint: Point,
  scoreCenters: readonly Point[],
  playing: boolean,
  draw: boolean,
): RoundRobinLabelBounds[] {
  const diameter = ROUND_ROBIN_SCORE_RADIUS * 2;
  const bounds = scoreCenters.map(point => centeredBounds(point, diameter, diameter));
  if (playing) {
    bounds.push(centeredBounds(midpoint, ROUND_ROBIN_PLAYING_LABEL.width, ROUND_ROBIN_PLAYING_LABEL.height));
  }
  if (draw) bounds.push(centeredBounds(midpoint, diameter, diameter));
  return bounds;
}

interface RoundRobinMatchTarget extends RoundRobinMatchSegment {
  labels: readonly RoundRobinLabelBounds[];
}

/** 標籤依反向繪製順序命中。標籤外沿用線段距離與等距規則。 */
export function roundRobinMatchAtPoint(point: Point, targets: readonly RoundRobinMatchTarget[]): string | undefined {
  const topLabel = targets.findLast(({ labels }) => labels.some(({ x, y, width, height }) =>
    point.x >= x && point.x <= x + width && point.y >= y && point.y <= y + height));
  return topLabel?.matchId ?? nearestRoundRobinMatch(point, targets);
}
