/** Pure organizer navigation derived from a persisted tournament snapshot. */

import {
  divisionStagesPath,
  divisionStandingsPath,
  divisionTeamsPath,
} from '@/lib/divisions/routing';
import { isPlaceholderDivisionName } from '@/lib/divisions/placeholder';
import type { ScheduleRailRow } from '@/lib/stages/schedule-rail';
import type { StageFormat } from '@/lib/engine';
import { generateScheduleHref, type GenerateScheduleView } from '@/lib/stages/schedule-step-href';

export { generateScheduleHref, type GenerateScheduleView } from '@/lib/stages/schedule-step-href';

export type OrganizerStepKey = 'resources' | 'divisions' | 'teams' | 'stages' | 'generate' | 'publish';

export type OrganizerFlowDrawState = 'none' | 'drawn' | 'stale' | 'not-needed';

export interface OrganizerFlowDaySummary {
  date: string;
  startMinute: number;
  endMinute: number;
  breaks: readonly { startMinute: number; durationMinutes: number; label?: string }[];
}

export interface OrganizerFlowDivision {
  id: string;
  divisionOrder: number;
  name: string;
  teamCount: number;
  stageCount: number;
  matchCount: number;
  completedMatchCount: number;
  resourcesReady?: boolean;
  /** Optional explicit DIV3 completion override; defaults to resourcesReady && non-placeholder name. */
  divisionReady?: boolean;
  scheduleGenerated?: boolean;
  stageSummary?: string | null;
  printStages?: readonly { name: string; format: StageFormat }[];
  drawState?: OrganizerFlowDrawState;
  missingItems?: readonly string[];
  scheduleSummary?: string | null;
  estimatedMatchCount?: number | null;
  fitOk?: boolean | null;
  generateRail?: ScheduleRailRow;
  /** Optional S07 roster confirmation state; omitted when unreadable or in legacy callers. */
  rosterConfirmed?: boolean;
}

export interface OrganizerFlowSnapshot {
  tournamentId: string;
  isPublic: boolean;
  /** Optional for backwards compatibility; when omitted, basic info counts as complete. */
  hasTournamentName?: boolean;
  /** Optional S07 read-health flag; false keeps the teams step incomplete without affecting other steps. */
  rosterConfirmationReadable?: boolean;
  eventDayCount: number;
  courtCount: number;
  matchCount: number;
  completedMatchCount: number;
  divisions: readonly OrganizerFlowDivision[];
  days?: readonly OrganizerFlowDaySummary[];
  generateRail?: ScheduleRailRow;
}

export interface OrganizerDivisionChoice {
  divisionId: string;
  divisionOrder: number;
  label: string;
  href: string;
}

export interface OrganizerFlowStep {
  key: OrganizerStepKey;
  label: string;
  href: string | null;
  completed: boolean;
  available: boolean;
  blockedReason: string | null;
  status: string;
  divisionChoices: readonly OrganizerDivisionChoice[];
  doneCount?: number;
  totalCount?: number;
  countUnit?: string;
}

export type OrganizerStepLineKind = 'solid' | 'dashed' | 'pending';
export type OrganizerStepDotKind = 'done' | 'partial' | 'pending' | 'blocked';
export type OrganizerRailScope = 'teams' | 'stages' | 'generate' | 'schedule' | 'bracket' | 'standings';

type DivisionStepKey = 'teams' | 'stages';

const LABELS: Readonly<Record<OrganizerStepKey, string>> = {
  resources: '賽事設定',
  divisions: '組別',
  teams: '隊伍',
  stages: '賽制',
  generate: '賽程',
  publish: '發布',
};

const NO_DIVISIONS_BLOCKED = '請先新增組別，才能繼續此步驟。';

function divisionHref(key: DivisionStepKey, tournamentId: string, divisionId: string): string {
  return key === 'teams'
    ? divisionTeamsPath(tournamentId, divisionId)
    : divisionStagesPath(tournamentId, divisionId);
}

export function isDivisionScheduleDone(division: OrganizerFlowDivision): boolean {
  return division.scheduleGenerated ?? division.matchCount > 0;
}

