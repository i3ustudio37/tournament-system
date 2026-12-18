export interface SegmentGeometry { left: number; width: number; top: number; height: number }
export const SEGMENT_DURATION = 480;
export function spring(duration = SEGMENT_DURATION, zeta = 0.55) {
  const count = Math.max(12, Math.ceil(duration / 16));
  const omega = 4.6 / (zeta * duration / 1000);
  const damped = omega * Math.sqrt(1 - zeta * zeta);
  return Array.from({ length: count + 1 }, (_, index) => {
    const t = index / count * duration / 1000;
    const decay = Math.exp(-zeta * omega * t);
    return { offset: index / count,
      p: index === count ? 1 : 1 - decay * (Math.cos(damped * t) + zeta * omega / damped * Math.sin(damped * t)),
      v: index === count ? 0 : decay * omega * omega / damped * Math.sin(damped * t) };
  });
}
export function halfTime(duration = SEGMENT_DURATION, zeta = 0.55) {
  return spring(duration, zeta).find(sample => sample.p >= 0.5)!.offset * duration;
}
export function segmentKeyframes(from: SegmentGeometry, to: SegmentGeometry, duration = SEGMENT_DURATION, zeta = 0.55, stretch = 0.12, initialScale = { x: 1, y: 1 }): Keyframe[] {
  const samples = spring(duration, zeta);
  const vmax = Math.max(...samples.map(sample => Math.abs(sample.v))) || 1;
  return samples.map(({ p, v, offset }) => {
    const sx = 1 + stretch * v / vmax + (initialScale.x - 1) * (1 - p);
    const sy = 1 - stretch * v / vmax * 0.5 + (initialScale.y - 1) * (1 - p);
    return { offset, left: `${from.left + (to.left - from.left) * p}px`, width: `${from.width + (to.width - from.width) * p}px`,
      top: `${from.top + (to.top - from.top) * p}px`, height: `${from.height + (to.height - from.height) * p}px`, transform: `scale(${sx}, ${sy})` };
  });
}
/** Clip-path frames for the selected-colour label layer: the pill's spring and stretch, so text colour covers exactly what the pill covers. */
export function segmentClipKeyframes(from: SegmentGeometry, to: SegmentGeometry, size: { width: number; height: number }, radius: string, duration = SEGMENT_DURATION, zeta = 0.55, stretch = 0.12, initialScale = { x: 1, y: 1 }): Keyframe[] {
  const samples = spring(duration, zeta);
  const vmax = Math.max(...samples.map(sample => Math.abs(sample.v))) || 1;
  return samples.map(({ p, v, offset }) => {
    const sx = 1 + stretch * v / vmax + (initialScale.x - 1) * (1 - p);
    const sy = 1 - stretch * v / vmax * 0.5 + (initialScale.y - 1) * (1 - p);
    const width = (from.width + (to.width - from.width) * p) * sx, height = (from.height + (to.height - from.height) * p) * sy;
    const left = from.left + (to.left - from.left) * p + (from.width + (to.width - from.width) * p - width) / 2;
    const top = from.top + (to.top - from.top) * p + (from.height + (to.height - from.height) * p - height) / 2;
    return { offset, clipPath: `inset(${top}px ${size.width - left - width}px ${size.height - top - height}px ${left}px round ${radius})` };
  });
}
