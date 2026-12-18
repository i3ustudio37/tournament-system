import type { RenderedChapter, RenderedRules } from '@/lib/rules/render-model';

import styles from './RulesDocument.module.css';

const TAIPEI_DATE = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Taipei',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
});

/** `2026 年 10 月 8 日` in Asia/Taipei; null for a missing or unreadable timestamp. */
export function formatRulesUpdatedAt(iso: string | null): string | null {
  if (iso === null) return null;

  const time = Date.parse(iso);

  if (Number.isNaN(time)) return null;

  const parts = Object.fromEntries(TAIPEI_DATE.formatToParts(new Date(time)).map((part) => [part.type, part.value]));

  return `${parts.year} 年 ${parts.month} 月 ${parts.day} 日`;
}

function Paragraphs({ lines, className }: { lines: string[]; className?: string }) {
  return lines.map((line, index) => (
    <p key={index} className={className === undefined ? styles.line : `${styles.line} ${className}`}>
      {line}
    </p>
  ));
}

function Chapter({ chapter, organizerExtras }: { chapter: RenderedChapter; organizerExtras: boolean }) {
  const table = chapter.awardRows;
  const autoLines = table === undefined ? chapter.autoLines : (organizerExtras ? (chapter.organizerLines ?? []) : []);
  const heading = (
    <h2 className={styles.title}>{chapter.no === null ? chapter.title : `${chapter.no}、${chapter.title}`}</h2>
  );
  const awardTable = table === undefined ? null : (
    <table className={styles.awardTable}>
      <thead>
        <tr>
          <th scope="col">參賽隊數</th>
          <th scope="col">頒獎名額</th>
        </tr>
      </thead>
      <tbody>
        {table.map((row) => (
          <tr key={row.teams}>
            <td>{row.teams}</td>
            <td>{row.places}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
  const blocks = [
    ...(awardTable === null ? [] : [awardTable]),
    ...(autoLines.length > 0 ? [<Paragraphs key="auto" lines={autoLines} />] : []),
    ...(chapter.body === '' ? [] : [<p key="body" className={`${styles.line} ${styles.body}`}>{chapter.body}</p>]),
  ];
  const [first, ...rest] = blocks;

  return (
    <section
      className={[styles.chapter, chapter.appendix && styles.appendix, table !== undefined && styles.keep].filter(Boolean).join(' ')}
      data-rules-chapter={chapter.key}
    >
      {/* The awards chapter (table plus each division's places) is short and read as one unit,
          so it moves to the next page whole instead of splitting (#93 W8).
          The title stays with the first block; a chapter never starts a page with its title alone. */}
      <div className={styles.lead}>
        {heading}
        {first}
      </div>
      {rest}
    </section>
  );
}

/**
 * The competition rules as one printable document (#14 §6). Server-compatible:
 * plain text nodes with `white-space: pre-wrap`, never HTML. Shared by the
 * organizer's print page and the public rules page, so it only draws what
 * `RenderedRules` carries; the organizer-only award lines (「本組 8 隊，取前 2 名」)
 * show only when `organizerExtras` is set.
 */
export function RulesDocument({ rules, organizerExtras = false }: { rules: RenderedRules; organizerExtras?: boolean }) {
  const updated = formatRulesUpdatedAt(rules.updatedAt);

  return (
    <article className={styles.document} data-rules-document>
      <header className={styles.header}>
        <h1 className={styles.name}>{rules.title}</h1>
        <p className={styles.kind}>競賽規程</p>
        {updated !== null && <p className={styles.updated}>最後更新：{updated}</p>}
      </header>
      {rules.chapters.map((chapter) => (
        <Chapter key={chapter.key} chapter={chapter} organizerExtras={organizerExtras} />
      ))}
    </article>
  );
}
