function rgb(hex: string) {
  return [1, 3, 5].map(offset => Number.parseInt(hex.slice(offset, offset + 2), 16));
}

function luminance([r, g, b]: readonly number[]) {
  const linear = (channel: number) => {
    const srgb = channel / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

function contrast(a: number, b: number) {
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** 組別列展開時疊在頁首的 bg。固定填色 RGB，只以 progress 改變覆蓋率。 */
export function divisionChipColors({ bg, text, surface }: { bg: string; text: string; surface: string }) {
  const page = rgb(bg);
  const fill = rgb(text);
  const textLuminance = luminance(fill);
  const surfaceLuminance = luminance(rgb(surface));
  const backgroundLuminance = (progress: number) =>
    luminance(page.map((channel, index) => channel + (fill[index] - channel) * progress));

  // 兩種字色的對比相等時，合成底的亮度加 0.05 是兩種字色亮度加 0.05 的幾何平均。
  const balance = Math.sqrt((textLuminance + 0.05) * (surfaceLuminance + 0.05)) - 0.05;
  const rising = textLuminance > luminance(page);
  let lower = 0;
  let upper = 1;
  for (let step = 0; step < 24; step += 1) {
    const middle = (lower + upper) / 2;
    if ((backgroundLuminance(middle) < balance) === rising) lower = middle;
    else upper = middle;
  }
  const threshold = (lower + upper) / 2;

  return {
    transparentFill: `rgba(${fill.join(', ')}, 0)`,
    threshold,
    contrastAt: (progress: number) => contrast(
      progress <= threshold ? textLuminance : surfaceLuminance,
      backgroundLuminance(progress),
    ),
    ceiling: Math.sqrt(contrast(textLuminance, surfaceLuminance)),
  };
}

/** 公開頁的 --bg、--text、--surface 與 App 淺色組別列使用同一色票。 */
export const lightDivisionChipColors = divisionChipColors({ bg: '#F6F6F5', text: '#1A1A19', surface: '#FFFFFF' });
