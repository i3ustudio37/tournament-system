'use client';

import { matchCourtLabel } from '@participant/model/court-label';
import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type UIEvent } from 'react';
import { swissRoundProgress, type BracketRound } from '@participant/model/bracket';
import type { MatchRow, StandingsTable } from '@participant/model/view';
import { LEGACY_SWISS_RANK_CRITERIA, numericRankStatus } from '@participant/model/view';
import { appRankColumns, appRankSummary } from '@participant/model/appRankColumns';
import { RankTableHead, RankTableRow } from '../standings/RankParts';
import { RankNumericLayout, useRankRowHeight } from '../standings/RankNumericLayout';
import { RankOrder } from '../standings/RankOrder';
import { rankStatusWithConfirmation } from '../standings/confirmation-text';
import rankStyles from '../standings/standings.module.css';
import { isFollowedMatch } from '@participant/model/schedule-filter';
import { roundPaging, nearestPage } from './paging';
import { ChartPageDots } from './ChartPageDots';
import { Segmented } from '../Capsules';
import { CarouselArrows, useFinePointer } from '../CarouselArrows';
import { Badge, Empty, FollowMark } from '../now/parts';
import { usePhoneChrome } from '../PhoneChrome';
import { TeamName } from '../info/TeamPanel';
import type { BracketControls } from './MobileControls';
import { SWISS_MODE_KEY, useStoredMode, writeMode, type RoundRobinMode } from './mode-store';
import { defaultRound } from './rounds';
import { swissRounds } from './swiss-records';
import { swissColumns, swissStartColumn, swissViewportWidth } from './swiss-columns';
import { useSwissArrowPosition } from './useSwissArrowPosition';
import styles from './swiss.module.css';

function Match({ row, crossGroup, followed, wide, scheduledTime }: {
  row: MatchRow; crossGroup: boolean; followed: ReadonlySet<string>; wide: boolean; scheduledTime?: string;
}) {
  const marked = isFollowedMatch(row, followed);
  if (row.badge === 'bye') {
    const team = row.a.teamId === null ? row.b : row.a;
    return <article className={`${styles.match} ${styles.bye}`} data-swiss-bye data-match-card={row.id} data-followed={marked || undefined}
      aria-label={[row.title?.title, '輪空', team.name, row.byeScore, marked ? '追蹤' : null].filter(Boolean).join('，')}>
      <Badge kind="bye" label="輪空" />
      <span className={styles.team}><TeamName teamId={team.teamId}>{team.name}</TeamName></span>
      {marked && <FollowMark />}
      {row.byeScore && <span className={`${styles.score} tnum`}>{row.byeScore}</span>}
    </article>;
  }
  const court = matchCourtLabel(row.courtNo, row.courtName, row.court);
  const title = [row.matchNo, row.title?.title, court].filter(Boolean).join(' · ');
  const label = `${title}：${row.a.name} 對 ${row.b.name}，${row.badge === 'done' ? row.score ?? row.badgeLabel : row.badgeLabel}${scheduledTime ? `，${scheduledTime}` : ''}${crossGroup ? '，跨組' : ''}${marked ? '，追蹤' : ''}`;
  if (!wide || scheduledTime) return <article className={`${styles.match} ${styles.stackedMatch}`} data-swiss-match={row.id}
    data-cross-group={crossGroup || undefined} data-followed={marked || undefined} aria-label={label}>
    <div className={styles.matchMeta}>
      <div className={styles.matchLocation}>
        {row.matchNo && <span className={styles.matchNo}>{row.matchNo} · </span>}
        <span className={styles.court}>{matchCourtLabel(row.courtNo, row.courtName, row.courtName)}</span>
        {crossGroup && <span className={styles.cross}>跨組</span>}
      </div>
      {scheduledTime && <span className={styles.scheduledTime}>{scheduledTime}</span>}
      {row.badge === 'playing' ? <Badge kind="playing" label="進行中" /> : row.badge === 'done' && row.score ? <span className={`${styles.score} tnum`}>{row.score}</span> : null}
    </div>
    <div className={styles.matchTeams}>
      {row.badge === 'reserved' ? <span className={styles.reserved}>時段預留，尚未配對</span> : <>
        <span className={styles.team} data-winner={row.a.winner || undefined} data-loser={row.badge === 'done' && !row.a.winner || undefined}><TeamName teamId={row.a.teamId}>{row.a.hint ?? row.a.name}</TeamName></span>
        <span className={styles.versus}>vs</span>
        <span className={styles.team} data-winner={row.b.winner || undefined} data-loser={row.badge === 'done' && !row.b.winner || undefined}><TeamName teamId={row.b.teamId}>{row.b.hint ?? row.b.name}</TeamName></span>
      </>}
    </div>
  </article>;
  return <article className={styles.match} data-swiss-match={row.id} data-cross-group={crossGroup || undefined} data-followed={marked || undefined}
    aria-label={label}>
    <span className={styles.court}>{court}</span>
    {row.badge === 'reserved' ? <span className={styles.reserved}>時段預留，尚未配對</span> : <>
      <span className={styles.team} data-winner={row.a.winner || undefined} data-loser={row.badge === 'done' && !row.a.winner || undefined}><TeamName teamId={row.a.teamId}>{row.a.hint ?? row.a.name}</TeamName></span>
      <span className={styles.versus}>vs</span>
      <span className={styles.team} data-winner={row.b.winner || undefined} data-loser={row.badge === 'done' && !row.b.winner || undefined}><TeamName teamId={row.b.teamId}>{row.b.hint ?? row.b.name}</TeamName></span>
    </>}
    {crossGroup && <span className={styles.cross}>跨組</span>}
    {row.badge === 'playing' ? <Badge kind="playing" label="進行中" /> : row.badge === 'done' && row.score ? <span className={`${styles.score} tnum`}>{row.score}</span> : null}
  </article>;
}

