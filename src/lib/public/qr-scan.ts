/**
 * 首頁「掃描 QR Code」掃到的文字 → 賽事代碼（#326 S3a，§12.7 S-1）。
 *
 * 掃到的內容完全不可信：只接受本站（或正式站海報）`/p/<code>` 網址與純代碼，其他一律 `null`。
 * 分法照 App `codeFromScan`（`apps/participant/src/api/links.ts`），但網址改用 WHATWG `URL`
 * 檢查 protocol／host／userinfo，路徑用原始字串比對（不 `decodeURIComponent`）。
 * 掃描內容一律不經過 `parseTournamentCodeInput`（那支會從任意位置撿 `/p/…`）。
 */
import { CODE_PATTERN } from './follows';
import { SITE_HOSTS } from './site';

/** 保留既有匯出名稱；預覽站也能掃新舊正式海報。 */
export { SITE_HOST as PRODUCTION_HOST } from './site';

export const MAX_SCANNED_TEXT_LENGTH = 2048;

export interface ScanLocation {
  protocol: string;
  host: string;
  hostname: string;
}

const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;
/** 沒有 scheme、但像 `host.tld/…` 的內容也當網址（同 App）。 */
const BARE_HOST_PATH = /^[^\s/]+\.[^\s/]+\//;
/** 原始 `scheme://authority` 之後、`?`／`#` 之前的路徑。 */
const RAW_PARTS = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)([^?#]*)/i;
const PUBLIC_PATH = /^\/p\/([a-z0-9-]{6,64})(?:\/|$)/;
/**
 * 網址內出現就拒絕：空白與控制字元（WHATWG 會默默刪掉 tab／換行）、反斜線（WHATWG 當 `/`）。
 * 兩者都會讓原始字串與解析結果不一致。
 */
const URL_UNSAFE = /[\s\\\p{Cc}]/u;
const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1']);

function codeFromUrl(text: string, location: ScanLocation): string | null {
  if (URL_UNSAFE.test(text)) return null;
  const withScheme = SCHEME.test(text) ? text : `https://${text}`;
  const raw = RAW_PARTS.exec(withScheme);
  if (!raw || raw[1].includes('@')) return null;

  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return null;
  }
  if (url.username !== '' || url.password !== '') return null;

  const ownHost = location.host.toLowerCase();
  if (url.protocol !== location.protocol.toLowerCase()) return null;
  if (url.protocol === 'http:') {
    // 只給本機開發；http 時連正式站 host 也不收，只收本機自己。
    if (!LOCAL_HOSTNAMES.has(location.hostname.toLowerCase()) || url.host !== ownHost) return null;
  } else if (url.protocol !== 'https:') {
    return null;
  }
  if (url.host !== ownHost && !SITE_HOSTS.includes(url.host)) return null;

  const fromRaw = PUBLIC_PATH.exec(raw[2].toLowerCase());
  const fromParsed = PUBLIC_PATH.exec(url.pathname.toLowerCase());
  if (!fromRaw || !fromParsed || fromRaw[1] !== fromParsed[1]) return null;
  return CODE_PATTERN.test(fromRaw[1]) ? fromRaw[1] : null;
}

/** 掃到的 QR 文字 → 代碼；不是本站賽事 QR 一律 `null`。 */
export function codeFromScannedText(text: string, location: ScanLocation): string | null {
  if (typeof text !== 'string' || text.length > MAX_SCANNED_TEXT_LENGTH) return null;
  const trimmed = text.trim();
  if (trimmed === '') return null;
  if (SCHEME.test(trimmed) || BARE_HOST_PATH.test(trimmed)) return codeFromUrl(trimmed, location);
  if (/[/:]/.test(trimmed)) return null;
  const code = trimmed.toLowerCase();
  return CODE_PATTERN.test(code) ? code : null;
}