/** A nested division route wins; a `d` query is a trusted one-based order only after lookup. */
export function resolveOrganizerDivision(
  pathname: string,
  queryDivisionOrder: string | null,
  divisions: readonly Pick<OrganizerFlowDivision, 'id' | 'divisionOrder'>[],
): string | null {
  const pathMatch = pathname.match(/\/d\/([^/?#]+)(?:\/|$)/);

  if (pathMatch !== null) {
    let divisionId: string;
    try {
      divisionId = decodeURIComponent(pathMatch[1]);
    } catch {
      return null;
    }
    return divisions.some((division) => division.id === divisionId) ? divisionId : null;
  }

  if (queryDivisionOrder === null || !/^[1-9]\d*$/.test(queryDivisionOrder)) return null;
  const divisionOrder = Number(queryDivisionOrder);
  if (!Number.isSafeInteger(divisionOrder)) return null;
  return divisions.find((division) => division.divisionOrder === divisionOrder)?.id ?? null;
}

/** Null means no supplied division; an unknown supplied ID never enters a generated URL. */
export function buildOrganizerFlow(
  snapshot: OrganizerFlowSnapshot,
  currentDivisionId: string | null,
): OrganizerFlowStep[] {
  const sortedDivisions = [...snapshot.divisions].sort((a, b) => a.divisionOrder - b.divisionOrder);
  const firstDivision = sortedDivisions[0] ?? null;
  const selectedDivision = currentDivisionId === null
    ? firstDivision
    : sortedDivisions.find((division) => division.id === currentDivisionId) ?? null;
  const hasDivisions = sortedDivisions.length > 0;
  const totalDivisions = sortedDivisions.length;
  const allocationReady = hasDivisions && sortedDivisions.every(
    (division) =>
      division.divisionReady
      ?? (division.resourcesReady === true && !isPlaceholderDivisionName(division.name)),
  );
  const invalidDivision = currentDivisionId !== null && selectedDivision === null && hasDivisions;
  const overview = `/t/${snapshot.tournamentId}`;

  const fixedStep = (
    key: Exclude<OrganizerStepKey, DivisionStepKey>,
    href: string | null,
    completed: boolean,
    status: string,
    blockedReason: string | null = null,
    counts?: { doneCount: number; totalCount: number },
  ): OrganizerFlowStep => ({
    key,
    label: LABELS[key],
    href,
    completed,
    available: href !== null,
    blockedReason,
    status,
    divisionChoices: [],
    ...counts,
  });

  const divisionStep = (key: DivisionStepKey): OrganizerFlowStep => {
    const unreadableTeams = key === 'teams' && snapshot.rosterConfirmationReadable === false;
    const doneCount = unreadableTeams
      ? 0
      : sortedDivisions.filter((division) =>
          key === 'teams'
            ? (division.rosterConfirmed !== undefined ? division.rosterConfirmed === true : division.teamCount > 0)
            : division.stageCount > 0,
        ).length;
    const completed = hasDivisions && !unreadableTeams && doneCount === totalDivisions;

    return {
      key,
      label: LABELS[key],
      href: !hasDivisions || selectedDivision === null
        ? null
        : divisionHref(key, snapshot.tournamentId, selectedDivision.id),
      completed,
      available: hasDivisions && selectedDivision !== null,
      blockedReason: !hasDivisions
        ? NO_DIVISIONS_BLOCKED
        : invalidDivision ? '請選擇有效的組別。' : null,
      status: !hasDivisions
        ? '尚未新增組別'
        : completed ? '已完成' : `${doneCount}／${totalDivisions} 組`,
      divisionChoices: sortedDivisions.map((division) => ({
        divisionId: division.id,
        divisionOrder: division.divisionOrder,
        label: `${division.name} · ${division.teamCount} 隊`,
        href: divisionHref(key, snapshot.tournamentId, division.id),
      })),
      doneCount,
      totalCount: totalDivisions,
    };
  };

  const hasBasicInfo = snapshot.hasTournamentName ?? true;
  const resourcesDoneCount = (hasBasicInfo ? 1 : 0)
    + (snapshot.eventDayCount > 0 ? 1 : 0)
    + (snapshot.courtCount > 0 ? 1 : 0);
  const resourcesTotalCount = 3;
  const resourcesDone = resourcesDoneCount === resourcesTotalCount;
  const scheduledDivisionCount = sortedDivisions.filter(isDivisionScheduleDone).length;
  const scheduleDone = hasDivisions && scheduledDivisionCount === totalDivisions;

  return [
    {
      ...fixedStep(
        'resources',
        `${overview}?step=resources`,
        resourcesDone,
        resourcesDone ? '已完成' : `${resourcesDoneCount}／${resourcesTotalCount} 項`,
        null,
        { doneCount: resourcesDoneCount, totalCount: resourcesTotalCount },
      ),
      countUnit: '項',
    },
    fixedStep(
      'divisions',
      `${overview}?step=divisions`,
      allocationReady,
      allocationReady ? '已完成' : '未開始',
    ),
    divisionStep('teams'),
    divisionStep('stages'),
    fixedStep(
      'generate',
      hasDivisions ? `${overview}?step=generate` : null,
      scheduleDone,
      !hasDivisions ? '尚未新增組別' : scheduleDone ? '已完成' : `${scheduledDivisionCount}／${totalDivisions} 組`,
      hasDivisions ? null : NO_DIVISIONS_BLOCKED,
      { doneCount: scheduledDivisionCount, totalCount: totalDivisions },
    ),
    fixedStep(
      'publish',
      hasDivisions ? `${overview}/publish` : null,
      snapshot.isPublic,
      !hasDivisions ? '尚未新增組別' : snapshot.isPublic ? '已發布' : '未開始',
      hasDivisions ? null : NO_DIVISIONS_BLOCKED,
    ),
  ];
}

/** Connector line state entering step `index` (`index >= 1`). */
export function stepLineKind(
  steps: readonly OrganizerFlowStep[],
  index: number,
  currentStepKey: OrganizerStepKey | null,
): OrganizerStepLineKind {
  if (index <= 0) return 'pending';
  if (steps[index - 1]?.completed) return 'solid';
  const currentIndex = currentStepKey === null
    ? -1
    : steps.findIndex((step) => step.key === currentStepKey);
  if (currentIndex !== -1 && index <= currentIndex) return 'dashed';
  return 'pending';
}

/** Visual state of the 24px step indicator dot. */
export function stepDotKind(
  step: OrganizerFlowStep,
  index: number,
  steps: readonly OrganizerFlowStep[],
  currentStepKey: OrganizerStepKey | null,
): OrganizerStepDotKind {
  if (step.href === null) return 'blocked';
  if (step.completed) return 'done';
  if (step.totalCount !== undefined && step.totalCount > 0 && step.doneCount !== undefined) {
    const currentIndex = currentStepKey === null
      ? -1
      : steps.findIndex((entry) => entry.key === currentStepKey);
    if (step.doneCount > 0 || step.key === currentStepKey || (currentIndex !== -1 && index < currentIndex)) {
      return 'partial';
    }
  }
  return 'pending';
}

/**
 * Owner subpages share their parent setup step (A4):
 * - 競賽規程 (/rules) -> 賽事設定 (resources)
 * - 賽制摘要 (/summary) -> 賽制 (stages)
 * - 賽程表 (/schedule) / 對戰圖 (/bracket) -> 賽程 (generate)
 * - 公開頁預覽 (/public) / 排名 (/standings) -> 發布 (publish)
 */
export function activeOrganizerStep(pathname: string, hash: string, queryStep?: string | null): OrganizerStepKey | null {
  if (/\/rules(?:\/|$)/.test(pathname)) return 'resources';
  if (/\/(?:publish|public)(?:\/|$)/.test(pathname)) return 'publish';
  if (/\/d\/[^/?#]+\/standings(?:\/|$)/.test(pathname) || /\/standings(?:\/|$)/.test(pathname)) return 'publish';
  if (/\/d\/[^/?#]+\/teams(?:\/|$)/.test(pathname) || /\/teams(?:\/|$)/.test(pathname)) return 'teams';
  if (/\/d\/[^/?#]+\/stages(?:\/|$)/.test(pathname) || /\/summary(?:\/|$)/.test(pathname)) return 'stages';
  if (/\/(?:schedule|bracket)(?:\/|$)/.test(pathname)) return 'generate';

  if (queryStep === 'divisions' || queryStep === 'generate' || queryStep === 'resources') return queryStep;
  const anchor = hash.startsWith('#') ? hash.slice(1) : hash;
  if (anchor === 'publish') return 'publish';
  if (anchor === 'divisions') return 'divisions';
  if (anchor === 'event-days' || anchor === 'courts') return 'resources';
  return 'resources';
}

/** Only legacy hashes on the canonical overview path are migrated. */
export function legacyOrganizerHref(pathname: string, hash: string, tournamentId: string): string | null {
  if (pathname !== `/t/${tournamentId}`) return null;
  if (hash === '#event-days' || hash === '#courts') return `${pathname}?step=resources`;
  if (hash === '#divisions') return `${pathname}?step=divisions`;
  if (hash === '#publish') return `${pathname}/publish`;
  return null;
}

/** Identifies which page uses the left division list rail, or `null` when absent. */
export function organizerRailScope(
  pathname: string,
  tournamentId: string,
  queryStep?: string | null,
): OrganizerRailScope | null {
  if (/\/d\/[^/?#]+\/teams(?:\/|$)/.test(pathname)) return 'teams';
  if (/\/d\/[^/?#]+\/stages(?:\/|$)/.test(pathname)) return 'stages';
  if (/\/d\/[^/?#]+\/bracket(?:\/|$)/.test(pathname)) return 'bracket';
  if (/\/d\/[^/?#]+\/standings(?:\/|$)/.test(pathname)) return 'standings';
  if (/\/schedule(?:\/|$)/.test(pathname)) return 'schedule';
  if (pathname === `/t/${tournamentId}` && queryStep === 'generate') return 'generate';
  return null;
}

/** Collapsed division label: at most 3 characters (450/505/STEP2). */
export function collapseDivisionLabel(name: string): string {
  return Array.from(name.trim()).slice(0, 3).join('');
}

export interface DivisionStepNextTarget {
  href: string;
  label: string;
  isLastDivision: boolean;
  incompleteHint: { href: string; label: string } | null;
}

/**
 * Sequential division navigation for 隊伍 & 賽制 (C2, 457):
 * advances division by division in `divisionOrder`, and on the last division
 * advances to the next step while surfacing an incomplete-division hint if any
 * division still has missing setup.
 */
export function nextStepForDivisionStep(
  stepKey: DivisionStepKey,
  tournamentId: string,
  divisions: readonly OrganizerFlowDivision[],
  currentDivisionId: string,
  options?: { rosterConfirmationReadable?: boolean },
): DivisionStepNextTarget | null {
  const sorted = [...divisions].sort((a, b) => a.divisionOrder - b.divisionOrder);
  const currentIndex = sorted.findIndex((division) => division.id === currentDivisionId);
  if (currentIndex === -1) return null;

  if (currentIndex < sorted.length - 1) {
    const next = sorted[currentIndex + 1];
    return {
      href: divisionHref(stepKey, tournamentId, next.id),
      label: next.name,
      isLastDivision: false,
      incompleteHint: null,
    };
  }

  const nextHref = stepKey === 'teams'
    ? divisionStagesPath(tournamentId, sorted[0].id)
    : `/t/${tournamentId}?step=generate`;
  const nextLabel = stepKey === 'teams' ? LABELS.stages : LABELS.generate;

  const firstIncomplete = sorted.find((division) => {
    if (stepKey !== 'teams') return division.stageCount === 0;
    if (division.id === currentDivisionId) return false;
    if (division.teamCount === 0) return true;
    if (options?.rosterConfirmationReadable === false) return false;
    return division.rosterConfirmed === false;
  });
  const incompleteHint = firstIncomplete === undefined
    ? null
    : {
        href: divisionHref(stepKey, tournamentId, firstIncomplete.id),
        label: stepKey === 'teams'
          ? (firstIncomplete.teamCount === 0
              ? `${firstIncomplete.name}尚無隊伍`
              : `${firstIncomplete.name}名單未確認`)
          : `${firstIncomplete.name}尚未設定賽制`,
      };

  return {
    href: nextHref,
    label: nextLabel,
    isLastDivision: true,
    incompleteHint,
  };
}

export function scheduleViewKind(value: unknown, hasDivision: boolean): GenerateScheduleView {
  if (value === 'table' || value === 'list' || (value === 'bracket' && hasDivision)) return value;
  return 'summary';
}

export function scheduleRailTooltip(name: string, row: Pick<ScheduleRailRow, 'count' | 'range' | 'status'>) {
  return [name, `${row.count} 場`, row.range, row.status] as const;
}

export function usesScheduleRailMemory(scope: OrganizerRailScope | null, view: GenerateScheduleView): boolean {
  return scope === 'schedule' || scope === 'bracket' || (scope === 'generate' && view !== 'summary');
}

export function organizerRailCollapsed(memory: OrganizerFlowMemory, isScheduleOrBracket: boolean, narrow: boolean): boolean {
  return isScheduleOrBracket && narrow ? memory.narrowScheduleCollapsed ?? true : memory.collapsed ?? false;
}

/** Link target for a division item inside the left rail. */
export function divisionRailItemHref(
  scope: OrganizerRailScope,
  tournamentId: string,
  division: Pick<OrganizerFlowDivision, 'id' | 'divisionOrder'>,
  view?: GenerateScheduleView,
): string {
  switch (scope) {
    case 'teams':
      return divisionTeamsPath(tournamentId, division.id);
    case 'stages':
      return divisionStagesPath(tournamentId, division.id);
    case 'bracket':
      return generateScheduleHref(tournamentId, division.divisionOrder, 'bracket');
    case 'standings':
      return divisionStandingsPath(tournamentId, division.id);
    case 'generate':
      return generateScheduleHref(tournamentId, division.divisionOrder, view);
    case 'schedule':
      return generateScheduleHref(tournamentId, division.divisionOrder, 'table');
  }
}

export function nextScheduleDivision(
  tournamentId: string,
  divisions: readonly (Pick<OrganizerFlowDivision, 'id' | 'divisionOrder' | 'name'> & { generated: boolean })[],
  currentId: string,
): DivisionStepNextTarget | null {
  const ordered = [...divisions].sort((a, b) => a.divisionOrder - b.divisionOrder);
  const index = ordered.findIndex(division => division.id === currentId);
  if (index < 0) return null;
  const next = ordered[index + 1];
  if (next) return {
    href: divisionRailItemHref('generate', tournamentId, next), label: next.name,
    isLastDivision: false, incompleteHint: null,
  };
  const incomplete = ordered.slice(0, index).find(division => !division.generated);
  return {
    href: `/t/${tournamentId}/publish`, label: LABELS.publish, isLastDivision: true,
    incompleteHint: incomplete ? {
      href: divisionRailItemHref('generate', tournamentId, incomplete),
      label: `${incomplete.name}尚未產生`,
    } : null,
  };
}

export interface OrganizerFlowMemory {
  collapsed?: boolean;
  narrowScheduleCollapsed?: boolean;
  divisionId?: string;
}

export function organizerMemoryKey(tournamentId: string): string {
  return `organizer-v2:flow:${tournamentId}`;
}

export function readOrganizerFlowMemory(
  storage: Pick<Storage, 'getItem'> | null | undefined,
  tournamentId: string,
): OrganizerFlowMemory {
  if (!storage) return {};
  try {
    const raw = storage.getItem(organizerMemoryKey(tournamentId));
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return {};
    const record = parsed as Record<string, unknown>;
    return {
      ...(typeof record.collapsed === 'boolean' ? { collapsed: record.collapsed } : {}),
      ...(typeof record.narrowScheduleCollapsed === 'boolean'
        ? { narrowScheduleCollapsed: record.narrowScheduleCollapsed }
        : {}),
      ...(typeof record.divisionId === 'string' ? { divisionId: record.divisionId } : {}),
    };
  } catch {
    return {};
  }
}

export function writeOrganizerFlowMemory(
  storage: Pick<Storage, 'getItem' | 'setItem'> | null | undefined,
  tournamentId: string,
  patch: OrganizerFlowMemory,
): void {
  if (!storage) return;
  try {
    const prev = readOrganizerFlowMemory(storage, tournamentId);
    const next: OrganizerFlowMemory = { ...prev, ...patch };
    storage.setItem(organizerMemoryKey(tournamentId), JSON.stringify(next));
  } catch {
    // Ignore storage quota or restricted-context failures.
  }
}
