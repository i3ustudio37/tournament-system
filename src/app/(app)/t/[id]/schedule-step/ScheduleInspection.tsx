'use client';

import Link from 'next/link';
import { Fragment, useCallback, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Badge, Button, Callout, Icon, SegmentedControl, Switch, Tooltip } from '@/ds';
import { FlowActionBar, FlowNextLink } from '@/components/FlowActionBar';
import { scheduleConflictDisplay } from '@/lib/stages/schedule-conflict-display';
import { shortDateWithWeekday } from '@/lib/divisions/board';
import type { EventDay } from '@/lib/divisions/types';
import { generateScheduleHref, type GenerateScheduleView } from '@/lib/organizer-flow';
import { scheduleCard, type ScheduleInspection, type ScheduleViewSelection } from '@/lib/stages/schedule-view-model';
import { editListSlots, type ScheduleEditModel } from '@/lib/stages/schedule-edit-model';
import { DivisionPrintButton } from '../printing/OrganizerPrintButtons';
import { dayLocalMinute } from '../schedule/model';
import type { MatchView } from '../schedule/model';
import { ScheduleViewTabs } from './ScheduleViewTabs';
import { ScheduleEdgeScroll } from './ScheduleEdgeScroll';
import panel from '../GeneratePanel.module.css';
import styles from './ScheduleInspection.module.css';
import editStyles from './ScheduleEdit.module.css';
import { ScheduleDraftNotice, ScheduleDropSlot, ScheduleEditBadges, ScheduleEditFeedback, ScheduleEditToolbar,
  ScheduleMatchControls, ScheduleRenumberNotice } from './ScheduleEditControls';
import { useScheduleEditor, type ScheduleEditor, type ScheduleEditPreview } from './useScheduleEditor';
import { useScheduleFullscreen } from './useScheduleFullscreen';

type InspectionSelection = Omit<ScheduleViewSelection, 'view'> & { view: Exclude<GenerateScheduleView, 'summary'> };
type Data = ScheduleInspection;
type Card = ReturnType<typeof scheduleCard>;
type Edit = { model: ScheduleEditModel; editor: ScheduleEditor };

const matchAnchor = (id: string) => `schedule-match-${id}`;
const badgeStyle = { lineHeight: 'var(--space-4)', border: 0 };
const daySwitcherStyle = {
  gap: 2, overflow: 'visible', '--segmented-selected-bg': 'var(--schedule-day-selected-bg, var(--n-900))',
} as const;

function ConflictBadge() {
  return <Badge tone="danger" size="sm" style={badgeStyle}><Icon name="triangle-alert" size={14} />衝突</Badge>;
}

function MatchStatus({ card }: { card: Card }) {
  return <>
    {card.conflicted && <ConflictBadge />}
    {card.state && <Tooltip content={card.state}>
      <span className={styles.status} data-status={card.status} aria-label={card.state} role="img" tabIndex={0}>
        <Icon name={card.status === 'playing' ? 'play' : 'circle-check'} size={14} />
      </span>
    </Tooltip>}
  </>;
}

