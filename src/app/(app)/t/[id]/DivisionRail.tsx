'use client';

import type { ReactNode } from 'react';
import { useSearchParams } from 'next/navigation';
import { Icon, IconButton, ListItem, Tooltip } from '@/ds';
import {
  collapseDivisionLabel,
  divisionRailItemHref,
  generateScheduleHref,
  scheduleViewKind,
  scheduleRailTooltip,
  isDivisionScheduleDone,
  type GenerateScheduleView,
  type OrganizerFlowDivision,
  type OrganizerFlowSnapshot,
  type OrganizerRailScope,
} from '@/lib/organizer-flow';
import styles from './OrganizerFlowShell.module.css';
import scheduleStyles from './GeneratePanel.module.css';

interface DivisionRowDisplay {
  done: boolean;
  countNumber: string;
  countUnit: string;
  metaText: string;
  metaTone: 'ok' | 'warn' | 'time' | 'muted';
  tooltipDetail: ReactNode;
}

function divisionRowDisplay(
  scope: OrganizerRailScope,
  division: OrganizerFlowDivision,
  rosterConfirmationReadable?: boolean,
): DivisionRowDisplay {
  if (scope === 'generate' && division.generateRail) {
    const { done, count, status, tone } = division.generateRail;
    const [name, countText, range, statusText] = scheduleRailTooltip(division.name, division.generateRail);
    return {
      done, countNumber: String(count), countUnit: '場', metaText: status, metaTone: tone,
      tooltipDetail: <>
        <b>{name}</b>
        <span className={styles.tooltipNum}>{countText}</span>
        {range && <span className={styles.tooltipNum}>{range}</span>}
        <span>{statusText}</span>
      </>,
    };
  }
  if (scope === 'teams') {
    if (division.rosterConfirmed !== undefined) {
      const confirmed = division.rosterConfirmed === true;
      const metaText = division.teamCount === 0
        ? '尚無隊伍'
        : confirmed
          ? '已確認'
          : '名單未確認';
      return {
        done: confirmed,
        countNumber: String(division.teamCount),
        countUnit: '隊',
        metaText,
        metaTone: confirmed ? 'ok' : 'muted',
        tooltipDetail: (
          <>
            <b>{division.name}</b>
            <span className={styles.tooltipNum}>{division.teamCount} 隊</span>
            <span>{metaText}</span>
          </>
        ),
      };
    }

    if (rosterConfirmationReadable === false) {
      const metaText = division.teamCount > 0 ? `${division.teamCount} 隊` : '尚無隊伍';
      return {
        done: false,
        countNumber: String(division.teamCount),
        countUnit: '隊',
        metaText,
        metaTone: 'muted',
        tooltipDetail: (
          <>
            <b>{division.name}</b>
            <span className={styles.tooltipNum}>{division.teamCount} 隊</span>
            <span>{metaText}</span>
          </>
        ),
      };
    }

    const done = division.teamCount > 0;
    const metaText = done ? '已完成' : '尚無隊伍';
    return {
      done,
      countNumber: String(division.teamCount),
      countUnit: '隊',
      metaText,
      metaTone: done ? 'ok' : 'muted',
      tooltipDetail: (
        <>
          <b>{division.name}</b>
          <span className={styles.tooltipNum}>{division.teamCount} 隊</span>
          <span>{metaText}</span>
        </>
      ),
    };
  }

  if (scope === 'stages') {
    const done = division.stageCount > 0;
    const metaText = done
      ? (division.stageSummary ?? '已完成')
      : '尚未設定賽制';
    return {
      done,
      countNumber: done ? String(division.stageCount) : '',
      countUnit: done ? '階段' : '',
      metaText,
      metaTone: done ? 'ok' : 'muted',
      tooltipDetail: (
        <>
          <b>{division.name}</b>
          {done && <span className={styles.tooltipNum}>{division.stageCount} 階段</span>}
          <span>{metaText}</span>
        </>
      ),
    };
  }

  if (scope === 'standings') {
    const generated = isDivisionScheduleDone(division);
    const completed = generated && division.matchCount > 0 && division.completedMatchCount === division.matchCount;
    const metaText = !generated
      ? '尚未產生'
      : completed
        ? '已完成'
        : `${division.completedMatchCount}／${division.matchCount} 場`;
    return {
      done: generated,
      countNumber: generated ? String(division.matchCount) : String(division.teamCount),
      countUnit: generated ? '場' : '隊',
      metaText,
      metaTone: generated ? 'ok' : 'muted',
      tooltipDetail: (
        <>
          <b>{division.name}</b>
          <span className={styles.tooltipNum}>
            {generated ? `${division.matchCount} 場` : `${division.teamCount} 隊`}
          </span>
          <span>{metaText}</span>
        </>
      ),
    };
  }

  // generate / schedule / bracket
  const generated = isDivisionScheduleDone(division);
  const countVal = generated
    ? division.matchCount
    : division.estimatedMatchCount ?? (division.matchCount > 0 ? division.matchCount : null);
  const missingReady = division.resourcesReady === false || division.teamCount === 0 || division.stageCount === 0;
  const metaText = generated
    ? (division.fitOk === false ? '排不進 · 已產生' : '已產生')
    : missingReady
      ? (division.missingItems?.[0] ?? '缺比賽日或場地')
      : division.fitOk === false
        ? '排不進 · 尚未產生'
        : '尚未產生';
  const metaTone: DivisionRowDisplay['metaTone'] = generated
    ? (division.fitOk === false ? 'warn' : 'ok')
    : (missingReady || division.fitOk === false ? 'warn' : 'muted');

  return {
    done: generated,
    countNumber: countVal === null ? '' : String(countVal),
    countUnit: countVal === null ? '' : '場',
    metaText,
    metaTone,
    tooltipDetail: (
      <>
        <b>{division.name}</b>
        {countVal !== null && <span className={styles.tooltipNum}>{countVal} 場</span>}
        {division.scheduleSummary && (
          <span className={styles.tooltipNum}>{division.scheduleSummary}</span>
        )}
        <span>{metaText}</span>
      </>
    ),
  };
}

