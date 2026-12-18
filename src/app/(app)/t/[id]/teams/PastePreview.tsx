/**
 * The paste preview: what the parser understood (separator, header line, how
 * many teams will go in) and every pasted line beside the problems found in it.
 *
 * No `'use client'` and no state: it renders inside `PasteTeamsPanel`, which
 * has the directive, and it is a separate file so the markup can be tested with
 * `renderToStaticMarkup` without a browser.
 */

import { Fragment } from 'react';

import type { PasteDelimiterSummary, PasteTeamsPreview } from '@/lib/teams/paste';
import type { RawTeamRow } from '@/lib/teams/types';
import styles from './PasteTeamsPanel.module.css';

const COLUMN_COUNT = 8;
const HEADINGS = ['行', '單位', '隊伍名稱', '領隊', '管理', '教練', '隊員', '種子'] as const;
const MEMBER_FIELDS = ['member1', 'member2', 'member3', 'member4'] as const;

const DELIMITER_LABELS: Record<PasteDelimiterSummary, string> = {
  comma: '逗號分隔',
  tab: 'TAB 分隔',
  mixed: '逗號與 TAB 混合',
  none: '每行只有一欄',
};

/** The cell text trimmed, or a dash when there is nothing to show. */
function shown(value: string | number | undefined): string {
  const text = String(value ?? '').trim();
  return text === '' ? '—' : text;
}

function memberNames(row: RawTeamRow): string {
  const names = MEMBER_FIELDS.map((field) => (row[field] ?? '').trim()).filter((name) => name !== '');
  return names.length === 0 ? '—' : names.join('、');
}

export function PastePreview({
  preview,
  divisionName,
}: {
  preview: PasteTeamsPreview;
  divisionName: string;
}) {
  const { summary } = preview;
  const errorLines = new Set(
    preview.issues.filter((issue) => issue.severity === 'error').map((issue) => issue.rowNumber),
  ).size;

  return (
    <section className={styles.preview} aria-label="貼上名單預覽">
      <div className={styles.chips} role="status" aria-live="polite">
        <span className={styles.chip}>已判斷：{DELIMITER_LABELS[summary.delimiter]}</span>
        <span className={styles.chip}>
          {summary.headerRow === null
            ? '沒有標題列，依固定順序對應'
            : `第 ${summary.headerRow} 行是標題列，不會匯入`}
        </span>
        {preview.importable ? (
          <span className={`${styles.chip} ${styles.chipSuccess}`}>{preview.validRows.length} 隊可匯入</span>
        ) : (
          // Nothing goes in while any line has an error, so this is not a success.
          <span className={styles.chip}>{preview.validRows.length} 隊無誤，修正錯誤後才能匯入</span>
        )}
        {errorLines > 0 && (
          <span className={`${styles.chip} ${styles.chipDanger}`}>{errorLines} 行有錯誤</span>
        )}
      </div>

      {summary.unrecognized.length > 0 && (
        <p className={styles.note}>未辨識的欄位：{summary.unrecognized.join('、')}（不會匯入）</p>
      )}
      {summary.ignoredDivision && (
        <p className={styles.note}>「組別」欄不會匯入，所有隊伍都會加到「{divisionName}」。</p>
      )}
      {summary.delimiter === 'none' && summary.headerRow === null && (
        <p className={styles.note}>
          只有一欄時會依固定順序當成「單位」。只貼隊伍名稱的話，請在每行前面加一個逗號（例如 ,台北磐石），
          或加上含「單位」「隊伍名稱」的標題列。
        </p>
      )}

      <div
        className={styles.tableScroll}
        tabIndex={0}
        role="region"
        aria-label="貼上名單逐行預覽，可水平捲動"
      >
        <table className={styles.previewTable}>
          <caption>貼上內容逐行檢查結果</caption>
          <thead>
            <tr>
              {HEADINGS.map((heading) => (
                <th key={heading} scope="col">{heading}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {preview.rows.map((row) => {
              const rowIssues = preview.issues.filter((issue) => issue.rowNumber === row.rowNumber);
              const rawText = preview.unreadableText[row.rowNumber];

              return (
                <Fragment key={row.rowNumber}>
                  <tr>
                    <td className={styles.lineNumber}>{row.rowNumber}</td>
                    {rawText !== undefined ? (
                      // The line could not be split into cells: show it as pasted.
                      <td colSpan={COLUMN_COUNT - 1} className={styles.rawLine}>{rawText}</td>
                    ) : (
                      <>
                        <td>{shown(row.org)}</td>
                        <td className={styles.teamName}>{shown(row.name)}</td>
                        <td>{shown(row.leader)}</td>
                        <td>{shown(row.manager)}</td>
                        <td>{shown(row.coach)}</td>
                        <td>{memberNames(row)}</td>
                        <td>{shown(row.seed)}</td>
                      </>
                    )}
                  </tr>
                  {rowIssues.length > 0 && (
                    <tr>
                      <td colSpan={COLUMN_COUNT} className={styles.issueCell}>
                        <ul className={styles.issueList}>
                          {rowIssues.map((issue, index) => (
                            <li
                              key={`${issue.column}-${index}`}
                              className={issue.severity === 'error' ? styles.issueError : styles.issueWarning}
                            >
                              {issue.message}
                            </li>
                          ))}
                        </ul>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
