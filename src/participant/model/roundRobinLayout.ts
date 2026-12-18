import type { StageChart } from './bracket';

export function defaultStage(charts: StageChart[]): string | undefined {
  const unfinished = (c: StageChart) => {
    const rows = c.kind === 'round_robin' ? c.groups.flatMap((g) => g.cells.flat().flatMap((cell) => cell ? [cell.row] : []))
      : (c.kind === 'swiss' ? c.rounds : c.sections.flatMap((s) => s.rounds)).flatMap((r) => r.matches.map((m) => m.row));
    return rows.length === 0 || rows.some((row) => !['done', 'bye', 'voided'].includes(row.badge));
  };
  return (charts.find(unfinished) ?? charts[charts.length - 1])?.key;
}

export function shortTeamName(name: string): string {
  const chars = Array.from(name);
  return chars.length > 5 ? `${chars.slice(0, 4).join('')}…` : name;
}

export interface Point { x: number; y: number }
/** 固定座標系，顯示時等比例縮放；分數框依各端向內排列並避開其他框。 */
export function roundRobinLayout(count: number) {
  const vertices = Array.from({ length: count }, (_, i) => {
    const angle = -Math.PI / 2 + i * 2 * Math.PI / count;
    return { x: 180 + 120 * Math.cos(angle), y: 174 + 120 * Math.sin(angle) };
  });
  const occupied: Point[] = [];
  const edges: { a: number; b: number; scores: [Point, Point] }[] = [];
  const place = (from: Point, to: Point) => {
    let point = from;
    for (let step = 0; step < 15; step++) {
      const ratio = 0.18 + step * 0.025;
      point = { x: from.x + (to.x - from.x) * ratio, y: from.y + (to.y - from.y) * ratio };
      if (!occupied.some((p) => Math.abs(p.x - point.x) < 26 && Math.abs(p.y - point.y) < 20)) break;
    }
    occupied.push(point);
    return point;
  };
  for (let a = 0; a < count; a++) for (let b = a + 1; b < count; b++) {
    edges.push({ a, b, scores: [place(vertices[a], vertices[b]), place(vertices[b], vertices[a])] });
  }
  // 左右兩側的隊名放在圓點旁，上下端放在圓點上方或下方（畫布 61）。
  const labels = vertices.map((v) => Math.abs(v.x - 180) > 90
    ? { x: v.x + (v.x < 180 ? -18 : 18), y: v.y + 4, anchor: v.x < 180 ? 'end' as const : 'start' as const }
    : { x: v.x, y: v.y + (v.y > 174 ? 32 : -24), anchor: 'middle' as const });
  return { width: 360, height: 340, vertices, labels, edges };
}
