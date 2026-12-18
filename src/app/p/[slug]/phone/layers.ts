import { useSyncExternalStore } from 'react';

/**
 * 設定頁與「全部公告」是蓋在賽事頁上的兩層，各佔一個瀏覽器歷史紀錄，
 * 所以上一頁、返回鈕、左緣右滑都只收掉最上面那層。層數記在網址的 hash
 * （`#settings`、`#settings-announcements`）：Next 在重新整理資料時會改寫
 * `history.state`，hash 不會，重新整理頁面也還在原來那一層。
 */
export type LayerDepth = 0 | 1 | 2;

const HASH = ['', '#settings', '#settings-announcements'] as const;

export function layerFromHash(hash: string): LayerDepth {
  if (hash === HASH[2]) return 2;
  if (hash === HASH[1]) return 1;

  return 0;
}

const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

export function openLayer(depth: 1 | 2): void {
  const { pathname, search } = window.location;

  window.history.pushState(null, '', `${pathname}${search}${HASH[depth]}`);
  notify();
}

/** One step back in history; the popstate that follows closes the top layer. */
export function closeLayer(): void {
  window.history.back();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener('popstate', listener);
  window.addEventListener('hashchange', listener);

  return () => {
    listeners.delete(listener);
    window.removeEventListener('popstate', listener);
    window.removeEventListener('hashchange', listener);
  };
}

export function useLayerDepth(): LayerDepth {
  return useSyncExternalStore(subscribe, () => layerFromHash(window.location.hash), () => 0);
}

/** 左緣 24 點內才算右滑返回的起點。 */
export const EDGE_WIDTH = 24;

export function startsAtEdge(x0: number): boolean {
  return x0 <= EDGE_WIDTH;
}

/** 放開時：拖過 1/3 螢幕寬或甩得夠快（每毫秒 0.5 點）就返回。 */
export function shouldSwipeBack(dx: number, velocity: number, width: number): boolean {
  return dx > width / 3 || velocity > 0.5;
}
