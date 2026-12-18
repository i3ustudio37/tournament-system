export function rangeText(first: number | string, last: number | string) {
  return first === last ? String(first) : `${first}–${last}`;
}