function MatchCard({ match, showDivision, edit, ghost = false, compact = false, firstRow = false }: {
  match: MatchView; showDivision: boolean; edit?: Edit; ghost?: boolean; compact?: boolean; firstRow?: boolean;
}) {
  const card = scheduleCard(match, showDivision);
  const meta = edit?.model.byId[match.id];
  const editor = edit?.editor;
  const interactive = editor?.editing && meta;
  const article = <article id={ghost ? undefined : matchAnchor(match.id)} className={styles.matchCard} data-conflict={card.conflicted || undefined}
    data-editing={interactive ? true : undefined} data-dragging={editor?.dragging === match.id || undefined}
    data-edit-badges={!compact && (meta?.adjusted || meta?.locked) || undefined}
    tabIndex={interactive || (compact && !ghost) ? 0 : card.conflicted && !ghost ? -1 : undefined}
    {...(interactive && editor && { ...editor.dragProps(meta), ...editor.matchDrop(meta) })}>
    {interactive && meta.movable && <Icon name="grip-vertical" className={editStyles.grip} size={14} />}
    <div className={styles.cardTop}>
      {card.number && <strong className={styles.cardNumber}>{card.number}</strong>}
      {!compact && <>
        {showDivision && <span className={styles.cardDivision} title={match.divisionName ?? undefined}>{match.divisionName}</span>}
        <MatchStatus card={card} />
      </>}
    </div>
    {!compact && <span className={styles.cardRound} title={card.round}>{card.round}</span>}
    <div className={styles.cardTeam}><span title={card.teamA}>{card.teamA}</span>{!compact && card.scoreA !== null && <b>{card.scoreA}</b>}</div>
    <div className={styles.cardTeam}><span title={card.teamB}>{card.teamB}</span>{!compact && card.scoreB !== null && <b>{card.scoreB}</b>}</div>
    {!compact && meta && (meta.locked || meta.adjusted) &&
      <div className={editStyles.cardBadges}><ScheduleEditBadges match={meta} /></div>}
    {interactive && editor && <ScheduleMatchControls match={meta} editor={editor} />}
  </article>;
  if (!compact || ghost) return article;
  return <Tooltip className={styles.compactCard} style={{ display: 'block' }} placement={firstRow ? 'bottom' : 'top'}
    disabled={Boolean(editor?.dragging)} bubbleStyle={{ left: 0, transform: 'none', maxWidth: '100%' }}
    content={<>{match.divisionName && <span>{match.divisionName}</span>}<span>{card.round}</span></>}>
    {article}
  </Tooltip>;
}