function SwissTable({ table, followed, wide }: { table: StandingsTable; followed: ReadonlySet<string>; wide: boolean }) {
  const criteria = table.swissCriteria ?? LEGACY_SWISS_RANK_CRITERIA;
  const columns = appRankColumns(table.rows, wide, criteria, true);
  const summary = appRankSummary(table.rows, table.tiebreakers ?? [], wide, criteria, { fullNames: true });
  const provisional = table.provisional || table.outstanding > 0;
  const statusBelowTitle = !wide || provisional;
  const statusText = rankStatusWithConfirmation(numericRankStatus(table), table.confirmation);
  const status = <span className={rankStyles.rankStatus} data-rank-status
    data-rank-provisional={provisional || undefined} title={statusText}>{statusText}</span>;
  const rowHeight = useRankRowHeight(wide);
  const rows = table.rows.map((row) => ({
    key: row.teamId, teamId: row.teamId, team: row.team, rank: row.rank, label: '', adjustment: row.adjustment, standing: row,
  }));
  return <div className={styles.table} data-swiss-table>
    <div className={styles.tableHeader}>
      <div className={rankStyles.mobileCardHeader}>
        <h2 className={`${rankStyles.title} ${rankStyles.mobileTitle}`}>{table.title}</h2>
        {!statusBelowTitle && status}
      </div>
      {statusBelowTitle && <div className={rankStyles.mobileStatusRow} data-rank-status-row>{status}</div>}
      <RankOrder summary={summary} />
    </div>
    <div role="table" aria-label="瑞士制排名">
      <RankNumericLayout columns={columns} swiss wide={wide}>
        <RankTableHead expanded={false} columns={columns} table />
        {rows.map((row) => <RankTableRow key={row.key} row={row} followed={followed} numeric expanded={false}
          rowHeight={rowHeight} columns={columns} table />)}
      </RankNumericLayout>
    </div>
  </div>;
}

