import { redirect } from 'next/navigation';

/**
 * #54: 公開頁網址的大小寫一致。代碼只有小寫（`public_slug ~ '^[a-z0-9-]{6,64}$'`），
 * 使用者從別處抄來大寫時，**只依字串**導向小寫路徑——在任何資料庫讀取之前，
 * 所以存在與不存在的代碼得到相同的回應，不會洩漏賽事是否存在。
 * `generateMetadata` 與頁面本體各呼叫一次（兩者都會讀資料庫）。
 */
export function lowercasePublicPath(slug: string, suffix = ''): string | null {
  const lower = slug.toLowerCase();

  return lower === slug ? null : `/p/${lower}${suffix}`;
}

export function redirectToLowercaseSlug(slug: string, suffix = ''): void {
  const target = lowercasePublicPath(slug, suffix);

  if (target !== null) redirect(target);
}
