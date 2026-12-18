'use client';

import { useEffect, useRef, useState, type RefObject } from 'react';
import {
  OVERALL,
  rankControls,
  truncateRankRows,
  type RankDivision,
  type RankRow,
  type RankSelection,
} from '@participant/model/rankView';
import type { StandingsTable } from '@participant/model/view';
import { viewTieNoticeText } from './tie-notice';
import { BottomSheet } from '../BottomSheet';
import { StageFlow } from '../schedule/StageFlow';
import { RankFullscreen } from './RankFullscreen';
import { RankScroll, RankPodium, RankTableHead, RankTableRow } from './RankParts';
import styles from './standings.module.css';

/** 量元素高度（ResizeObserver，沒有計時器）；還沒量到或元素被藏起來（0）時是 `null`。 */
export function useElementHeight(ref: RefObject<HTMLElement | null>): number | null {
  const [height, setHeight] = useState<number | null>(null);

  useEffect(() => {
    const element = ref.current;

    if (element === null || typeof ResizeObserver === 'undefined') return;

    const observer = new ResizeObserver(([entry]) => {
      const next = entry?.contentRect.height ?? 0;

      setHeight(next > 0 ? next : null);
    });

    observer.observe(element);

    return () => observer.disconnect();
  }, [ref]);

  return height;
}

