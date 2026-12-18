import { effectiveInfoSection } from '@participant/model/filter';

export type InfoSection = 'format' | 'roster' | 'other';

export const INFO_SECTIONS: readonly { value: InfoSection; label: string }[] = [
  { value: 'format', label: '賽制' },
  { value: 'roster', label: '隊職員名單' },
  { value: 'other', label: '其他資訊' },
];

/** 網址 `?info=` 的值對到的子分頁；沒有或不認得就是賽制，舊名稱 `rules`、`event` 對到其他資訊（同 App）。 */
export function parseInfoParam(value: string | null | undefined): InfoSection {
  return effectiveInfoSection(value ?? undefined);
}

/** 把 href 的 `info` 換成這個值；賽制是預設，所以拿掉。其餘參數與 hash 原樣保留。 */
export function withInfoParam(href: string, section: InfoSection): string {
  const hashAt = href.indexOf('#');
  const hash = hashAt === -1 ? '' : href.slice(hashAt);
  const [path, search = ''] = (hashAt === -1 ? href : href.slice(0, hashAt)).split('?');
  const params = new URLSearchParams(search);

  if (section === 'format') params.delete('info');
  else params.set('info', section);

  const encoded = params.toString();

  return `${encoded.length === 0 ? path : `${path}?${encoded}`}${hash}`;
}