function TableGrid({ rows, courts, showDivision, edit, dayId, compact }: {
  rows: Data['tableByDay'][number]['slots']; courts: Data['courts']; showDivision: boolean;
  edit?: Edit; dayId?: string; compact: boolean;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const dragMatch = edit?.editor.previewDrag
    ? rows.flatMap(row => row.cells.flat()).find(match => match.id === edit.editor.dragging) : undefined;
  return <div className={styles.tableFrame}>
    <div ref={scrollRef} className={styles.tableScroll} data-editing={edit?.editor.editing || undefined}
      data-compact={compact || undefined} tabIndex={0} role="region" aria-label="賽程表">
      <table className={styles.table} style={{ minWidth: (edit?.editor.editing ? 34 : 56) + 124 * courts.length }}>
        <colgroup><col className={styles.timeColumn} />{courts.map(court => <col key={court.id} />)}</colgroup>
        <thead><tr><th scope="col" aria-label="時間" />{courts.map(court => <th scope="col" key={court.id}>
          {court.name || `場地 ${court.courtNo}`}
        </th>)}</tr></thead>
        <tbody>{rows.map((row, rowIndex) => <tr key={row.minute}>
          <th scope="row" aria-label={row.estimated ? `約 ${row.clock}` : row.clock} className={styles.tableClock}>
            {row.estimated && <span>約</span>}<b>{row.clock.slice(0, 2)}</b><span>{row.clock.slice(3)}</span>
          </th>
          {row.cells.map((matches, index) => <td key={courts[index].id} className={styles.tableCell}>
            {matches.length > 0 ? matches.map(match => <MatchCard key={match.id} match={match} showDivision={showDivision}
              edit={edit} compact={compact} firstRow={rowIndex === 0} />)
              : edit?.editor.editing && dayId ? row.occupiedCourts.includes(courts[index].courtNo)
                ? <span className={styles.occupiedCell}>已占用</span>
                : <ScheduleDropSlot {...edit} ghost={dragMatch && <MatchCard match={dragMatch} showDivision={showDivision} ghost compact={compact} />}
                  position={{ dayId, courtNo: courts[index].courtNo, minute: dayLocalMinute(row.minute) }} />
              : <span className={styles.emptyCell} />}
          </td>)}
        </tr>)}</tbody>
      </table>
    </div>
    <ScheduleEdgeScroll scrollRef={scrollRef} active={Boolean(edit?.editor.editing && edit.editor.dragging && !edit.editor.previewDrag)} />
  </div>;
}

function ScheduleRow({ match, edit, ghost = false }: {
  match: MatchView; edit?: Edit; ghost?: boolean;
}) {
  const card = scheduleCard(match, false);
  const meta = edit?.model.byId[match.id];
  const editor = edit?.editor;
  const interactive = editor?.editing && meta;
  return <div id={ghost ? undefined : matchAnchor(match.id)} className={styles.matchRow} data-conflict={card.conflicted || undefined}
    data-editing={interactive ? true : undefined} data-dragging={editor?.dragging === match.id || undefined} data-locked={meta?.locked || undefined}
    tabIndex={interactive ? 0 : card.conflicted && !ghost ? -1 : undefined}
    {...(interactive && editor && { ...editor.dragProps(meta), ...editor.matchDrop(meta) })}>
    {interactive && <span className={editStyles.rowGrip}>{meta.movable && <Icon name="grip-vertical" size={14} />}</span>}
    <span className={styles.courtBox} aria-label={match.court === null ? '場地待定' : `場地 ${match.court}`}>{match.court ?? '—'}</span>
    <span className={styles.rowNumber}>{card.number}</span>
    <span className={styles.rowContext}>
      <span>{match.divisionName}</span>
      <span>{card.round}</span>
    </span>
    <span className={styles.rowTeams}>
      <span>{card.teamA}</span><span>{card.teamB}</span>
    </span>
    <span className={styles.rowStatus}>
      {card.state && <span data-status={card.status}>{card.state}</span>}
      {(card.scoreA !== null || card.scoreB !== null) && <strong>{card.scoreA ?? '—'} : {card.scoreB ?? '—'}</strong>}
      {card.conflicted && <ConflictBadge />}
      {meta && <ScheduleEditBadges match={meta} />}
      {interactive && editor && <ScheduleMatchControls match={meta} editor={editor} list />}
    </span>
  </div>;
}

function ScheduleRows({ matches, edit }: {
  matches: readonly MatchView[]; edit?: Edit;
}) {
  return matches.map(match => <ScheduleRow key={match.id} match={match} edit={edit} />);
}

function ScheduleList({ days, edit, divisionId, scrollRef, onVisibleDay, fullscreen }: {
  days: Data['list']; edit?: Edit; divisionId: string | null; scrollRef: RefObject<HTMLDivElement | null>;
  onVisibleDay: (dayId: string | null) => void; fullscreen: boolean;
}) {
  const dragMatch = edit?.editor.previewDrag ? days.flatMap(day => day.groups.flatMap(group =>
    group.kind === 'matches' ? group.matches : [])).find(match => match.id === edit.editor.dragging) : undefined;
  return <div ref={scrollRef} className={styles.list} data-day-navigation={((edit || fullscreen) && days.length > 1) || undefined}
    tabIndex={0} role="region" aria-label="賽程列表" onScroll={event => {
      const list = event.currentTarget;
      const line = list.getBoundingClientRect().top + list.clientTop + 1;
      const sections = [...list.children] as HTMLElement[];
      const visible = sections.findLast(section => section.getBoundingClientRect().top <= line) ?? sections[0];
      onVisibleDay(visible?.dataset.dayId || null);
    }}>
    {days.map(day => <section key={day.key} data-day-id={day.key === 'unplaced' ? '' : day.key}>
      <h3 className={styles.listDay}>{day.label}<small>{day.count} 場</small></h3>
      {day.groups.map(group => group.kind === 'break' ? <div key={group.key} className={styles.breakRow}>
        <span>{group.label} {group.clock}</span>
      </div> : <Fragment key={group.key}>
        {group.clock && <div className={styles.listTime}>{group.estimated ? `約 ${group.clock}` : group.clock}</div>}
        {edit?.editor.editing && group.minute !== null
          ? editListSlots(group.matches, { resources: edit.model.resources, divisionId,
            dayId: day.key, minute: dayLocalMinute(group.minute) }, group.occupiedCourts).map(({ match, courtNo, occupied }) =>
            match ? <ScheduleRow key={match.id} match={match} edit={edit} />
              : courtNo === null ? null : occupied
                ? <div key={courtNo} className={styles.occupiedRow}>
                  <span className={styles.courtBox} aria-label={`場地 ${courtNo}`}>{courtNo}</span><span>已占用</span>
                </div>
                : <ScheduleDropSlot key={courtNo} {...edit} list
                ghost={dragMatch && <ScheduleRow match={dragMatch} ghost />} position={{
                dayId: day.key, courtNo, minute: dayLocalMinute(group.minute!),
              }} />)
          : <ScheduleRows matches={group.matches} edit={edit} />}
      </Fragment>)}
    </section>)}
  </div>;
}

function ScheduleFullscreenToolbar({ name, count, fullscreen, editing, children }: {
  name: string; count: number; fullscreen: boolean; editing: boolean; children: ReactNode;
}) {
  return <header className={styles.toolbar} data-fullscreen={fullscreen || undefined} data-editing={editing || undefined}>
    {fullscreen && <div className={styles.fullscreenHeading}><h2>{name}</h2><span>{count} 場</span></div>}
    {children}
  </header>;
}

export function ScheduleInspection({ tournamentId, name, count, query, days, data: liveData, draftData, draftVersion = 0, draftCount = 0,
  draftNumberChanges = 0, chart, print, regenerate, regenerateDivision, generated, empty, mapHref, footer, feedback,
  editModel, editRevision = 0, editDisabled, isPublished, editPreview }: {
  tournamentId: string;
  name: string;
  count: number;
  query: InspectionSelection;
  days: readonly Pick<EventDay, 'id' | 'date' | 'dayOrder'>[];
  data?: Data;
  draftData?: Data;
  draftVersion?: number;
  draftCount?: number;
  draftNumberChanges?: number;
  chart?: ReactNode;
  print?: ReactNode;
  regenerate?: ReactNode;
  regenerateDivision?: ReactNode;
  generated?: boolean;
  footer?: { status: string; href: string; label: string };
  feedback?: ReactNode;
  empty: string;
  mapHref?: (href: string) => string;
  editModel?: ScheduleEditModel;
  editRevision?: number;
  editDisabled?: boolean;
  isPublished?: boolean;
  editPreview?: ScheduleEditPreview;
}) {
  const { view, stage, stageOptions, selection, listDayOrder } = query;
  const [compactPreferred, setCompactPreferred] = useState(false);
  const sectionRef = useRef<HTMLElement>(null);
  const { active: fullscreen, supported: supportsFullscreen, toggle: toggleFullscreen } = useScheduleFullscreen(sectionRef);
  const compact = fullscreen && view === 'table' && compactPreferred;
  const { divisionOrder, dayIndex, dayOrder } = selection;
  const all = divisionOrder === null;
  const mode = isPublished ? 'draft' : 'live';
  const editor = useScheduleEditor(tournamentId, isPublished ? draftVersion : editRevision,
    editModel, editDisabled, editPreview, mode, draftCount);
  const data = isPublished && editor.editing ? draftData ?? liveData : liveData;
  const edit = editModel && view !== 'bracket' && data?.hasMatches ? { model: editModel, editor } : undefined;
  const matchEdit = isPublished && !editor.editing ? undefined : edit;
  const [listDayId, setListDayId] = useState<string | null | undefined>(undefined);
  const listScroll = useRef<HTMLDivElement>(null);
  const enteringListAt = useRef<string | null>(null);
  const tableDayId = dayIndex === null ? '' : days[dayIndex]?.id ?? '';
  const routeListDayId = days.find(day => day.dayOrder === listDayOrder)?.id;
  const dayId = view === 'list' && listDayId !== undefined
    ? days.find(day => day.id === listDayId)?.id ?? '' : tableDayId;
  const scrollListTo = useCallback((id: string) => {
    const list = listScroll.current;
    const section = list && [...list.children].find(element => (element as HTMLElement).dataset.dayId === id);
    if (!list || !section) return;
    list.scrollTop += section.getBoundingClientRect().top - list.getBoundingClientRect().top - list.clientTop;
    setListDayId(id);
  }, []);
  const hasList = view === 'list' && data?.hasMatches;
  useLayoutEffect(() => {
    if (!hasList) return;
    const initial = routeListDayId ?? enteringListAt.current ?? tableDayId;
    enteringListAt.current = null;
    scrollListTo(initial);
  }, [hasList, tournamentId, query.divisionId, routeListDayId, tableDayId, scrollListTo]);
  const href = (target: GenerateScheduleView, selector?: { stage?: number; day?: number }) => {
    const url = generateScheduleHref(tournamentId, divisionOrder, target, selector);
    return mapHref?.(url) ?? url;
  };
  const table = data && dayIndex !== null ? data.tableByDay[dayIndex] : undefined;
  const unplaced = view === 'table' ? [...(table?.unplaced ?? []), ...(data?.unplaced ?? [])] : [];
  const { count: conflictCount, first, target } = scheduleConflictDisplay(data?.conflicts ?? [],
    (data?.list ?? []).map(day => ({
      dayOrder: days.find(entry => entry.id === day.key)?.dayOrder ?? null,
      matches: day.groups.flatMap(group => group.kind === 'matches' ? group.matches : []),
    })));
  const targetAnchor = target ? matchAnchor(target.id) : null;
  const targetHref = view === 'table' && target?.dayOrder && target.dayOrder !== dayOrder
    ? href('table', { day: target.dayOrder }) : '';
  const printLabel = view === 'bracket' ? '列印對戰圖' : '列印賽程表';

  return <>
    <section ref={sectionRef} className={`${panel.panel} ${styles.inspection} no-print`} data-fullscreen={fullscreen || undefined} aria-label="賽程">
      {!fullscreen && <header className={panel.pageHeading}>
        <h2>{name}</h2><span className={panel.pageCount}>{count} 場</span>
        <ScheduleViewTabs tournamentId={tournamentId} selected={all ? null : { divisionOrder }} view={view} mapHref={mapHref} />
        <span className={panel.spacer} />
        {conflictCount > 0 ? <Badge tone="danger" size="md">{conflictCount} 個衝突</Badge> : generated &&
          <Badge tone="success" size="md"><Icon name="check" size={14} />完成</Badge>}
      </header>}
      {!fullscreen && feedback}
      {!fullscreen && first && <Callout tone="danger" role="alert" icon="triangle-alert" iconSize={16} inlineAction
        title={`${conflictCount} 個衝突：${first.message}`}
        action={targetAnchor && <Link href={`${targetHref}#${targetAnchor}`} className={styles.calloutLink}
          onClick={(event) => {
            const match = document.getElementById(targetAnchor);
            if (!match) return;
            event.preventDefault();
            match.focus({ preventScroll: true });
            match.scrollIntoView({ block: 'center', inline: 'nearest' });
          }}>查看<Icon name="chevron-right" size={14} /></Link>} />}
      {isPublished && edit && <ScheduleDraftNotice editor={editor} />}
      {!fullscreen && edit && (!isPublished || editor.editing) && <ScheduleRenumberNotice {...edit} />}
      <ScheduleFullscreenToolbar name={name} count={count} fullscreen={fullscreen} editing={editor.editing}>
        {view === 'bracket' ? <SegmentedControl className={styles.switcher} role="group" aria-label="階段" tone="ink" size="sm"
          staticIndicator style={{ gap: 2 }} value={stage?.id} options={stageOptions.map(option => ({
            value: option.id, label: `階段 ${option.stageOrder} ${option.name}`, href: href('bracket', { stage: option.stageOrder }),
          }))} /> : <>
          <SegmentedControl as="nav" className={styles.viewTabs} aria-label="賽程表顯示方式"
            size="sm" tone="ink" staticIndicator value={view} options={[
              { value: 'table', href: href('table', edit || fullscreen ? { day: days.find(day => day.id === dayId)?.dayOrder } : undefined),
                label: <><Icon name="table-2" size={14} />表格</> },
              { value: 'list', href: href('list'), props: { onClick: event => {
                if (view !== 'table' || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                enteringListAt.current = tableDayId;
              } },
                label: <><Icon name="list" size={14} />列表</> },
            ]} />
          {(view === 'table' || fullscreen || Boolean(edit && editor.editing)) && days.length > 0 &&
            <SegmentedControl className={`${styles.switcher} ${styles.daySwitcher}`} role="group" aria-label="比賽日" tone="ink" size="sm"
              staticIndicator style={daySwitcherStyle} value={dayId} onChange={scrollListTo}
              options={days.map(day => {
                const canDrop = editor.editing && editor.canDropOnDay(day.id);
                return {
                  value: day.id, href: view === 'table' ? href('table', { day: day.dayOrder }) : undefined,
                  label: <>{shortDateWithWeekday(day.date)}
                    {canDrop && view === 'table' && <span className={editStyles.dateHint}>拖到這裡換到 {day.date.slice(5).replace('-', '/')}</span>}</>,
                  props: editor.editing ? { ...editor.dateDrop(day.id), className: editStyles.dropDay,
                    ...{ 'data-day-switch': canDrop || undefined } } : undefined,
                };
              })} />}
        </>}
        {edit && <ScheduleEditToolbar {...edit} dayId={dayId} divisionId={query.divisionId} revision={editor.revision} preview={editPreview} />}
        {fullscreen && view === 'table' && <label className={styles.compactSwitch}>
          <Switch size="sm" checked={compactPreferred} onChange={setCompactPreferred} />緊湊
        </label>}
        <div className={styles.toolbarActions} data-align-end={(fullscreen || !edit) || undefined}>
          {!fullscreen && print && <div className={styles.toolbarPrint}>
            <DivisionPrintButton key={`${view}:${query.divisionId}`} tournamentId={tournamentId}
              kind={view === 'bracket' ? 'bracket' : 'schedule'} divisionId={query.divisionId}
              variant="secondary" size="sm" iconSize={14} aria-label={printLabel}>列印</DivisionPrintButton>
          </div>}
          {supportsFullscreen && (fullscreen || (view !== 'bracket' && data?.hasMatches)) &&
            <Button type="button" variant="secondary" size="sm" iconLeft={fullscreen ? 'minimize' : 'maximize'} iconSize={14}
              title={fullscreen ? '結束全螢幕（Esc）' : '全螢幕檢視賽程表'} onClick={toggleFullscreen}>
              {fullscreen ? '結束全螢幕' : '全螢幕'}
            </Button>}
        </div>
        {!fullscreen && regenerate}
      </ScheduleFullscreenToolbar>
      {edit && <ScheduleEditFeedback {...edit} draftNumberChanges={draftNumberChanges} />}
      {view === 'bracket' ? (chart ? <div className={styles.chart} data-organizer-schedule-chart>{chart}</div> : <p className={styles.empty}>{empty}</p>)
        : data?.hasMatches ? <>
          {view === 'list' && <ScheduleList days={data.list} edit={matchEdit} divisionId={query.divisionId}
            scrollRef={listScroll} onVisibleDay={setListDayId} fullscreen={fullscreen} />}
          {view === 'table' && table && <TableGrid rows={table.slots} courts={data.courts} showDivision={all}
            dayId={dayId} edit={matchEdit} compact={compact} />}
          {(unplaced.length > 0 || data.byes.length > 0) && <div className={styles.extraMatches}>
            <ScheduleRows matches={unplaced} edit={matchEdit} />
            {data.byes.length > 0 && <section className={styles.byes}>
              <h3>輪空 · {data.byes.length} 場</h3>
              <p>輪空不佔用場地，也沒有開賽時間。</p>
              <ul>{data.byes.map(match => <li key={match.id}>
                <span>{[all ? match.divisionName : null, match.fullLabel].filter(Boolean).join(' · ')}</span>
                <b>{match.byeLine}</b>
              </li>)}</ul>
            </section>}
          </div>}
        </> : <p className={styles.empty}>{empty}</p>}
      {!fullscreen && footer && <FlowActionBar label="賽程操作" status={conflictCount > 0 ? `已產生 · ${conflictCount} 個衝突` : footer.status}
        actions={<>{regenerateDivision}<FlowNextLink href={footer.href} label={footer.label} truncateLabel /></>} />}
    </section>
    {print}
  </>;
}
