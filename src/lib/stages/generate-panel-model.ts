/**
 * Pure view helpers for `GeneratePanel`: tab labels, overview rows, the bottom
 * bar's state and the wording of the advice. Kept out of the component so the
 * rules can be tested without rendering.
 */

import { formatClockMinute } from '@/lib/clock-text';
import { buildGenerationScopeLines, buildRegenerateImpactLines } from '@/lib/confirm-impact';
import { shortDate } from '@/lib/divisions/board';
import { generateScheduleHref, nextScheduleDivision, type GenerateScheduleView } from '@/lib/organizer-flow';
import { publishedSettingsPolicy } from '@/lib/published-settings';

import {
  estimateRange,
  formatTimePoint,
  type DivisionReadiness,
  type GenerateReadinessView,
} from './generate-readiness';
import {
  generateBarModel,
  listDivisionNames,
  resolveBatchTargets,
  resolveSingleDivisionTarget,
  type BatchMode,
  type GenerateBarAction,
  type GenerateBarKind,
} from './generation-status';
import type { DivisionScheduleSummary } from './generate';
import type { AdviceItem, AdviceKind, AdviceLink } from './schedule-advice';
import type { ScheduleEditModel } from './schedule-edit-model';
import { pointText, scheduleRange, type ScheduleDivision, type ScheduleOverview } from './schedule-overview';
import { scheduleDivisionRail } from './schedule-rail';

export const OVERVIEW_TAB = 'overview';

export interface PanelTab {
  value: string;
  label: string;
  icon?: string;
}

/** 總覽 n/N, then one tab per division marked ✓ (ready, fits) or ⚠. */
export function panelTabs(readiness: GenerateReadinessView): PanelTab[] {
  return [
    { value: OVERVIEW_TAB, label: `總覽 ${readiness.readyCount}/${readiness.total}` },
    ...readiness.divisions.map((division) => ({
      value: division.id,
      label: division.name,
      icon: divisionIsClear(division) ? 'circle-check' : 'triangle-alert',
    })),
  ];
}

/** Ready, and the trial found it fits. */
export function divisionIsClear(division: DivisionReadiness): boolean {
  return division.ready && division.fit.state === 'fits' && generationWarning(division) === null;
}

/**
 * Why a division is marked yellow although it may look fine: some stages have no
 * matches (partly generated), or it was generated and its setup checks stopped
 * passing. `null` when there is nothing to flag.
 */
export function generationWarning(division: DivisionReadiness): string | null {
  const { generation } = division;
  if (generation.partial) {
    return generation.firstMissingStageNo === undefined
      ? '有些階段沒有賽程，需要重新產生這個組別'
      : `第 ${generation.firstMissingStageNo} 階段起沒有賽程，需要重新產生這個組別`;
  }
  if (generation.checksFailed) return missingSummary(division) ?? `${division.name}的檢查沒有通過`;
  return null;
}

/** 08:00–16:40 (with the date on multi-day events): the stored matches' real span. */
export function actualRange(summary: DivisionScheduleSummary, dates: readonly string[]): string | null {
  if (summary.start === null || summary.end === null) return null;
  return `${formatTimePoint(summary.start, dates)}–${formatTimePoint(summary.end, dates)}`;
}

/** 已有 N 場賽程（08:00–16:40）, shown above a generated division's checklist. */
export function generatedLine(division: DivisionReadiness, dates: readonly string[]): string | null {
  if (division.generation.state !== 'generated' || division.fit.state !== 'fits') return null;
  const { summary } = division.fit;
  const range = actualRange(summary, dates);
  return `已有 ${summary.matchCount} 場賽程${range === null ? '' : `（${range}）`}`;
}

/** Which tab to open when `value` is not a tab any more (a division was deleted). */
export function activeTab(readiness: GenerateReadinessView, value: string): string {
  return value === OVERVIEW_TAB || readiness.divisions.some((division) => division.id === value)
    ? value
    : OVERVIEW_TAB;
}

export interface OverviewRow {
  id: string;
  name: string;
  clear: boolean;
  summary: string;
  time: string;
  tone: 'ok' | 'warn' | 'wait';
  /** Why the row is yellow (partly generated, checks failing); `null` when nothing to flag. */
  note: string | null;
}

