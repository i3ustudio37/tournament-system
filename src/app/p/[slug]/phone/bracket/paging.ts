import { roundPaging as appPaging } from '@participant/ui/roundScrollOffset';
export function roundPaging(count: number, stride: number, gap: number, viewport: number, visibleColumns = 1) {
  if (viewport <= 0) return { offsets: Array.from({ length: Math.max(1, count - visibleColumns + 1) }, (_, index) => index * stride), paddingRight: 16 };
  const paging = appPaging(count, stride, gap, viewport, visibleColumns);
  return paging;
}
export function nearestPage(left: number, offsets: readonly number[]) {
  return offsets.reduce((best, offset, index) => Math.abs(offset - left) <= Math.abs(offsets[best] - left) ? index : best, 0);
}
