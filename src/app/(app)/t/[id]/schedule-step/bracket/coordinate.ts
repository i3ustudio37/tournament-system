/* Source: src/app/(board)/board/[id]/charts/coordinate.ts @ d96ea36a */
/** Serialize the SVG/CSS grid to tenths, preserving even rounding for exact binary ties. */
export function coordinate(value: number) {
  const scaled = value * 10;
  const lower = Math.floor(scaled);
  if (Number.isInteger(value * 4) && scaled - lower === .5) return (lower + (lower % 2 === 0 ? 0 : 1)) / 10;
  return Number(value.toFixed(1));
}