export function overviewRow(division: DivisionReadiness, dates: readonly string[]): OverviewRow {
  const base = [
    `${division.teamCount} 隊`,
    `${division.stageCount} 個階段`,
  ];
  const courts = `${division.courtNos.length} 面場地`;
  const note = generationWarning(division);
  const common = { id: division.id, name: division.name, note };

  if (division.fit.state === 'fits' && division.generation.state === 'generated') {
    const { summary } = division.fit;
    const range = actualRange(summary, dates);
    return {
      ...common,
      clear: note === null,
      summary: [...base, `${summary.matchCount} 場`, courts].join(' · '),
      time: [range, '已產生'].filter((part): part is string => part !== null).join(' · '),
      tone: note === null ? 'ok' : 'warn',
    };
  }
  if (division.fit.state === 'fits') {
    const { summary } = division.fit;
    const range = estimateRange(summary, dates);
    const slack = summary.end === null || division.fit.closingMinute === null
      ? null
      : division.fit.closingMinute - summary.end.minute;
    return {
      ...common,
      clear: note === null,
      summary: [...base, `${summary.matchCount} 場`, courts].join(' · '),
      time: [range, slack === null ? null : slack > 0 ? '時間足夠' : '剛好排滿']
        .filter((part): part is string => part !== null).join(' · '),
      tone: note === null ? 'ok' : 'warn',
    };
  }
  if (division.fit.state === 'unplaced') {
    return {
      ...common,
      clear: false,
      summary: [...base, courts].join(' · '),
      time: `${division.fit.unplaced} 場排不進比賽時間`,
      tone: 'warn',
    };
  }
  return {
    ...common,
    clear: false,
    summary: [...base, courts].join(' · '),
    time: division.fit.state === 'error' ? division.fit.message : '尚未就緒，無法試排',
    tone: division.fit.state === 'error' || note !== null ? 'warn' : 'wait',
  };
}

/** 女子組尚缺：隊伍（0 隊）、賽制（0 個階段） */
export function missingSummary(division: DivisionReadiness): string | null {
  const parts = division.checks.filter((check) => check.key !== 'time' && check.state !== 'ok').map((check) => {
    switch (check.key) {
      case 'teams': return `隊伍（${division.teamCount} 隊）`;
      case 'stages': return division.stageCount > 0 ? '賽制（設定有問題）' : `賽制（${division.stageCount} 個階段）`;
      case 'days': return '比賽日（尚未分配）';
      default: return '場地（尚未分配）';
    }
  });
  return parts.length === 0 ? null : `${division.name}尚缺：${parts.join('、')}`;
}

/** How many checks are not passing (the time check counts when it is a warning). */
export function openCheckCount(division: DivisionReadiness): number {
  return division.checks.filter((check) => check.state !== 'ok' && !(check.key === 'time' && check.state === 'wait')).length;
}

// ---------------------------------------------------------------------------
// The bottom bar for batches (plan §5, §6.2)
// ---------------------------------------------------------------------------

/** A running or finished match blocks every generation; the page says so instead of a button. */
export function isResultsBlocked(reason: string | null): boolean {
  return reason !== null && /比分|計分|進行中|正在進行/.test(reason);
}

export interface PanelBarButton {
  label: string;
  action: GenerateBarAction | null;
  disabled: boolean;
  variant: 'primary' | 'secondary';
  icon: string;
}

export interface PanelBar {
  kind: GenerateBarKind;
  status: string;
  tone: 'saved' | 'pending';
  primary: PanelBarButton;
  secondary: PanelBarButton | null;
}

export interface PanelBarInput {
  readiness: GenerateReadinessView;
  isPublished: boolean;
  /** Any match exists (saved earlier, or generated just now). */
  hasMatches: boolean;
  matchCount: number | null;
  pending: boolean;
  blockedReason: string | null;
}

const FIRST_TIME_KINDS: readonly GenerateBarKind[] = ['generate_all', 'generate_ready'];

export function panelBar(input: PanelBarInput): PanelBar {
  const model = generateBarModel(input.readiness.divisions, input.isPublished);
  const blocked = !input.isPublished && isResultsBlocked(input.blockedReason);
  const freeze = input.isPublished || input.pending || blocked;
  const button = (
    source: { label: string; action: GenerateBarAction | null; disabled: boolean },
    variant: 'primary' | 'secondary',
  ): PanelBarButton => ({
    label: source.label,
    action: source.action,
    disabled: source.disabled || (freeze && source.action?.type !== 'fix_unready'),
    variant,
    icon: source.action?.type === 'fix_unready' ? 'arrow-right'
      : FIRST_TIME_KINDS.includes(model.kind) ? 'calendar-plus' : 'refresh-cw',
  });

  let status = model.text;
  let tone: 'saved' | 'pending' = model.kind === 'published' ? 'saved' : 'pending';
  if (blocked) {
    status = input.blockedReason;
  } else if (status === null) {
    tone = 'saved';
    status = model.kind === 'generate_all'
      ? '所有組別都準備好了，可以產生整場賽程。'
      : input.matchCount === null ? '賽程已產生' : `賽程已產生 · 共 ${input.matchCount} 場`;
  }

  const emphasis = model.kind === 'regenerate' ? 'secondary' : 'primary';
  return {
    kind: model.kind,
    status: status ?? '',
    tone,
    primary: button(model.primary, emphasis),
    secondary: model.secondary === null ? null : button(model.secondary, 'secondary'),
  };
}