/** 手機一輪一欄；寬版依容器並排數輪，表直接呈現 buildStandings 的既有排序與數值。 */
export function SwissChart({ rounds, table, renderControls, followed, wide = false }: {
  rounds: BracketRound[]; table?: StandingsTable;
  renderControls: (controls: BracketControls) => ReactNode; followed: ReadonlySet<string>; wide?: boolean;
}) {
  const { collapsed } = usePhoneChrome();
  const stored = useStoredMode(SWISS_MODE_KEY);
  const [picked, setPicked] = useState<RoundRobinMode | null>(null);
  const mode = picked ?? stored ?? 'diagram';
  const [active, setActive] = useState(() => defaultRound(rounds));
  const selected = Math.max(0, Math.min(rounds.length - 1, active));
  const selectedRef = useRef(selected);
  const settling = useRef<number | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const pages = useRef<HTMLDivElement>(null);
  const pager = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const mouse = useFinePointer() && wide;
  useSwissArrowPosition(pager, mouse && mode === 'diagram' && rounds.length > 0);
  const viewportWidth = swissViewportWidth(width, mouse);
  const columns = swissColumns(viewportWidth, wide), columnWidth = columns.width;
  const [firstColumn, setFirstColumn] = useState(0);
  const maxFirst = Math.max(0, rounds.length - columns.count);
  const stride = columnWidth + columns.gap;
  const paging = useMemo(() => roundPaging(rounds.length, stride, columns.gap, width > 0 ? viewportWidth + (wide ? 0 : 32) : 0, columns.count), [rounds.length, stride, columns.gap, width, viewportWidth, wide, columns.count]);
  const grouped = useMemo(() => swissRounds(rounds), [rounds]);

  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    setWidth(element.clientWidth);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(([entry]) => setWidth(Math.round(entry?.contentRect.width ?? 0)));
    observer?.observe(element);
    return () => observer?.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (!pages.current || width <= 0) return;
    const index = Math.max(0, Math.min(rounds.length - 1, selectedRef.current));
    const first = wide ? swissStartColumn(index, columns.count, rounds.length) : index;
    settling.current = first;
    pages.current.scrollLeft = paging.offsets[Math.min(first, paging.offsets.length - 1)] ?? 0;
    if (wide) setFirstColumn(first);
  }, [width, mode, stride, rounds.length, wide, columns.count, paging.offsets]);

  useLayoutEffect(() => {
    const element = pages.current;
    if (mode !== 'diagram' || !element) return;
    const measure = () => {
      const dock = document.querySelector<HTMLElement>('[data-phone-dock]');
      const bottom = Math.min(window.innerHeight, dock?.getBoundingClientRect().top ?? window.innerHeight);
      element.style.setProperty('--swiss-panel-height', `${Math.max(0, bottom - element.getBoundingClientRect().top)}px`);
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(root.current!);
    window.addEventListener('resize', measure);
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure); };
  }, [mode, rounds, width, collapsed]);

  function chooseMode(value: RoundRobinMode) {
    setPicked(value);
    writeMode(value, SWISS_MODE_KEY);
  }
  function onScroll(event: UIEvent<HTMLDivElement>) {
    const index = Math.max(0, Math.min(rounds.length - 1, nearestPage(event.currentTarget.scrollLeft, paging.offsets)));
    if (wide) setFirstColumn(Math.min(maxFirst, index));
    const last = Math.min(rounds.length - 1, index + columns.count - 1);
    const next = wide ? selectedRef.current < index ? last : selectedRef.current > last ? index : selectedRef.current : index;
    selectedRef.current = next;
    setActive(next);
  }
  function moveColumn(direction: number) {
    const element = pages.current;
    if (!element) return;
    const first = Math.max(0, Math.min(maxFirst, firstColumn + direction));
    const last = Math.min(rounds.length - 1, first + columns.count - 1);
    const next = selectedRef.current < first ? last : selectedRef.current > last ? first : selectedRef.current;
    selectedRef.current = next;
    setActive(next);
    setFirstColumn(first);
    settling.current = first;
    const left = paging.offsets[Math.min(first, paging.offsets.length - 1)] ?? 0;
    if (typeof element.scrollTo === 'function') element.scrollTo({ left, behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
    else element.scrollLeft = left;
  }

  return <div ref={root} className={styles.chart} data-swiss-chart data-wide={wide || undefined}>
    {renderControls({ segment: <Segmented accessibilityLabel="顯示方式" value={mode}
      options={[{ value: 'diagram', label: '圖' }, { value: 'table', label: '表' }]} onChange={chooseMode} /> })}
    {mode === 'table' ? !table?.rows.length ? <Empty>排名尚未產生。</Empty> : <SwissTable table={table} followed={followed} wide={wide} /> : !rounds.length ? <Empty>賽程圖尚未產生。</Empty> : <>
      <ChartPageDots count={rounds.length} active={selected} kind="swiss" />
      <div ref={pager} className={styles.pager} data-swiss-pager data-mouse={mouse || undefined}>
      <div ref={pages} className={styles.pages} data-swiss-pages onScroll={onScroll}
        style={{ '--swiss-gap': `${columns.gap}px`, paddingRight: paging.paddingRight } as CSSProperties}
        onPointerDown={() => { settling.current = null; }} onWheel={() => { settling.current = null; }}>
        {[...new Set(paging.offsets)].map(offset => <span key={offset} className={styles.snap} style={{ left: offset }} aria-hidden="true" />)}
        {grouped.map(({ round, groups }, index) => {
          const earliest = round.matches.filter((match) => match.row.badge !== 'bye' && match.scheduledAt && /\d{2}:\d{2}/.test(match.row.time))
            .sort((a, b) => Date.parse(a.scheduledAt!) - Date.parse(b.scheduledAt!))[0];
          const { undrawn, played, total } = swissRoundProgress(round);
          const progress = undrawn ? '尚未抽籤' : `${played === total ? '已打完' : '進行中'} ${played}/${total}`;
          const showMatches = round.matches.some(({ row }) => row.badge !== 'reserved');
          return <section key={round.key} className={styles.round} data-swiss-round={round.key} data-active={selected === index || undefined}
            aria-label={round.title} style={width > 0 ? { width: columnWidth } : undefined}>
            <div className={styles.roundHead}>
              <h2>{round.title}</h2>
              {earliest && <span>{earliest.row.time.match(/\d{2}:\d{2}/)?.[0]}</span>}
              <span className={styles.roundProgress} data-swiss-progress data-swiss-undrawn={undrawn || undefined}>{progress}</span>
            </div>
            {showMatches && groups.map((group) => <section key={group.key} className={styles.card}
                aria-label={undrawn ? undefined : `${group.won} 勝 ${group.lost} 敗 · ${group.teamCount} 隊`} data-swiss-record={undrawn ? undefined : group.key}>
                {!undrawn && <div className={styles.groupHead}><span>{group.won} 勝 {group.lost} 敗</span><span>{group.teamCount} 隊</span></div>}
                {group.matches.map(({ card, crossGroup }) => <Match key={card.row.id} row={card.row} crossGroup={crossGroup} followed={followed} wide={wide}
                  scheduledTime={undrawn && card.row.badge === 'pending' && card.scheduledAt ? card.row.time : undefined} />)}
              </section>)}
          </section>;
        })}
      </div>
      {wide && <CarouselArrows kind="round" previous={firstColumn > 0} next={firstColumn < maxFirst} onPrevious={() => moveColumn(-1)} onNext={() => moveColumn(1)} />}
      </div>
    </>}
  </div>;
}
