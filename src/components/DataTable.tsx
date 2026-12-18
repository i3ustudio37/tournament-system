/**
 * The tabular primitive — the schedule's list view now, the standings later.
 *
 * Two things it exists to get right, both of which are easy to get wrong once
 * per page and impossible to fix later:
 *
 *  1. **Numbers line up.** A numeric column renders in `var(--font-mono)` with
 *     tabular figures and right alignment, so a score of 13 and a score of 7 put
 *     their units digit in the same place and a column of times can be scanned
 *     down rather than read across. Proportional digits make an eight-row column
 *     of scores look like a ragged margin, which is exactly the comparison the
 *     column exists to support.
 *
 *  2. **The page never scrolls sideways.** A wide table scrolls inside its own
 *     container. A body that scrolls horizontally takes the navigation and the
 *     conflict banner off-screen with it, on the one device — a phone at the
 *     venue — where the schedule is read most.
 *
 * Presentational and server-renderable: no state, no effects, no `use client`.
 * Interactive cells are passed in as nodes, so a client control sits inside a
 * table that is otherwise part of the server tree.
 */

import type React from 'react';

export interface DataTableColumn<Row> {
  key: string;
  header: React.ReactNode;
  /** Mono, tabular figures, right-aligned. For anything compared down a column. */
  numeric?: boolean;
  /** Overrides the alignment `numeric` implies. */
  align?: 'left' | 'center' | 'right';
  /** A CSS width for the column, e.g. `calc(var(--space-32) * 0.6)`. */
  width?: string;
  render: (row: Row) => React.ReactNode;
}

export interface DataTableProps<Row> {
  columns: readonly DataTableColumn<Row>[];
  rows: readonly Row[];
  rowKey: (row: Row) => string;
  /** Accessible name for the table. Visually hidden, never omitted. */
  caption: string;
  /** Shown in place of the body when there are no rows. */
  emptyMessage?: string;
  /** Marks a row as needing attention — the one crimson thing in the table. */
  rowFlagged?: (row: Row) => boolean;
  /** Marks a row outside the selected focus without hiding or disabling it. */
  rowDimmed?: (row: Row) => boolean;
  /** Marks every row `data-my-team-row`, so the public board's my-team rule can fill the row. */
  myTeamRows?: boolean;
  /** Narrowest the table may be squeezed to before its container scrolls. */
  minWidth?: string;
  className?: string;
  scrollLabel?: string;
  organizerStyle?: boolean;
}

const HEADER_CELL: React.CSSProperties = {
  font: 'var(--fw-bold) var(--fs-2xs)/1 var(--font-mono)',
  letterSpacing: 'var(--ls-wide)',
  textTransform: 'uppercase',
  color: 'var(--text-subtle)',
  padding: 'var(--space-3) var(--space-3)',
  borderBottom: 'var(--border-w) solid var(--border-strong)',
  whiteSpace: 'nowrap',
  verticalAlign: 'bottom',
};

const BODY_CELL: React.CSSProperties = {
  font: 'var(--fw-regular) var(--fs-sm)/var(--lh-normal) var(--font-sans)',
  color: 'var(--text)',
  padding: 'var(--space-3)',
  borderBottom: 'var(--border-w) solid var(--border)',
  verticalAlign: 'top',
};

const NUMERIC_CELL: React.CSSProperties = {
  font: 'var(--fw-medium) var(--fs-sm)/var(--lh-normal) var(--font-mono)',
  fontVariantNumeric: 'tabular-nums',
};

function alignmentOf<Row>(column: DataTableColumn<Row>): React.CSSProperties['textAlign'] {
  return column.align ?? (column.numeric ? 'right' : 'left');
}

export function DataTable<Row>({
  columns,
  rows,
  rowKey,
  caption,
  emptyMessage = '沒有資料。',
  rowFlagged,
  rowDimmed,
  myTeamRows = false,
  minWidth,
  className,
  scrollLabel,
  organizerStyle = false,
}: DataTableProps<Row>) {
  if (rows.length === 0) {
    return (
      <p
        style={{
          font: 'var(--fw-regular) var(--fs-sm)/var(--lh-normal) var(--font-sans)',
          color: 'var(--text-muted)',
        }}
      >
        {emptyMessage}
      </p>
    );
  }

  return (
    <div
      data-region-scroll={scrollLabel ? true : undefined}
      role={scrollLabel ? 'region' : undefined}
      aria-label={scrollLabel}
      tabIndex={scrollLabel ? 0 : undefined}
      className={['data-table', className].filter((part) => part !== undefined).join(' ')}
      /*
       * `overflow-x: auto` here and nowhere above it. The table is allowed to be
       * wider than the viewport; the page is not.
       */
      style={{ overflowX: 'auto', maxWidth: '100%' }}
    >
      <table
        style={{
          width: '100%',
          minWidth,
          borderCollapse: 'collapse',
          textAlign: 'left',
        }}
      >
        <caption
          style={{
            position: 'absolute',
            width: 'var(--space-1)',
            height: 'var(--space-1)',
            overflow: 'hidden',
            clipPath: 'inset(50%)',
            whiteSpace: 'nowrap',
          }}
        >
          {caption}
        </caption>

        <thead>
          <tr>
            {columns.map((column) => (
              <th
                key={column.key}
                scope="col"
                style={{
                  ...HEADER_CELL,
                  ...(organizerStyle && {
                    background: 'var(--surface-2)',
                    color: 'var(--text-muted)',
                    font: 'var(--fw-bold) var(--fs-2xs)/1.5 var(--font-mono)',
                  }),
                  textAlign: alignmentOf(column),
                  width: column.width,
                }}
              >
                {column.header}
              </th>
            ))}
          </tr>
        </thead>

        <tbody>
          {rows.map((row) => {
            const flagged = rowFlagged?.(row) ?? false;
            const dimmed = rowDimmed?.(row) ?? false;

            return (
              <tr
                key={rowKey(row)}
                data-dimmed={dimmed ? 'true' : undefined}
                data-my-team-row={myTeamRows ? '' : undefined}
                aria-label={dimmed ? '其他組別，未選取' : undefined}
                /* `border-collapse` swallows a border on the row itself, so a
                   flagged row is marked by its fill. */
                style={
                  flagged
                    ? { background: 'var(--accent-soft)' }
                    : dimmed
                      ? { background: 'var(--surface-3)' }
                      : undefined
                }
              >
                {columns.map((column) => (
                  <td
                    key={column.key}
                    style={{
                      ...BODY_CELL,
                      ...(column.numeric ? NUMERIC_CELL : null),
                      textAlign: alignmentOf(column),
                    }}
                  >
                    {column.render(row)}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
