import { describe, expect, it } from 'vitest';

import { MAX_UPLOAD_BYTES } from './types';
import { checkUploadFile, UPLOAD_MESSAGES } from './upload';

function file(name: string, bytes: number): File {
  return new File([new Uint8Array(bytes)], name, {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
}

describe('checkUploadFile', () => {
  it('accepts an .xlsx within the size limit', () => {
    const candidate = file('隊伍名單.xlsx', 1024);

    expect(checkUploadFile(candidate)).toEqual({ ok: true, file: candidate });
  });

  it('accepts an uppercase extension', () => {
    expect(checkUploadFile(file('ROSTER.XLSX', 1024)).ok).toBe(true);
  });

  it('accepts a file with no MIME type at all', () => {
    // Routine from a corporate machine; rejecting on it would refuse valid
    // rosters. What proves the file is a workbook is `parseTeamWorkbook`.
    const candidate = new File([new Uint8Array(1024)], 'roster.xlsx');

    expect(checkUploadFile(candidate).ok).toBe(true);
  });

  it.each(['roster.xls', 'roster.csv', 'roster.xlsx.exe', 'roster', 'roster.xlsxx'])(
    'rejects %j',
    (name) => {
      expect(checkUploadFile(file(name, 1024))).toEqual({
        ok: false,
        error: UPLOAD_MESSAGES.extension,
      });
    },
  );

  it('rejects an empty file', () => {
    expect(checkUploadFile(file('roster.xlsx', 0))).toEqual({
      ok: false,
      error: UPLOAD_MESSAGES.empty,
    });
  });

  it('accepts a file exactly at the limit and rejects one byte more', () => {
    expect(checkUploadFile(file('roster.xlsx', MAX_UPLOAD_BYTES)).ok).toBe(true);
    expect(checkUploadFile(file('roster.xlsx', MAX_UPLOAD_BYTES + 1))).toEqual({
      ok: false,
      error: UPLOAD_MESSAGES.tooLarge,
    });
  });

  it.each([null, undefined, '', 'roster.xlsx', 42, {}])(
    'rejects the non-file payload %j',
    (candidate) => {
      // A Server Action is reachable with any payload, and `FormData.get`
      // yields a string for a field that was never a file.
      expect(checkUploadFile(candidate)).toEqual({
        ok: false,
        error: UPLOAD_MESSAGES.missing,
      });
    },
  );
});
