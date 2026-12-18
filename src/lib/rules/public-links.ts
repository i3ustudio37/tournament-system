/**
 * 規程裡唯二會變成連結的值（#14 計畫 §5.6）：報名連結與聯絡人 Email。
 *
 * 兩者在存檔時（TS＋SQL）與讀公開 JSON 時（`parsePublicRulesJson`）都已驗證過；
 * 這裡在變成 `href` 前再驗一次，任何一層漏掉都只會退回純文字，不會變成連結。
 */

import { isValidContactEmail, isValidRegistrationUrl } from './validate';

/** A normalised `https:` href for the registration link, or null (show it as text). */
export function safeRegistrationHref(url: string | null): string | null {
  if (url === null || !isValidRegistrationUrl(url)) return null;

  try {
    const parsed = new URL(url);

    return parsed.protocol === 'https:' && parsed.username === '' && parsed.password === '' ? parsed.href : null;
  } catch {
    return null;
  }
}

/** `mailto:` only for a strictly valid address (no `?`, `&`, `%`…), else null. */
export function safeMailtoHref(email: string | null): string | null {
  return email !== null && isValidContactEmail(email) ? `mailto:${email}` : null;
}