export interface GenerateConfirm {
  level: 1 | 2;
  title: string;
  body: string;
  impacts: string[];
  checkLabel?: string;
  confirmLabel: string;
}

/**
 * What to ask before a batch is written; `null` when nothing is lost (the first
 * generation, with no matches at all).
 */
export function generateConfirm(
  mode: BatchMode,
  input: {
    readiness: GenerateReadinessView;
    hasMatches: boolean;
    label: string;
    adjustedMatchCount?: number;
    lockedMatchCount?: number;
  },
): GenerateConfirm | null {
  if (!input.hasMatches) return null;
  if (mode === 'all') {
    const lines = buildRegenerateImpactLines({
      baseImpacts: ['已排好的組別也會重排，場次編號會重編', '尚未準備好的組別不受影響'],
      adjustedMatchCount: input.adjustedMatchCount,
      lockedMatchCount: input.lockedMatchCount,
    });
    return {
      level: lines.level,
      title: input.label,
      body: '已排好的組別也會重排。',
      impacts: lines.impacts,
      ...(lines.checkLabel ? { checkLabel: lines.checkLabel } : {}),
      confirmLabel: input.label,
    };
  }
  const generated = input.readiness.divisions.some((division) => division.generation.state === 'generated');
  if (generated) {
    return {
      level: 1,
      title: input.label,
      body: '補進空檔不會移動已排好的組別。',
      impacts: [
        '已排好的組別時間與場地不變',
        '所有未開始場次的場次號會依時間重新編號，之前列印的賽程表需要重印',
      ],
      confirmLabel: '補進空檔',
    };
  }
  // 未就緒但部分產生的組別不在這次目標裡，它的場次會被當成保留場次一起改號。
  const keepsOthers = input.readiness.divisions.some(
    (division) => division.generation.state === 'unready' && division.generation.partial,
  );
  const lines = buildRegenerateImpactLines({
    baseImpacts: [
      '這個組別已有的場次會清除重排（有比分的場次保留）',
      ...(keepsOthers
        ? ['未就緒組別已有的場次時間與場地不變，但所有未開始場次的場次號會依時間重新編號']
        : []),
    ],
    adjustedMatchCount: input.adjustedMatchCount,
    lockedMatchCount: input.lockedMatchCount,
  });
  return {
    level: lines.level,
    title: input.label,
    body: '只要有階段尚未產生賽程，那一組會整個重新產生。',
    impacts: lines.impacts,
    ...(lines.checkLabel ? { checkLabel: lines.checkLabel } : {}),
    confirmLabel: '重新產生',
  };
}

// ---------------------------------------------------------------------------
// Advice wording
// ---------------------------------------------------------------------------

export const ADVICE_LINK_LABEL: Record<AdviceLink, string> = {
  resources: '修改比賽日與場地 →',
  'division-allocation': '修改組別分配 →',
  stages: '前往賽制設定 →',
};

/** Kinds whose link goes to the 場地/比賽日 step rather than the division board. */
export function adviceLinkLabel(item: Pick<AdviceItem, 'kind' | 'link'>): string {
  const kind: AdviceKind = item.kind;
  if (kind === 'extend_end') return '修改比賽日 →';
  if (kind === 'add_day') return '修改比賽日 →';
  if (kind === 'add_courts') return '修改場地 →';
  return ADVICE_LINK_LABEL[item.link];
}

/** 預計 10/11 11:50 結束, or 仍有 8 場排不進 for the greyed-out row. */
export function adviceResult(item: AdviceItem, multiDay: boolean): string {
  if (!item.feasible) return `仍有 ${item.stillUnplaced ?? 0} 場排不進`;
  const end = item.predictedEnd;
  if (end === null) return '';
  const clock = formatClockMinute(end.minute);
  return `預計 ${multiDay || end.dayIndex > 0 ? `${shortDate(end.date)} ${clock}` : clock} 結束`;
}