function RailItem({
  href,
  current,
  collapsed,
  tooltip,
  onSelect,
  children,
}: {
  href: string;
  current: boolean;
  collapsed: boolean;
  tooltip: ReactNode;
  onSelect?: () => void;
  children: ReactNode;
}) {
  const link = (
    <ListItem
      href={href}
      selected={current}
      customLayout
      className={`${styles.railRow}${current ? ` ${styles.railRowSelected}` : ''}`}
      aria-current={current ? 'page' : undefined}
      onClick={onSelect}
    >
      {children}
    </ListItem>
  );

  if (!collapsed) return link;

  return (
    <Tooltip placement="right" content={tooltip} style={{ display: 'flex', justifyContent: 'center', width: '100%' }}>
      {link}
    </Tooltip>
  );
}

export function DivisionRail({
  scope,
  snapshot,
  currentDivisionId,
  collapsed,
  onToggleCollapse,
  onSelectDivision,
  mapGenerateHref,
  generateView,
  scheduleConflicts,
}: {
  scope: OrganizerRailScope;
  snapshot: OrganizerFlowSnapshot;
  currentDivisionId: string | null;
  collapsed: boolean;
  onToggleCollapse: () => void;
  onSelectDivision?: (divisionId: string | null) => void;
  mapGenerateHref?: (href: string) => string;
  generateView?: GenerateScheduleView;
  scheduleConflicts?: { total: number; byDivision: Readonly<Record<string, number>> };
}) {
  const views = useSearchParams()?.getAll('view') ?? [];
  const view = scope === 'generate' ? generateView ?? scheduleViewKind(views.length === 1 ? views[0] : null, currentDivisionId !== null) : 'summary';
  const generateHref = (href: string) => scope === 'generate' && mapGenerateHref ? mapGenerateHref(href) : href;
  const sorted = [...snapshot.divisions].sort((a, b) => a.divisionOrder - b.divisionOrder);
  const showAllItem = scope === 'generate' || scope === 'schedule';
  const allSelected = showAllItem && currentDivisionId === null;
  const allScheduled = sorted.length > 0 && sorted.every(isDivisionScheduleDone);
  const someScheduled = sorted.some(isDivisionScheduleDone);
  const generateAll = scope === 'generate' ? snapshot.generateRail : undefined;
  const conflictCounts = scope === 'generate' && (view === 'table' || view === 'list') ? scheduleConflicts : undefined;
  const allConflicts = conflictCounts?.total ?? 0;
  const totalMatches = generateAll?.count ?? sorted.reduce(
    (sum, division) => sum + (isDivisionScheduleDone(division) ? division.matchCount : (division.estimatedMatchCount ?? 0)),
    0,
  );
  const allMeta = allConflicts > 0 ? `已產生 · ${allConflicts} 個衝突`
    : generateAll?.status ?? (allScheduled ? '已產生' : someScheduled ? '部分已產生' : '尚未產生');

  return (
    <nav
      className={`${styles.divisionRail}${collapsed ? ` ${styles.divisionRailCollapsed}` : ''}${scope === 'generate' ? ` ${scheduleStyles.generateRail}` : ''}`}
      data-collapsed={collapsed ? 'true' : undefined}
      aria-label="組別"
    >
      <div className={styles.railHeader}>
        <IconButton
          type="button"
          className={styles.railToggle}
          style={{ padding: 0 }}
          size="sm"
          icon={collapsed ? 'panel-left-open' : 'panel-left-close'}
          aria-label={collapsed ? '展開組別清單' : '收合組別清單'}
          aria-expanded={!collapsed}
          onClick={onToggleCollapse}
        />
      </div>

      {showAllItem && (
        <>
          <RailItem
            href={generateHref(generateScheduleHref(snapshot.tournamentId, null, view))}
            current={allSelected}
            collapsed={collapsed}
            onSelect={() => onSelectDivision?.(null)}
            tooltip={
              <>
                <b>全部組別</b>
                {totalMatches > 0 && <span className={styles.tooltipNum}>{totalMatches} 場</span>}
                <span>{allMeta}</span>
              </>
            }
          >
            {collapsed ? (
              <span className={styles.railAllIcon} aria-hidden="true">
                <Icon name="layers" size={20} />
              </span>
            ) : (
              <span
                className={`${styles.dot} ${allScheduled ? styles.dotDone : styles.dotPending}`}
                aria-hidden="true"
              >
                {generateAll?.tone === 'warn' && allConflicts === 0 ? <Icon name="triangle-alert" size={14} className={styles.fitWarning} />
                  : allScheduled ? <Icon name="check" size={14} strokeWidth={2} /> : null}
              </span>
            )}
            <span className={styles.railName}>
              {collapsed ? '全部' : '全部組別'}
            </span>
            <span className={styles.railCount}>
              {totalMatches > 0 ? totalMatches : '—'}
              {totalMatches > 0 && <small>場</small>}
            </span>
            <span className={`${styles.railMeta}${allConflicts > 0 ? ` ${styles.railMetaConflict}`
              : generateAll?.tone === 'warn' ? ` ${styles.railMetaWarn}`
              : generateAll?.tone === 'ok' || allScheduled ? ` ${styles.railMetaOk}` : ''}`}>
              {allMeta}
            </span>
          </RailItem>
          <div className={styles.railSeparator} aria-hidden="true" />
        </>
      )}

      {sorted.map((division) => {
        const display = divisionRowDisplay(scope, division, snapshot.rosterConfirmationReadable);
        const conflicts = conflictCounts?.byDivision[division.id] ?? 0;
        const current = division.id === currentDivisionId;
        const href = generateHref(divisionRailItemHref(scope, snapshot.tournamentId, division, view));
        const range = scope === 'generate' && division.generateRail ? division.generateRail.range
          : scope === 'generate' || scope === 'schedule' || scope === 'bracket' ? division.scheduleSummary : null;

        return (
          <RailItem
            key={division.id}
            href={href}
            current={current}
            collapsed={collapsed}
            onSelect={() => onSelectDivision?.(division.id)}
            tooltip={conflicts > 0 ? <>{display.tooltipDetail}<span>{conflicts} 個衝突</span></> : display.tooltipDetail}
          >
            <span
              className={`${styles.dot} ${display.done ? styles.dotDone : styles.dotPending}`}
              aria-hidden="true"
            >
              {scope === 'generate' && division.generateRail?.tone === 'warn' && conflicts === 0
                ? <Icon name="triangle-alert" size={14} className={styles.fitWarning} />
                : display.done ? <Icon name="check" size={14} strokeWidth={2} /> : null}
            </span>
            <span className={styles.railName}>
              {collapsed ? collapseDivisionLabel(division.name) : division.name}
            </span>
            <span className={styles.railCount}>
              {display.countNumber}
              {display.countUnit && <small>{display.countUnit}</small>}
            </span>
            {range && (
              <span className={`${styles.railMeta} ${styles.railMetaTime}`}>
                {range}
              </span>
            )}
            <span
              className={`${styles.railMeta}${
                conflicts > 0
                  ? ` ${styles.railMetaConflict}`
                  : display.metaTone === 'ok'
                  ? ` ${styles.railMetaOk}`
                  : display.metaTone === 'warn'
                    ? ` ${styles.railMetaWarn}`
                    : ''
              }`}
            >
              {conflicts > 0 ? `${conflicts} 個衝突` : display.metaText}
            </span>
          </RailItem>
        );
      })}
    </nav>
  );
}
