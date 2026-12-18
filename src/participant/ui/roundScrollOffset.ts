/** 目前輪前保留 28pt 的上一輪卡片；間距另計，第一輪不留。 */
export function roundScrollOffset(targetX: number, gap: number, maxOffset: number) {
  return Math.min(Math.max(0, maxOffset), Math.max(0, targetX - (targetX > 0 ? 28 + gap : 0)));
}

/** 螢幕邊緣為捲動邊界；首欄 16pt，後續停靠只露出前欄卡片 28pt。 */
export function roundPaging(count: number, stride: number, gap: number, viewport: number, visibleColumns = 1) {
  const naturalWidth = Math.max(0, count * stride - gap);
  if (naturalWidth + 32 <= viewport) return { offsets: [0], paddingRight: 16 };
  const last = Math.max(0, count - visibleColumns);
  // 最右停靠點：內容右緣貼齊螢幕右側 16pt，不在最後一欄右邊留白。
  const end = naturalWidth + 32 - viewport;
  const offsets = Array.from({ length: last + 1 }, (_, index) => index === 0 ? 0 : Math.max(0, 16 + index * stride - gap - 28))
    // 離最右停靠點不到 44pt 的停靠點併過去，避免只差幾點的兩段停靠。
    .map((offset, index) => index > 0 && offset > end - 44 ? end : offset);
  return { offsets, paddingRight: Math.max(16, (offsets.at(-1) ?? 0) + viewport - 16 - naturalWidth) };
}
