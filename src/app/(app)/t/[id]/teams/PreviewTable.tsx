/**
 * The import preview: every row the file produced, and every problem in it,
 * against the row and column it belongs to.
 *
 * No `'use client'` of its own — it renders inside `ImportPanel`, which has the
 * directive, and it holds no state. It is a separate file because the merging
 * below is the fiddly part of the panel and does not belong in the middle of a
 * component that is also handling drag-and-drop and two form actions.
 *
 * Rows that failed validation are *not* in `preview.rows`: `validateRows` drops
 * a row whose name it cannot accept, because there is nothing to insert. They
 * still have to appear here — a director told "3 errors" and shown 57 rows has
 * no way to find the three — so the two lists are merged by row number, and a
 * dropped row is rendered from its issues alone, in the column each belongs to.
 */

import { Icon } from '@/ds';

import { TEAM_HEADERS } from '@/lib/teams/headers';
import { TEAM_STAFF_HEADERS, teamMembers } from '@/lib/teams/staff';
import type { ImportPreview, RowIssue, TeamColumnHeader, ValidTeamRow } from '@/lib/teams/types';
import styles from './teams.module.css';

const {
  division: COLUMN_DIVISION,
  name: COLUMN_NAME,
  org: COLUMN_ORG,
  seed: COLUMN_SEED,
} = TEAM_HEADERS;

/** The seven staff columns share one preview cell; their issues land there. */
const STAFF_COLUMNS: readonly TeamColumnHeader[] = Object.values(TEAM_STAFF_HEADERS);

/** 「領隊 風虹君 · 教練 海藍君 · 隊員 風松君、海葉君」, skipping blanks. */
function staffSummary(row: ValidTeamRow | null): string {
  if (row === null) return '';
  const members = teamMembers(row);
  return [
    row.leader && `領隊 ${row.leader}`,
    row.manager && `管理 ${row.manager}`,
    row.coach && `教練 ${row.coach}`,
    members.length > 0 && `隊員 ${members.join('、')}`,
  ].filter(Boolean).join(' · ');
}

interface PreviewRow {
  rowNumber: number;
  row: ValidTeamRow | null;
  issues: RowIssue[];
}

/** Every row number mentioned by either list, in spreadsheet order. */
function mergeRows(preview: ImportPreview): PreviewRow[] {
  const byNumber = new Map<number, PreviewRow>();

  const ensure = (rowNumber: number): PreviewRow => {
    const found = byNumber.get(rowNumber);
    if (found) return found;

    const created: PreviewRow = { rowNumber, row: null, issues: [] };
    byNumber.set(rowNumber, created);

    return created;
  };

  for (const row of preview.rows) ensure(row.rowNumber).row = row;
  for (const issue of preview.issues) ensure(issue.rowNumber).issues.push(issue);

  return [...byNumber.values()].sort((a, b) => a.rowNumber - b.rowNumber);
}

/** One cell: the value, and beneath it any problem belonging to this column. */
function Cell({
  value,
  issues,
  column,
  numeric = false,
}: {
  value: string;
  issues: RowIssue[];
  column: TeamColumnHeader | readonly TeamColumnHeader[];
  numeric?: boolean;
}) {
  const own = issues.filter((issue) =>
    typeof column === 'string' ? issue.column === column : column.includes(issue.column));

  return (
    <td className={numeric ? styles.number : undefined}>
      <span title={value || undefined} style={{ color: value === '' ? 'var(--text-subtle)' : 'var(--text)' }}>
        {value === '' ? '—' : value}
      </span>

      {own.map((issue, index) => (
        <span
          key={index}
          style={{
            display: 'block',
            marginTop: 'var(--space-2)',
            font: 'var(--fw-medium) var(--fs-xs)/var(--lh-normal) var(--font-sans)',
            // Crimson is spent here and nowhere else on this page: a row the
            // director must fix is the most urgent thing on it.
            color: issue.severity === 'error' ? 'var(--danger)' : 'var(--warning)',
          }}
        >
          {issue.message}
        </span>
      ))}
    </td>
  );
}

