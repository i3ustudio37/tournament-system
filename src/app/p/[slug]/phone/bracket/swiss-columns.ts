/** 同 App 最終版：實際內容寬決定欄數，側邊延伸由scrollport處理。 */
export function swissColumns(width: number, wide: boolean) {
  if (!wide) return { count: 1, width: Math.max(0, width - 36), gap: 12 };
  const gap = 16, count = Math.max(1, Math.floor((width + gap) / (360 + gap)));
  return { count, width: Math.min(count >= 3 ? 360 : 385, Math.max(0, (width - (count - 1) * gap) / count)), gap };
}
export const swissStartColumn = (round: number, count: number, rounds: number) => Math.max(0, Math.min(round - count + 1, rounds - count));

/** 滑鼠左右各保留44按鈕＋12間距；欄數使用扣掉gutter的實際scrollport寬。 */
export function swissViewportWidth(width: number, mouse: boolean) {
  return Math.max(0, width - (mouse ? 2 * (44 + 12) : 0));
}
