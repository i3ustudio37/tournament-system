/**
 * `/p/[slug]` 與公開 API 的單一讀取點（#14 計畫 §7.1）：計分板＋公開規程。
 *
 * - board 由 `readPublicBoard` 讀（`is_public = true` 的唯一閘門，不改）。
 * - rules 和 board 並行讀取（可取消）；已發布時網頁串流規程，API 維持 3 秒等待上限。
 * - 規程逾時或失敗時，網頁可重試，API 回傳 `rules = null`。
 * - board 為 null 時，規程讀取失敗照樣 throw：這時頁面本身就是規程（規程模式），
 *   把錯誤吞成 404 會讓壞掉的授權看起來像「查無賽事」。
 */

import 'server-only';

import { readPublicBoard, type PublicBoard } from './read';
import { readPublicRules, readPublicRulesUncached, type PublicRules } from './rules';
import { PUBLIC_SECONDARY_READ_TIMEOUT_MS, withTimeout } from './timeout';

export interface PublicPage {
  board: PublicBoard | null;
  rules: PublicRules | null;
}

export interface ReadPublicPageOptions {
  /**
   * The public API never shows rules for an unpublished tournament (ADR 0006:
   * 404), so a rules failure there must not turn that 404 into a 503. The page
   * keeps the default: in 規程模式 the rules are the page.
   */
  rulesOnlyWhenPublished?: boolean;
}

type PublishedRulesRead =
  | { status: 'available'; rules: PublicRules }
  | { status: 'absent' }
  | { status: 'failed' };

type WebPublicPage =
  | { board: null; rules: PublicRules | null }
  | { board: PublicBoard; rules: null; streamedRules: Promise<PublishedRulesRead> };

async function startWebRulesRead(slug: string, controller: AbortController): Promise<PublishedRulesRead> {
  const { signal } = controller;
  const canceled = new Promise<null>((resolve) => {
    signal.addEventListener('abort', () => resolve(null), { once: true });
  });
  try {
    const rules = readPublicRulesUncached(slug, signal, { rejectUnreadablePayload: true });
    const result = await withTimeout(Promise.race([rules, canceled]), 15_000, 'rules', () => controller.abort());
    return result === null ? { status: 'absent' } : { status: 'available', rules: result };
  } catch (error) {
    console.error('[public] rules unavailable:', error instanceof Error ? error.message : 'unknown error');
    return { status: 'failed' };
  }
}

export function retryPublishedRules(slug: string): Promise<PublishedRulesRead> {
  return startWebRulesRead(slug, new AbortController());
}

export function readPublicPage(slug: string): Promise<WebPublicPage>;
export function readPublicPage(slug: string, options: { rulesOnlyWhenPublished: true }): Promise<PublicPage>;
export async function readPublicPage(
  slug: string,
  options: ReadPublicPageOptions = {},
): Promise<WebPublicPage | PublicPage> {
  // Start the abortable rules read alongside the board; it is used only once the board says published.
  const controller = new AbortController();
  const isApi = options.rulesOnlyWhenPublished === true;
  const pendingRules = isApi
    ? { mode: 'api' as const, read: readPublicRulesUncached(slug, controller.signal) }
    : { mode: 'web' as const, read: startWebRulesRead(slug, controller) };
  if (pendingRules.mode === 'api') pendingRules.read.catch(() => {});

  let board: PublicBoard | null;
  try {
    board = await readPublicBoard(slug);
  } catch (error) {
    controller.abort();
    throw error;
  }
  if (board === null) {
    // 規程模式 shares the per-request cached read with generateMetadata.
    controller.abort();
    if (isApi) return { board: null, rules: null };
    return { board, rules: await readPublicRules(slug) };
  }

  if (pendingRules.mode === 'web') return { board, rules: null, streamedRules: pendingRules.read };

  try {
    return { board, rules: await withTimeout(
      pendingRules.read, PUBLIC_SECONDARY_READ_TIMEOUT_MS, 'rules', () => controller.abort(),
    ) };
  } catch (error) {
    // No secrets here: the message is our own fixed text (see ./rules).
    console.error(
      '[public] rules unavailable, board served without them:',
      error instanceof Error ? error.message : 'unknown error',
    );
    return { board, rules: null };
  }
}
