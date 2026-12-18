'use client';

import { useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode, type Ref } from 'react';
import type { RankColumn } from '@participant/model/rankColumns';
import type { RankRow } from '@participant/model/rankView';
import { Icon } from '@/ds';
import { RankTableHead, RankTableRow } from './RankParts';
import styles from './standings.module.css';

const shortWindow = () => window.innerHeight <= 667;
const serverWindow = () => false;

function subscribeToHeight(listener: () => void) {
  window.addEventListener('resize', listener);
  return () => window.removeEventListener('resize', listener);
}

export function useRankRowHeight(wide: boolean) {
  const short = useSyncExternalStore(subscribeToHeight, shortWindow, serverWindow);
  return wide ? 48 : short ? 40 : 44;
}

export function RankNumericLayout({ columns, swiss, wide, children, layoutRef }: {
  columns: RankColumn[]; swiss?: boolean; wide?: boolean; children: ReactNode; layoutRef?: Ref<HTMLDivElement>;
}) {
  const style = Object.fromEntries([
    ['--rank-numbers', `${columns.reduce((sum, column) => sum + column.width, 0)}px`],
    ...columns.map(({ label, width }) => [`--rank-${label}`, `${width}px`]),
  ]) as CSSProperties;
  return <div ref={layoutRef} className={styles.numericLayout} data-rank-numeric data-swiss-rank={swiss || undefined} data-wide={wide || undefined}
    style={style}>{children}</div>;
}

interface RankTableProps {
  rows: RankRow[]; columns: RankColumn[]; followed: ReadonlySet<string>;
  rowHeight: number; swiss: boolean; wide: boolean;
}

export function RankScrollableTable({ rows, columns, followed, rowHeight, swiss, wide }: RankTableProps) {
  const layout = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const numbersWidth = columns.reduce((sum, column) => sum + column.width, 0);
  const scroll = width > 0 && width < 128 + numbersWidth;
  useLayoutEffect(() => {
    const element = layout.current;
    if (!element) return;
    const measure = () => setWidth(element.clientWidth);
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(element);
    return () => observer?.disconnect();
  }, []);

  return (
    <RankNumericLayout columns={columns} swiss={swiss} wide={wide} layoutRef={layout}>
      {scroll ? <RankSplitTable rows={rows} columns={columns} followed={followed} rowHeight={rowHeight} swiss={swiss} wide={wide} /> : <>
        <RankTableHead expanded columns={columns} />
        {rows.map(row => <RankTableRow key={row.key} row={row} numeric expanded columns={columns} swiss={swiss}
          followed={followed} rowHeight={rowHeight} wide={wide} />)}
      </>}
    </RankNumericLayout>
  );
}

function RankSplitTable({ rows, columns, followed, rowHeight, swiss, wide }: RankTableProps) {
  const [atEnd, setAtEnd] = useState(false);
  const cells = (row?: RankRow) => columns.map(({ label, accessibleLabel, value }) => (
    <span key={label} className={styles.cNum} style={{ width: `var(--rank-${label})` }}>
      {row && <span className="sr-only">{accessibleLabel ?? label} </span>}
      {row ? row.standing && value(row.standing) : label}
    </span>
  ));
  return (
    <>
      <div className={styles.scrollHint} data-rank-scroll-hint>
        <Icon name="chevrons-left-right" size={14} strokeWidth={1.8} />左右滑動
      </div>
      <div className={styles.splitTable}>
        <div className={styles.fixedNames}>
          <RankTableHead expanded columns={columns} namesOnly />
          {rows.map(row => <RankTableRow key={row.key} row={row} numeric expanded namesOnly swiss={swiss}
            followed={followed} rowHeight={rowHeight} wide={wide} />)}
        </div>
        <div className={styles.valuesViewport}>
          <div className={styles.valuesScroller} data-rank-scroll tabIndex={0}
            role="region" aria-label="排名數字"
            onScroll={(event) => {
              const { scrollWidth, clientWidth, scrollLeft } = event.currentTarget;
              setAtEnd(scrollWidth <= clientWidth + scrollLeft + 1);
            }}>
            <div className={styles.valuesColumn}>
              <div className={styles.head}>{cells()}</div>
              {rows.map(row => <div key={row.key} className={styles.row} role="group" aria-label={row.team}
                style={{ height: rowHeight }} data-followed={row.teamId !== null && followed.has(row.teamId) || undefined}>
                {cells(row)}
              </div>)}
            </div>
          </div>
          {!atEnd && <div className={styles.valuesFade} data-rank-scroll-fade aria-hidden="true">
            <span className={styles.fadeHead} />
            {rows.map(row => <span key={row.key} style={{ height: rowHeight }} data-followed={row.teamId !== null && followed.has(row.teamId) || undefined} />)}
          </div>}
        </div>
      </div>
    </>
  );
}
