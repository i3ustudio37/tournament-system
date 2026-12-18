/**
 * Team roster import — the upload gate.
 *
 * The browser checks the same two things before it sends anything, because
 * telling a director that their 40 MB file is too large after they waited for
 * it to upload is a bad way to say it. That check is a convenience and nothing
 * more: a Server Action is a public HTTP endpoint, reachable with any payload,
 * so this is the boundary and it runs on every upload regardless of what the
 * page did.
 *
 * Pure, so `./upload.test.ts` can exercise it with a `File` and no request.
 */

import { MAX_UPLOAD_BYTES } from './types';

const MEGABYTE = 1024 * 1024;

export const UPLOAD_MESSAGES = {
  missing: '請先選擇要匯入的 .xlsx 檔案。',
  extension:
    '只接受 .xlsx 檔案。若手上是 .xls 或 .csv，請用 Excel 另存為 .xlsx 後再上傳。',
  empty: '這個檔案是空的，請確認內容後再上傳。',
  tooLarge: `檔案不可超過 ${MAX_UPLOAD_BYTES / MEGABYTE} MB。`,
} as const;

export type UploadCheck = { ok: true; file: File } | { ok: false; error: string };

/**
 * Accept an uploaded file, or say why not.
 *
 * The extension is checked rather than the MIME type. The browser derives the
 * type from the same extension anyway, and a file arriving from a corporate
 * machine with `application/octet-stream` is routine — rejecting on that would
 * refuse valid rosters. What actually proves the file is a workbook is
 * `parseTeamWorkbook` failing to open it, which produces its own message.
 */
export function checkUploadFile(candidate: unknown): UploadCheck {
  if (!(candidate instanceof File)) {
    return { ok: false, error: UPLOAD_MESSAGES.missing };
  }

  if (!/\.xlsx$/i.test(candidate.name)) {
    return { ok: false, error: UPLOAD_MESSAGES.extension };
  }

  if (candidate.size === 0) {
    return { ok: false, error: UPLOAD_MESSAGES.empty };
  }

  if (candidate.size > MAX_UPLOAD_BYTES) {
    return { ok: false, error: UPLOAD_MESSAGES.tooLarge };
  }

  return { ok: true, file: candidate };
}
