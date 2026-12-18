export const TOURNAMENT_PUBLISHED_ERROR =
  '賽事已發布，設定已鎖定。要修改請先到『發布』取消比賽。';
export const NOT_PUBLISHED_ERROR = '賽事尚未發布，發布後才能記錄比分。';

/** Only trusted database codes are mapped to publication guidance. */
export function publicationErrorForCode(code: string): string | null {
  if (code === 'tournament_published') return TOURNAMENT_PUBLISHED_ERROR;
  if (code === 'not_published') return NOT_PUBLISHED_ERROR;
  return null;
}

export function publicationErrorFromDatabase(
  error: { code?: string; message?: string } | null | undefined,
): string | null {
  return error?.code === '55000' && error.message === 'tournament_published'
    ? TOURNAMENT_PUBLISHED_ERROR
    : null;
}
