/** 網址 `?stage=` 的值：階段 id；沒有或空字串就是沒指定（用預設階段）。不認得的 id 由呼叫端當作沒指定。 */
export function parseStageParam(value: string | null | undefined): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

/** 把 href 的 `stage` 換成這個值；`null` 就拿掉。其餘參數與 hash 原樣保留。 */
export function withStageParam(href: string, stageId: string | null): string {
  const hashAt = href.indexOf('#');
  const hash = hashAt === -1 ? '' : href.slice(hashAt);
  const [path, search = ''] = (hashAt === -1 ? href : href.slice(0, hashAt)).split('?');
  const params = new URLSearchParams(search);

  if (stageId === null) params.delete('stage');
  else params.set('stage', stageId);

  const encoded = params.toString();

  return `${encoded.length === 0 ? path : `${path}?${encoded}`}${hash}`;
}

type RememberedStage = { tournament: string; division: string | null; stage: string };

// 同 App：換到別的分頁再回來停在剛才看的階段；換組別或重新載入頁面就回到預設。只記最後一個組別，不用 provider 或計時器。
let remembered: RememberedStage | null = null;

/** 這個賽事、這個組別上次看的階段；換過組別或沒看過就是 `null`。 */
export function rememberedStage(tournament: string, division: string | null): string | null {
  return remembered !== null && remembered.tournament === tournament && remembered.division === division ? remembered.stage : null;
}

export function rememberStage(tournament: string, division: string | null, stage: string): void {
  remembered = { tournament, division, stage };
}

/** 測試用：清掉記住的階段。 */
export function forgetStage(): void {
  remembered = null;
}
