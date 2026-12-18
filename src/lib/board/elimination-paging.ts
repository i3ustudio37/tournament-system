import { roundScrollOffset } from '@participant/ui/roundScrollOffset';

export function eliminationPaging(columns: number, stride: number, gap: number, inset: number, viewport: number) {
  const contentWidth = Math.max(viewport, columns * stride - gap + 2 * inset);
  const end = contentWidth - viewport;
  const stops = [{ column: 0, left: 0 }];
  if (viewport === 0 || end === 0) return { contentWidth, stops };

  for (let column = 1; column < columns; column++) {
    const left = roundScrollOffset(inset + column * stride, gap, end);
    // 合併距離右緣不到 44px 的停靠點，與公開賽程圖一致。
    if (left > end - 44) break;
    stops.push({ column, left });
  }
  stops.push({ column: columns - 1, left: end });
  return { contentWidth, stops };
}
