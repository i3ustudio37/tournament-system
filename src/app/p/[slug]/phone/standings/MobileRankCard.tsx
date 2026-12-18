'use client';

import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { OVERALL, rankControls, truncateRankRows, type RankSelection } from '@participant/model/rankView';
import { appRankColumns, appRankSummary } from '@participant/model/appRankColumns';
import { viewTieNoticeText } from './tie-notice';
import { CapsuleButton } from '../Capsules';
import { useElementHeight } from './RankCard';
import { RankFullscreen } from './RankFullscreen';
import { RankPodium, RankTableHead, RankTableRow } from './RankParts';
import { RankNumericLayout, RankScrollableTable, useRankRowHeight } from './RankNumericLayout';
import { RankOrder } from './RankOrder';
import { RankFilters, rankFilterLabel } from './RankFilters';
import { pendingRankLabel, type MobileRankDivision, type MobileRankRow } from './mobile-rank';
import { confirmationText, rankStatusWithConfirmation } from './confirmation-text';
import styles from './standings.module.css';

export function MobileRankCard({ division, selection, onSelect, followed, controlsOpen, onOpen, wide = false }: {
  division: MobileRankDivision; selection: RankSelection; onSelect: (value: RankSelection) => void;
  followed: ReadonlySet<string>; controlsOpen: boolean; onOpen: () => void;
  wide?: boolean;
}) {
  const [expanded, setExpanded] = useState(false), [filters, setFilters] = useState(false);
  const list = useRef<HTMLDivElement>(null), more = useRef<HTMLButtonElement>(null);
  const wasExpanded = useRef(false);
  const listHeight = useElementHeight(list);
  const { groups, showStages, showGroups } = rankControls(division, selection);
  const group = groups.find((item) => item.id === selection.groupId);
  const overall = selection.stageId === OVERALL && division.overall !== null;
  const completed = overall && division.overallComplete;
  const rows: MobileRankRow[] = overall ? division.overall!.filter((row) => !completed || row.rank === null || row.rank >= 4) : group?.rows ?? [];
  const numeric = !overall && !!group?.numeric;
  const standings = rows.flatMap(({ standing }) => standing ? [standing] : []);
  const criteria = group?.swissCriteria;
  const swiss = criteria !== undefined;
  const words = group?.tiebreakers?.length ? group.tiebreakers : [standings.some((row) => row.points !== undefined) ? '積分' : '勝場數'];
  const summary = numeric ? appRankSummary(standings, words, wide, criteria, { fullNames: true }) : null;
  const columns = numeric ? appRankColumns(standings, wide, criteria, true) : [];
  const moreColumns = summary?.hasMoreColumns === true && rows.length > 0;
  const rowHeight = useRankRowHeight(wide);
  const confirmation = !overall ? confirmationText(group?.confirmation) : undefined;
  const status = overall ? confirmationText(division.overallConfirmation)
    : rankStatusWithConfirmation(group?.status, numeric ? group?.confirmation : group?.finalConfirmation);
  const provisional = numeric && group?.status.startsWith('暫定');
  const statusBelowTitle = !wide || provisional;
  const statusLabel = status && <span className={styles.rankStatus} data-rank-status
    data-rank-provisional={provisional || undefined} title={status}>{status}</span>;
  const groupNotice = !numeric && confirmation ? <div className={styles.mobileCardHeader} data-group-confirmation><h3 className={styles.title}>{group?.name}</h3><span className={styles.rankStatus}>{confirmation}</span></div> : null;
  const tieNotice = !overall && group?.tiePlayoff
    ? viewTieNoticeText((group.rows ?? []).flatMap((row) => row.standing ? [row.standing] : []))
    : null;
  const pendingHeight = overall && division.pendingRange ? 32 : 0;
  const available = listHeight === null ? null : Math.max(0, listHeight - pendingHeight);
  const truncated = available !== null && rows.length * rowHeight > available;
  const sliced = available === null ? { top: rows, extra: [], gap: false, truncated: false }
    : truncateRankRows(rows, truncated || moreColumns ? Math.max(0, available - 52) : available, rowHeight, followed);
  const count = overall ? division.overall!.length : rows.length;
  const closeFilters = useCallback(() => setFilters(false), []);
  useEffect(() => {
    if (expanded) wasExpanded.current = true;
    else if (wasExpanded.current) { wasExpanded.current = false; more.current?.focus({ preventScroll: true }); }
  }, [expanded]);
  const control = (open: boolean, onClick: () => void) => showStages || showGroups ? <span className={styles.mobileCapsule} style={{ visibility: open ? 'hidden' : undefined }}>
    <CapsuleButton label={rankFilterLabel(division, selection)} accessibilityLabel="選擇排名" expanded={open} onClick={onClick} />
  </span> : null;
  const renderRows = (items: MobileRankRow[], full: boolean, pendingHeader = true) => items.map((row, index) => <Fragment key={row.key}>
    {pendingHeader && overall && row.pending && !items[index - 1]?.pending && division.pendingRange && <h3 className={styles.pendingHeader} data-pending-rank>{pendingRankLabel(division.pendingRange)}</h3>}
    <RankTableRow row={row} followed={followed} numeric={numeric} expanded={full} rowHeight={rowHeight} pending={row.pending}
      wide={wide} columns={numeric ? columns : undefined} swiss={swiss} />
  </Fragment>);
  const listRegion = <div ref={list} className={styles.region} data-rank-list={division.id}>
    <div className={styles.list}>
      {renderRows(sliced.top, false)}
      {sliced.gap && <span className={styles.gap}>⋯</span>}
      {renderRows(sliced.extra, false, !sliced.top.some((row: MobileRankRow) => row.pending))}
      {rows.length === 0 && !overall && <p className={styles.empty}>尚無排名資料。</p>}
      {sliced.truncated && <span className={styles.fade} data-rank-fade style={{ top: Math.max(0, sliced.top.length * rowHeight + pendingHeight - 56) }} aria-hidden="true" />}
    </div>
    {(sliced.truncated || moreColumns) && <button ref={more} type="button" className={styles.more}
      onClick={() => setExpanded(true)}>{`展開全部（${count} 隊）`}</button>}
  </div>;
  return <>
    <section className={styles.card} data-rank-card={division.id} data-mobile-rank data-wide={wide || undefined} aria-hidden={expanded || undefined} inert={expanded || undefined}>
      <div className={styles.mobileCardHeader} data-rank-header>
        <div className={styles.mobileTitle}>
          <h2 className={styles.title}>{division.name}</h2>
          {!statusBelowTitle && statusLabel}
        </div>
        {control(controlsOpen, onOpen)}
      </div>
      {statusBelowTitle && <div className={`${styles.rankStatus} ${styles.mobileStatusRow}`} data-rank-status-row>{statusLabel}</div>}
      {groupNotice}
      {completed && <RankPodium division={division} followed={followed} />}
      {tieNotice && <p className={styles.tieNotice} data-rank-tie-hint>{tieNotice}</p>}
      {summary && <RankOrder summary={summary} />}
      {numeric ? <RankNumericLayout columns={columns} swiss={swiss} wide={wide}>
        <RankTableHead columns={columns} expanded={false} />
        {listRegion}
      </RankNumericLayout> : listRegion}
    </section>
    {expanded && <RankFullscreen title={division.name} status={status} onClose={() => { setExpanded(false); setFilters(false); }}>
      <div className={styles.mobileFullContent} data-wide={wide || undefined}>
        <div className={styles.fullControls}>{control(filters, () => setFilters(true))}</div>
        <div className={styles.fullBody}>
          {groupNotice}
          {tieNotice && <p className={styles.tieNotice} data-rank-tie-hint>{tieNotice}</p>}
          {completed && <RankPodium division={division} followed={followed} />}
          {summary && <RankOrder summary={summary} />}
          {numeric ? <RankScrollableTable key={`${selection.stageId}:${selection.groupId}`} rows={rows} columns={appRankColumns(standings, wide, criteria)}
            followed={followed} rowHeight={rowHeight} swiss={swiss} wide={wide} /> : renderRows(rows, true)}
        </div>
        {filters && <div className={styles.mobileFullFilters} onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeFilters(); } }}><RankFilters division={division} selection={selection} onSelect={onSelect} followed={followed} onClose={closeFilters} wide={wide} /></div>}
      </div>
    </RankFullscreen>}
  </>;
}
