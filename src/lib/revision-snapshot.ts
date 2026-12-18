export async function readRevisionConsistentSnapshot<T>(
  readRevision: () => Promise<number>,
  readSnapshot: () => Promise<T>,
  attempts = 2,
): Promise<{ revision: number; data: T }> {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const revisionBefore = await readRevision();
    const data = await readSnapshot();
    const revisionAfter = await readRevision();

    if (revisionBefore === revisionAfter) {
      return { revision: revisionAfter, data };
    }
  }

  throw new Error('無法載入一致的賽事資料，請稍後再試一次。');
}