export const COURT_SHARING_ID = 'schedule-policy';
export const FIRST_GENERATED_HINT = '先產生的組別會先佔用時段';
export const FIT_HELP = '看原因與調整方式';
export const SHARING_SEQUENCE = { alternate: [1, 2, 3, 1, 2, 3], sequential: [1, 1, 1, 2, 2, 3] } as const;

export type ScheduleCommand = { mode: BatchMode } | { divisionId: string };

export interface ScheduleButton {
  label: string;
  command: ScheduleCommand;
  disabled: boolean;
  regenerate: boolean;
}

export function schedulePanelModel(overview: ScheduleOverview, tournamentId: string, selectedId: string | null,
  options: { isPublished: boolean; busy?: boolean; blockedReason?: string | null },
) {
  const { divisions, days } = overview;
  const generated = divisions.filter(division => division.generation.state === 'generated');
  const selected = divisions.find(division => division.id === selectedId);
  const isGenerated = selected?.generation.state === 'generated';
  const failed = divisions.filter(division => division.fit === 'unplaced');
  const pending = divisions.filter(division => division.generation.state === 'ready');
  const frozen = publishedSettingsPolicy('generate', options.isPublished).generateDisabled
    || options.busy === true || isResultsBlocked(options.blockedReason ?? null);
  const targets = resolveBatchTargets('all', divisions);
  const rowButton = (division: ScheduleDivision, includeName: boolean): ScheduleButton => {
    const regenerate = division.generation.state === 'generated';
    return {
      label: `${regenerate ? '重新產生' : '產生'}${includeName ? division.name : ''}`,
      disabled: frozen || !resolveSingleDivisionTarget(division.id, divisions).ok,
      command: { divisionId: division.id }, regenerate,
    };
  };
  return {
    selected, isGenerated, failed,
    allFit: divisions.length > 0 && divisions.every(division => division.fit === 'fits'),
    latest: overview.latestEnd ? `最晚 ${pointText(overview.latestEnd, days)} 結束` : null,
    rowButtons: divisions.map(division => rowButton(division, false)),
    rowStatuses: divisions.map(division => {
      const display = scheduleDivisionRail(division, days);
      return division.fit === 'unplaced' ? display.status : display.done
        ? ['已產生', display.range].filter(Boolean).join(' · ') : '尚未產生';
    }),
    primary: selected ? !isGenerated ? rowButton(selected, true) : null : {
      label: '產生全部', command: { mode: 'ready' } as const, disabled: frozen || pending.length === 0, regenerate: false,
    },
    regenerate: selected ? isGenerated ? rowButton(selected, true) : null : generated.length > 0 ? {
      label: '全部重新產生', command: { mode: 'all' } as const, disabled: frozen || !targets.ok, regenerate: true,
    } : null,
    next: isGenerated && selected ? nextScheduleDivision(tournamentId, divisions.map(division => ({
      ...division, generated: division.generation.state === 'generated',
    })), selected.id) : null,
    footer: selected ? isGenerated ? `已產生 · ${selected.matchCount} 場` : FIRST_GENERATED_HINT
      : failed.length > 0 ? `${listDivisionNames(failed.map(division => division.name))} 會排不完`
      : generated.length > 0 && pending.length > 0
        ? `${listDivisionNames(generated.map(division => division.name))} 已產生 · 會產生 ${listDivisionNames(pending.map(division => division.name))}`
      : generated.length === divisions.length && generated.length > 0 ? `已產生 · ${overview.matchCount} 場` : '尚未產生',
  };
}

export function scheduleViewLinks(tournamentId: string, selected: Pick<ScheduleDivision, 'divisionOrder'> | null,
  current: GenerateScheduleView = 'summary',
) {
  const order = selected?.divisionOrder ?? null;
  const items = [{ view: 'summary', label: '摘要' }, { view: 'table', label: '賽程表' }] as const;
  return [...items, ...(selected ? [{ view: 'bracket', label: '對戰圖' } as const] : [])].map(({ view, label }) => ({
    href: generateScheduleHref(tournamentId, order, view),
    label,
    active: view === current || (view === 'table' && current === 'list'),
  }));
}

