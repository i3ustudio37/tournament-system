export function rankCarouselFrame(index: number, position: number, width: number) {
  const distance = Math.min(1, Math.abs(index - position));
  return { scale: 1 - distance * .05, x: Math.max(-1, Math.min(1, position - index)) * width * .025, y: distance * 8, shadow: 1 - distance * .5 };
}
