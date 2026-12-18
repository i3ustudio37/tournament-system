/** 固定隊名框：四個全形字寬、兩行高；ASCII 英數與空白各占半格。 */
export const ROUND_ROBIN_NAME_BOX = { width: 56, height: 32, lineHeight: 16 };
const characterUnits = (char: string) => /^[\u0000-\u007f]$/.test(char) ? 0.5 : 1;
export const teamNameUnits = (name: string) => Array.from(name).reduce((sum, char) => sum + characterUnits(char), 0);

export function roundRobinTeamLines(name: string): string[] {
  const chars = Array.from(name.trim());
  const fit = (items: string[], limit: number) => {
    let units = 0, end = 0;
    while (end < items.length && units + characterUnits(items[end]) <= limit) units += characterUnits(items[end++]);
    return end;
  };
  const end = fit(chars, 4);
  if (end === chars.length) return [chars.join('')];
  const space = chars.slice(0, end + 1).findLastIndex((char) => /\s/.test(char));
  const split = space > 0 ? space : end;
  const first = chars.slice(0, split).join('').trimEnd();
  const rest = Array.from(chars.slice(split).join('').trim());
  const second = teamNameUnits(rest.join('')) > 4 ? `${rest.slice(0, fit(rest, 3)).join('').trimEnd()}…` : rest.join('');
  return [first, second];
}
export function groupCardLabel(group: number | null | undefined, title?: string | null) {
  if (group == null) return null;
  const label = title?.trim().replace(/\s*組$/, '');
  return `${label && !/^第\s*\d+$/.test(label) ? label : String.fromCharCode(64 + group)} 組`;
}

interface Point { x: number; y: number }

/** 幾何只取決於隊數，固定框先保留位置，長短隊名不會縮放圖形。 */
export function roundRobinDiagramLayout(count: number) {
  const square = count === 4;
  const radius = square ? 150 * Math.SQRT2 : count === 3 ? 342 / Math.sqrt(3) : 168;
  const centerY = square ? 205 : 58 + radius;
  const vertices = Array.from({ length: count }, (_, i) => {
    const angle = square ? -3 * Math.PI / 4 + i * Math.PI / 2 : -Math.PI / 2 + i * 2 * Math.PI / count;
    return { x: 180 + radius * Math.cos(angle), y: centerY + radius * Math.sin(angle) };
  });
  const labels = vertices.map((v, i) => {
    const position = square ? i < 2 ? 'above' : 'below'
      : i === 0 || count === 5 && (i === 1 || i === 4) ? 'above' : 'below';
    const { width, height } = ROUND_ROBIN_NAME_BOX;
    // 五邊形兩側鄰近上方斜邊比分，完整兩行框額外上移 32。
    const sideLift = count === 5 && (i === 1 || i === 4) ? 32 : 0;
    return { position, width, height, x: v.x - width / 2,
      y: position === 'above' ? v.y - 20 - height - sideLift : v.y + 20 };
  });
  // 沿用比分框由各端向內放置、避開其他比分框的規則。
  const occupied: Point[] = [];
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
  const edges: { a: number; b: number; scores: [Point, Point] }[] = [];
  for (let a = 0; a < count; a++) for (let b = a + 1; b < count; b++) {
    edges.push({ a, b, scores: [place(vertices[a], vertices[b]), place(vertices[b], vertices[a])] });
  }
  return { vertices, labels, edges, plotHeight: 420, legendGap: 12 };
}