export function PreviewTable({ preview }: { preview: ImportPreview }) {
  const rows = mergeRows(preview);

  if (rows.length === 0) {
    return (
      <p style={{ color: 'var(--text-muted)' }}>
        這個檔案裡沒有任何隊伍資料。請確認資料填在「{COLUMN_NAME}」欄位下方，或重新下載範本填寫。
        {/* 空檔案的原因九成是資料貼錯位置，所以指的是隊名欄——它是唯一必要的欄位，
            找不到它就代表整份檔案都沒被讀進來。 */}
      </p>
    );
  }

  return (
    <div
      className={styles.previewScrollRegion}
      tabIndex={0}
      role="region"
      aria-label="Excel 隊伍匯入預覽，可水平捲動"
    >
      <table className={styles.previewTable}>
        <caption className={styles.previewCaption}>
          「列」是 Excel 中的列號，方便您回到檔案裡對照修改。
        </caption>

        <thead>
          <tr>
            <th scope="col">
              來源列號
            </th>
            <th scope="col">
              {COLUMN_DIVISION}
            </th>
            <th scope="col">
              {COLUMN_ORG}
            </th>
            <th scope="col">
              {COLUMN_NAME}
            </th>
            <th scope="col">
              隊職員
            </th>
            <th scope="col">
              {COLUMN_SEED}
            </th>
            <th scope="col">
              檢查結果
            </th>
          </tr>
        </thead>

        <tbody>
          {rows.map((entry) => {
            const blocking = entry.issues.some((issue) => issue.severity === 'error');
            const warned = entry.issues.some((issue) => issue.severity === 'warning');

            return (
              <tr
                key={entry.rowNumber}
                className={blocking ? styles.rejectedRow : undefined}
              >
                <td className={`${styles.number} ${styles.subtleCell}`}>
                  {entry.rowNumber}
                </td>

                {/*
                  解析之後的組別，不是格子裡的原文：主辦方要看的是「這一列最後會
                  進哪一組」，而那正是空白組別欄、或大小寫空白不同的寫法被收斂到
                  哪裡的答案。連不上組別的列這裡是空的，旁邊那句錯誤訊息會說為什麼。
                */}
                <Cell
                  value={entry.row?.divisionName ?? ''}
                  issues={entry.issues}
                  column={COLUMN_DIVISION}
                />
                <Cell
                  value={entry.row?.org ?? ''}
                  issues={entry.issues}
                  column={COLUMN_ORG}
                />
                <Cell
                  value={entry.row?.name ?? ''}
                  issues={entry.issues}
                  column={COLUMN_NAME}
                />
                <Cell
                  value={staffSummary(entry.row)}
                  issues={entry.issues}
                  column={STAFF_COLUMNS}
                />
                <Cell
                  value={entry.row?.seed === null || entry.row === null ? '' : String(entry.row.seed)}
                  issues={entry.issues}
                  column={COLUMN_SEED}
                  numeric
                />

                <td>
                  {blocking ? (
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 'var(--space-2)',
                        color: 'var(--danger)',
                        font: 'var(--fw-semibold) var(--fs-xs)/var(--lh-normal) var(--font-sans)',
                      }}
                    >
                      <Icon name="circle-alert" size={14} />
                      不會匯入
                    </span>
                  ) : warned ? (
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 'var(--space-2)',
                        color: 'var(--warning)',
                        font: 'var(--fw-medium) var(--fs-xs)/var(--lh-normal) var(--font-sans)',
                      }}
                    >
                      <Icon name="triangle-alert" size={14} />
                      驗證通過，內容有調整
                    </span>
                  ) : (
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 'var(--space-2)',
                        color: 'var(--text-muted)',
                        font: 'var(--fw-regular) var(--fs-xs)/var(--lh-normal) var(--font-sans)',
                      }}
                    >
                      <Icon name="check" size={14} />
                      驗證通過／待確認
                    </span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
