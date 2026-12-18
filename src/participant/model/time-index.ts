/** 共用的時間刻度分桶與拖曳對應，不依賴 UI 框架。 */
export const TIME_INDEX_SPACING = 16;

export interface TimeIndexBucket {
  entryIndices: number[];
}

/** null 級代表每個開賽時間各自一條；無時間的 entry 在所有級別都獨立保留。 */
export function buildTimeIndex(minutes: readonly (number | null)[], maxTicks: number) {
  const individual = minutes.map((_, index) => ({ entryIndices: [index] }));
  if (individual.length <= maxTicks) return { intervalMinutes: null, buckets: individual };
  let buckets = individual;
  for (const intervalMinutes of [15, 30, 60, 120]) {
    buckets = [];
    const byTime = new Map<number, TimeIndexBucket>();
    minutes.forEach((minute, index) => {
      if (minute === null) {
        buckets.push({ entryIndices: [index] });
        return;
      }
      const key = Math.floor(minute / intervalMinutes);
      let bucket = byTime.get(key);
      if (!bucket) {
        bucket = { entryIndices: [] };
        byTime.set(key, bucket);
        buckets.push(bucket);
      }
      bucket.entryIndices.push(index);
    });
    if (buckets.length <= maxTicks || intervalMinutes === 120) return { intervalMinutes, buckets };
  }
  return { intervalMinutes: 120, buckets };
}

/** y 以第一條刻度為原點；兩條刻度間均分給前一桶的各個開賽時間。 */
export function timeIndexEntryAt(y: number, buckets: readonly TimeIndexBucket[]): number {
  if (buckets.length === 0) return -1;
  if (y <= 0) return buckets[0].entryIndices[0];
  if (y >= (buckets.length - 1) * TIME_INDEX_SPACING) {
    const last = buckets[buckets.length - 1].entryIndices;
    return last[last.length - 1];
  }
  const position = y / TIME_INDEX_SPACING;
  const bucketIndex = Math.floor(position);
  const members = buckets[bucketIndex].entryIndices;
  return members[Math.floor((position - bucketIndex) * members.length)];
}

export function timeIndexBucketForEntry(entryIndex: number, buckets: readonly TimeIndexBucket[]): number {
  return buckets.findIndex(bucket => bucket.entryIndices.includes(entryIndex));
}
