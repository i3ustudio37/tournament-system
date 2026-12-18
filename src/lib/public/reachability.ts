/** Avoid Next's full-document fallback when a public-board refresh is offline. */
export async function canRefreshPublicBoard(
  url: string,
  signal: AbortSignal,
  onNotFound?: () => Promise<void>,
): Promise<boolean> {
  try {
    const response = await fetch(url, { method: 'HEAD', cache: 'no-store', signal });
    if (response.status === 404) await onNotFound?.();
    // A withdrawn/private link must still refresh so its old contents disappear.
    return !signal.aborted && (response.ok || [401, 403, 404].includes(response.status));
  } catch {
    return false;
  }
}
