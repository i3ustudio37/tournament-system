export type HomeTab = 'watch' | 'mine';

/**
 * 首頁分頁（#122）。網址 `?tab=` 只能選這個身分看得到的分頁，其他值一律回預設：
 * 未登入預設【觀看賽事】，已登入預設【我的賽事】。
 */
export function homeTabFor(raw: string | string[] | undefined, signedIn: boolean): HomeTab {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === 'watch') return 'watch';
  if (signedIn) return 'mine';
  return 'watch';
}