/** 一個組別的排名卡（同 App `RankCard`）。展開與卡片共用同一份階段／小組選擇。 */
export function RankCard({
  division,
  selection,
  onSelect,
  followed,
  wide = false,
  tables = [],
}: {
  division: RankDivision;
  selection: RankSelection;
  onSelect: (selection: RankSelection) => void;
  followed: ReadonlySet<string>;
  wide?: boolean;
  tables?: StandingsTable[];
}) {
  const [fullscreenOpen, setExpanded] = useState(false);
  const expanded = fullscreenOpen && !wide;
  const [groupOpen, setGroupOpen] = useState(false);
  const header = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const groupTrigger = useRef<HTMLElement | null>(null);
  const wasExpanded = useRef(false);
  const wasGroupOpen = useRef(false);
  const headerHeight = useElementHeight(header) ?? 0;
  const listHeight = useElementHeight(list);

  const { options, groups, showStages, showGroups } = rankControls(division, selection);
  const group = groups.find((item) => item.id === selection.groupId);
  const overall = selection.stageId === OVERALL && division.overall !== null;
  const rows: RankRow[] = overall ? division.overall!.filter((row) => row.rank === null || row.rank >= 4) : group?.rows ?? [];
  const numeric = !overall && !!group?.numeric;
  const rowHeight = overall ? 36 : 44;
  // 先量整個表格區，確定超出才扣掉展開按鈕與間距，避免版面反覆跳動。
  const truncated = listHeight !== null && rows.length * rowHeight > listHeight;
  const followedCount = rows.filter((row) => row.teamId !== null && followed.has(row.teamId)).length;
  // 追蹤列多到超過畫面時，讓卡片長高，仍完整保留追蹤列。
  const minimumTableHeight = followedCount > 0 ? (followedCount + 1) * rowHeight + 28 + 52 : 0;
  const sliced = wide || listHeight === null
    ? { top: rows, extra: [] as RankRow[], gap: false, truncated: false }
    : truncateRankRows(rows, truncated ? Math.max(0, listHeight - 52) : listHeight, rowHeight, followed);
  const count = overall ? division.overall!.length : rows.length;
  const half = Math.ceil(rows.length / 2);
  const table = wide && numeric && rows[0]
    ? tables.find((item) => item.key.startsWith(`${selection.stageId}:`) && item.rows[0]?.teamId === rows[0].teamId)
    : undefined;

  // 寬版直接收起手機展開狀態，避免縮回手機時重新開啟全螢幕。
  if (wide && fullscreenOpen) setExpanded(false);

  // 關掉面板後焦點回到開它的按鈕（要等面板卸載後才移，面板開著時背景是 inert）。
  useEffect(() => {
    if (expanded) wasExpanded.current = true;
    else if (wasExpanded.current) {
      wasExpanded.current = false;
      more.current?.focus({ preventScroll: true });
    }
  }, [expanded]);
  useEffect(() => {
    if (groupOpen) wasGroupOpen.current = true;
    else if (wasGroupOpen.current) {
      wasGroupOpen.current = false;
      groupTrigger.current?.focus({ preventScroll: true });
    }
  }, [groupOpen]);

  const controls = (
    <>
      {showStages && (
        <div className={styles.flow}>
          <StageFlow
            stages={options}
            value={selection.stageId}
            showAll={false}
            onChange={(stageId) => {
              if (stageId) onSelect({ stageId, groupId: division.stages.find((stage) => stage.id === stageId)?.groups[0]?.id ?? 'all' });
            }}
          />
        </div>
      )}
      {showGroups && (
        <button
          type="button"
          className={styles.dropdown}
          aria-label="選擇小組"
          aria-haspopup="dialog"
          onClick={(event) => {
            groupTrigger.current = event.currentTarget;
            setGroupOpen(true);
          }}
        >
          {group?.name} ▾
        </button>
      )}
    </>
  );
  const renderRow = (row: RankRow, full: boolean) => (
    <RankTableRow key={row.key} row={row} followed={followed} numeric={numeric} expanded={full} rowHeight={rowHeight} wide={wide} />
  );
  const groupSheet = groupOpen && (
    <BottomSheet title="小組" onClose={() => setGroupOpen(false)}>
      <div role="radiogroup" aria-label="小組">
        {groups.map((item) => (
          <button
            key={item.id}
            type="button"
            role="radio"
            aria-checked={item.id === selection.groupId}
            className={styles.groupOption}
            onClick={() => {
              onSelect({ ...selection, groupId: item.id });
              setGroupOpen(false);
            }}
          >
            {item.name}
          </button>
        ))}
      </div>
    </BottomSheet>
  );

  return (
    <>
      <section
        className={styles.card}
        data-rank-card={division.id}
        data-wide={wide || undefined}
        aria-hidden={expanded || undefined}
        inert={expanded || undefined}
        style={!wide && minimumTableHeight > 0 ? { ['--rank-card-min' as string]: `${headerHeight + 40 + minimumTableHeight}px` } : undefined}
      >
        <div ref={header} className={styles.cardHeader}>
          <h2 className={styles.title}>{division.name}</h2>
          {controls}
          {overall && <RankPodium division={division} followed={followed} />}
        </div>
        <RankScroll numeric={numeric} rows={rows} wide={wide}>
          {numeric && <RankTableHead draws={rows.some((row) => row.standing?.points !== undefined)} expanded={false} wide={wide} />}
        <div ref={list} className={styles.region} data-rank-list={division.id}>
          <div className={wide && overall ? styles.columns : styles.list}>
            {wide && overall ? <>
              <div className={styles.column} data-rank-column="0">{rows.slice(0, half).map((row) => renderRow(row, false))}</div>
              <div className={styles.column} data-rank-column="1">{rows.slice(half).map((row) => renderRow(row, false))}</div>
            </> : sliced.top.map((row) => renderRow(row, false))}
            {sliced.gap && <span className={styles.gap}>⋯</span>}
            {sliced.extra.map((row) => renderRow(row, false))}
            {rows.length === 0 && !overall && <p className={styles.empty}>尚無排名資料。</p>}
            {sliced.truncated && <span className={styles.fade} style={{ top: Math.max(0, sliced.top.length * rowHeight - 56) }} aria-hidden="true" />}
          </div>
          {sliced.truncated && (
            <button ref={more} type="button" className={styles.more} onClick={() => setExpanded(true)}>
              {`展開全部（${count} 隊）`}
            </button>
          )}
        </div>
        </RankScroll>
        {table?.tiePlayoff && <p className={styles.empty}>{viewTieNoticeText(table.rows)}</p>}
      </section>
      {expanded && (
        <RankFullscreen title={division.name} onClose={() => setExpanded(false)}>
          <div className={styles.fullControls}>{controls}</div>
          <div className={styles.fullBody}>
            {overall && <RankPodium division={division} followed={followed} />}
            <RankScroll numeric={numeric} rows={rows}>
            {numeric && <RankTableHead draws={rows.some((row) => row.standing?.points !== undefined)} expanded />}
            {rows.map((row) => renderRow(row, true))}
            </RankScroll>
          </div>
          {groupSheet}
        </RankFullscreen>
      )}
      {!expanded && groupSheet}
    </>
  );
}
