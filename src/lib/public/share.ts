import { CODE_PATTERN } from './follows';
import { clientOrigin } from './site';

/** 分享只接受完整的標準代碼，不能從本機儲存的任意網址擷取路徑。 */
export function tournamentShareUrl(code: string): string | null {
  return typeof code === 'string' && CODE_PATTERN.test(code) && code.trim() === code
    ? `${clientOrigin()}/p/${code}` : null;
}
