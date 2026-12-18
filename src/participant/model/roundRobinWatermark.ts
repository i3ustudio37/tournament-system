import type { RoundRobinGroup } from './bracket';

export const ROUND_ROBIN_WATERMARK_WEIGHT = 800;
export const ROUND_ROBIN_WATERMARK_LINE_HEIGHT = 1;
// Cap height fits the 56% region even at the maximum 70% font size.
export const ROUND_ROBIN_WATERMARK_GLYPH_HEIGHT = 0.8;

/** Keep fallback headings and card accessibility labels consistent across clients. */
export function roundRobinGroupTitle(group: Pick<RoundRobinGroup, 'title' | 'watermarkTitle'> & { chip?: string | null }): string {
  return group.watermarkTitle ?? (group.chip ? `${group.chip} 組` : group.title);
}

/** Read original group data, independently of the filter chips' display order. */
export function roundRobinWatermarkText(group: Pick<RoundRobinGroup, 'title' | 'watermarkTitle'>): string {
  if (group.watermarkTitle !== undefined) return group.watermarkTitle.trim();
  const title = group.title.trim();
  const numbered = /^第\s*(\d+)\s*組$/.exec(title);
  if (numbered) return numbered[1];
  return title.replace(/\s+組$/, '');
}

/** Fixed SVG coordinates, excluding the legend; null keeps the small heading. */
export function roundRobinWatermark(text: string, width: number, height: number): { lines: string[]; fontSize: number } | null {
  const chars = Array.from(text.trim());
  if (!chars.length || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  const units = (line: string) => Array.from(line).reduce((sum, char) => sum + (/^[\x00-\x7f]$/.test(char) ? 0.7 : 1), 0);
  const fit = (lines: string[]) => Math.min(height * 0.7, width * 0.72 / Math.max(...lines.map(units)), height * 0.56 / (ROUND_ROBIN_WATERMARK_GLYPH_HEIGHT + (lines.length - 1) * ROUND_ROBIN_WATERMARK_LINE_HEIGHT));
  const single = fit([chars.join('')]);
  if (single >= height * 0.16) return { lines: [chars.join('')], fontSize: single };
  let best: { lines: string[]; fontSize: number } | null = null;
  for (let split = 1; split < chars.length; split++) {
    const lines = [chars.slice(0, split).join('').trim(), chars.slice(split).join('').trim()];
    if (lines.some((line) => !line)) continue;
    const fontSize = fit(lines);
    if (fontSize + 1e-9 >= height * 0.16 && (!best || fontSize >= best.fontSize)) best = { lines, fontSize };
  }
  return best;
}

export const roundRobinGroupWatermark = (group: Pick<RoundRobinGroup, 'title' | 'watermarkTitle'>) => roundRobinWatermark(roundRobinWatermarkText(group), 420, 420);