export function scheduleRegenerateConfirm(overview: ScheduleOverview, command: ScheduleCommand, counts: {
  adjustedMatchCount: number; lockedMatchCount: number;
}, rescheduledMatchCount?: number): GenerateConfirm {
  const division = 'divisionId' in command ? overview.divisions.find(entry => entry.id === command.divisionId) : undefined;
  const matchCount = division?.matchCount ?? overview.matchCount;
  const title = division ? `重新產生${division.name}` : '全部重新產生';
  const impacts = buildRegenerateImpactLines({ ...counts, baseImpacts: [division
    ? `${division.name}的場次號會重新編，已列印的賽程表要重印。`
    : '場次號會依新的時間重新編，已列印的賽程表要重印。'] });
  return {
    ...impacts, title, body: '', confirmLabel: division ? '重新產生' : title,
    impacts: [`${rescheduledMatchCount ?? Math.max(0, matchCount - counts.lockedMatchCount)} 場會重新排`, ...impacts.impacts],
  };
}

export function scheduleGenerationConfirm(
  overview: ScheduleOverview, command: ScheduleCommand, editMatches: ScheduleEditModel['byId'] | undefined,
): GenerateConfirm | string | null {
  const target = 'divisionId' in command
    ? resolveSingleDivisionTarget(command.divisionId, overview.divisions)
    : resolveBatchTargets(command.mode, overview.divisions);
  if (!target.ok) return target.error;

  const targetIds = new Set(target.targetDivisionIds);
  const divisions = overview.divisions.filter(division => targetIds.has(division.id));
  const matches = divisions.flatMap(division => overview.storedMatches?.[division.id] ?? []);
  if (matches.length === 0) return null;
  if (!editMatches) return '無法讀取場次的調整與鎖定狀態。請重新整理後再產生。';

  let lockedMatchCount = 0;
  let adjustedMatchCount = 0;
  let rescheduledMatchCount = 0;
  for (const match of matches) {
    const edit = editMatches[match.id];
    if (edit?.locked) {
      lockedMatchCount++;
    } else if (!match.scored) {
      if (edit?.adjusted) adjustedMatchCount++;
      if (match.placed) rescheduledMatchCount++;
    }
  }

  const counts = { adjustedMatchCount, lockedMatchCount };
  if (!divisions.some(division => division.generation.partial)) {
    return scheduleRegenerateConfirm(overview, command, counts, rescheduledMatchCount);
  }
  const division = 'divisionId' in command ? divisions[0] : undefined;
  const confirmLabel = 'mode' in command ? command.mode === 'all' ? '全部重新產生' : '產生全部' : '產生';
  return {
    ...buildRegenerateImpactLines({
      ...counts, baseImpacts: buildGenerationScopeLines({
        divisionNames: divisions.map(({ name }) => name), storedMatchCount: matches.length, rescheduledMatchCount,
      }),
    }),
    title: division ? `產生${division.name}賽程` : confirmLabel, body: '', confirmLabel,
  };
}

export function scheduleGenerationSuccess(
  divisions: readonly Pick<ScheduleDivision, 'id' | 'name'>[],
  generatedDivisionIds: readonly string[],
  matchCount: number,
): string {
  const generated = new Set(generatedDivisionIds);
  const names = divisions.filter(division => generated.has(division.id)).map(division => division.name);
  const subject = names.length > 1 ? ` ${listDivisionNames(names)}` : names[0] ?? '賽程';
  return `已產生${subject}，共 ${matchCount} 場`;
}

export function scheduleAdviceLines(tournamentId: string, division: ScheduleDivision, items: readonly AdviceItem[],
  isAll: boolean,
) {
  const base = `/t/${tournamentId}`;
  return [...items.map(item => ({
    title: item.title, why: item.why, kind: item.kind,
    label: adviceLinkLabel(item),
    href: item.link === 'resources' ? `${base}?step=resources`
      : `${base}?step=${item.link === 'stages' ? 'stages' : 'divisions'}&d=${division.divisionOrder}`,
  })), {
    title: '修改共用場地排法', why: null, kind: 'court-sharing' as const, label: '↓ 這一頁下方',
    href: isAll ? `#${COURT_SHARING_ID}` : `${base}?step=generate#${COURT_SHARING_ID}`,
  }];
}

export function scheduleStageLines(division: ScheduleDivision, days: ScheduleOverview['days']) {
  return division.stages.map(stage => {
    const range = scheduleRange(stage.start, stage.end, days);
    const courts = stage.courts;
    const consecutive = courts.every((court, index) => index === 0 || court === courts[index - 1] + 1);
    return {
      ...stage,
      range: range && division.generation.state !== 'generated' ? `約 ${range}` : range,
      courtText: courts.length === 0 ? null : `場地 ${consecutive && courts.length > 1 ? `${courts[0]}–${courts.at(-1)}` : courts.join('、')}`,
    };
  });
}
