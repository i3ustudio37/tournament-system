export function minimapSize(width: number, height: number, viewportWidth: number, viewportHeight: number, wide: boolean) {
  if (!width || !height || !viewportWidth || !viewportHeight || width < viewportWidth * 1.5 && height < viewportHeight * 1.5) return null;
  const scale = (wide ? 144 : 120) / Math.max(width, height);
  return { width: width * scale, height: height * scale };
}
export function minimapTarget(x: number, y: number, width: number, height: number, viewportWidth: number, viewportHeight: number) {
  return { left: Math.max(0, Math.min(width - viewportWidth, x * width - viewportWidth / 2)), top: Math.max(0, Math.min(height - viewportHeight, y * height - viewportHeight / 2)) };
}
