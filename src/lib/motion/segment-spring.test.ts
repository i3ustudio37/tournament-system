import { expect, it } from 'vitest';
import { halfTime, segmentClipKeyframes, segmentKeyframes, spring } from './segment-spring';
it('samples a resting start, exact settled end and 12–13% overshoot every 16ms', () => {
  const samples = spring();
  expect(samples[0]).toEqual({ offset: 0, p: 0, v: 0 });
  expect(samples.at(-1)).toEqual({ offset: 1, p: 1, v: 0 });
  expect(samples).toHaveLength(31);
  expect(Math.max(...samples.map(s => s.p))).toBeGreaterThan(1.12);
  expect(Math.max(...samples.map(s => s.p))).toBeLessThan(1.13);
  expect(samples.find(s => s.p >= 0.5)!.offset * 480).toBe(halfTime());
});
it('normalizes peak velocity, stretches forward and compresses on rebound', () => {
  const geometry = { left: 0, width: 80, top: 4, height: 32 };
  const frames = segmentKeyframes(geometry, { ...geometry, left: 100, width: 120 });
  const scales = frames.map(f => Number(String(f.transform).match(/scale\(([^,]+)/)![1]));
  expect(Math.max(...scales)).toBeCloseTo(1.12);
  expect(Math.min(...scales)).toBeLessThan(1);
  expect(parseFloat(String(frames.at(-1)!.left))).toBe(100);
  expect(parseFloat(String(frames.at(-1)!.width))).toBe(120);
  expect(frames.at(-1)!.transform).toBe('scale(1, 1)');
  expect(frames.some(f => parseFloat(String(f.left)) > 112)).toBe(true);
});
it('honors duration, damping and stretch parameters and interruption scale', () => {
  expect(halfTime(960)).toBe(halfTime() * 2);
  expect(Math.max(...spring(480, 0.8).map(s => s.p))).toBeLessThan(Math.max(...spring().map(s => s.p)));
  const g = { left: 0, width: 80, top: 4, height: 32 };
  expect(segmentKeyframes(g, g, 480, 0.55, 0, { x: 1.08, y: 0.96 })[0].transform).toBe('scale(1.08, 0.96)');
});
/* eslint-disable no-restricted-syntax -- expected CSS inset() strings are literal geometry */
it('clips the label layer to the pill, stretch included, ending exactly on the target', () => {
  const size = { width: 300, height: 40 }, from = { left: 0, width: 80, top: 4, height: 32 }, to = { left: 100, width: 120, top: 4, height: 32 };
  const frames = segmentClipKeyframes(from, to, size, '8px');
  expect(frames.at(-1)!.clipPath).toBe('inset(4px 80px 4px 100px round 8px)');
  expect(frames[0].clipPath).toBe('inset(4px 220px 4px 0px round 8px)');
  expect(frames.every(frame => !('transform' in frame))).toBe(true);
  // At peak stretch the clip is wider than the settled pill, like the pill itself.
  const widest = Math.max(...frames.map(frame => { const [, , right, , left] = String(frame.clipPath).match(/inset\(([-\d.]+)px ([-\d.]+)px ([-\d.]+)px ([-\d.]+)px/)!.slice(0, 5).map(Number); return size.width - right - left; }));
  expect(widest).toBeGreaterThan(120);
});
/* eslint-enable no-restricted-syntax */
