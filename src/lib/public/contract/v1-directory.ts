/**
 * #138：GET /api/public/v1/tournaments 的列表契約。App 以 import type 引用。
 * 純型別、無匯入；既有 v1.ts 的快照契約保持不變。
 */
export type PublicDirectoryWhenV1 = 'ongoing' | 'upcoming' | 'recent';
export type PublicDirectoryStatusV1 = 'ongoing' | 'upcoming' | 'finished';

export interface PublicDirectoryTournamentV1 {
  /** 不可修改的 public_slug，亦為代碼／QR 入口。 */
  code: string;
  name: string;
  /** 比賽日的最早／最晚日期，YYYY-MM-DD（Asia/Taipei），兩端皆包含。 */
  startDate: string;
  endDate: string;
  venue: string | null;
  /** 依日期判斷，不代表場次是否全部打完。 */
  status: PublicDirectoryStatusV1;
  /** 實際比賽日，依日期排序。以下欄位由 includeRegistration=1 提供。 */
  dates?: string[];
  introPath?: string | null;
  registrationOpen?: boolean;
  schedulePublished?: boolean;
}

export interface PublicTournamentDirectoryV1 {
  contractVersion: 1;
  timeZone: 'Asia/Taipei';
  tournaments: PublicDirectoryTournamentV1[];
  /** 下一頁的 offset；沒有下一頁為 null。續頁須保留相同 q、when、limit、includeRegistration。 */
  nextOffset: number | null;
}

export interface PublicDirectoryErrorV1 {
  error: 'invalid_query' | 'unavailable';
}
