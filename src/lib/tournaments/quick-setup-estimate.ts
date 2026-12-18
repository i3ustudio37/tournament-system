import type { CourtSharing } from '@/lib/engine';
import type { Division } from '@/lib/divisions/types';
import type { DivisionGenerationInput, GenerationSuccess, TimePoint } from '@/lib/stages/generate';
import { calendarDateFromTimestamp } from '@/lib/stages/mapping';
import { describeAvailability } from '@/lib/stages/schedule-advice';
import { eventMinute, playMinutes } from '@/lib/stages/schedule';
import { buildStagePlanPreview } from '@/lib/stages/stage-plan';
import { createStageTemplateDraft } from '@/lib/stages/templates';
import { trialSchedule } from '@/lib/stages/trial';
import type { EventResources } from '@/lib/stages/types';
import { COURT_SHARING_MODES } from './court-sharing';
import type { QuickSetupDraft } from './quick-setup';

// M10 (20261012090000_court_sharing_policy.sql) defaults new tournaments to 輪流／空場往前補.
export const QUICK_SETUP_COURT_SHARING = {
  mode: COURT_SHARING_MODES[0],
  fillIdleCourts: true,
} satisfies CourtSharing;

interface EstimateSpan {
  kind: 'qualifying' | 'final';
  dayIndex: number;
  startMinute: number;
  endMinute: number;
  roundStarts: number[];
}

interface EstimateDivision {
  name: string;
  templateId: NonNullable<QuickSetupDraft['divisions'][number]['templateId']>;
  matchCount: number;
  courtMinutes: number;
  unplaced: number;
  end: TimePoint | null;
  spans: EstimateSpan[];
}

interface IncompleteDivision {
  name: string;
  index: number;
}

export type QuickEstimate = {
  missingFormats: IncompleteDivision[];
  missingTeamCounts: IncompleteDivision[];
} & (
  | { status: 'missing'; days: boolean; courts: boolean; divisions: boolean; invalidDivisions: string[] }
  | { status: 'fits'; latest: TimePoint; divisions: Map<number, EstimateDivision> }
  | { status: 'over'; divisions: Map<number, EstimateDivision> }
);

export function estimateQuickSetup(draft: QuickSetupDraft): QuickEstimate {
  const missingFormats: IncompleteDivision[] = [];
  const missingTeamCounts: IncompleteDivision[] = [];
  const planned = draft.divisions.flatMap(({ name, templateId, estimatedTeamCount, dayNos }, index) => {
    if (templateId === null) missingFormats.push({ name, index });
    if (estimatedTeamCount === null) missingTeamCounts.push({ name, index });
    if (templateId === null || estimatedTeamCount === null) return [];
    const plan = createStageTemplateDraft(templateId, String(index + 1), 0, estimatedTeamCount);
    return [{
      index, name, templateId, estimatedTeamCount, dayNos, plan,
      preview: buildStagePlanPreview(plan, estimatedTeamCount),
    }];
  });
  const missing: Extract<QuickEstimate, { status: 'missing' }> = {
    status: 'missing', days: draft.days.length === 0, courts: draft.courtCount === 0,
    divisions: planned.length === 0, invalidDivisions: planned.filter(({ preview }) => !preview.valid).map(({ name }) => name),
    missingFormats, missingTeamCounts,
  };
  if (missing.days || missing.courts || missing.divisions || missing.invalidDivisions.length > 0) return missing;

  const resources: EventResources = {
    courtSharing: QUICK_SETUP_COURT_SHARING,
    days: draft.days.map((day, index) => ({
      ...day,
      id: day.date,
      dayOrder: index + 1,
      breaks: day.breaks.map((entry) => ({ ...entry, label: '休息' })),
    })),
    courts: Array.from({ length: draft.courtCount }, (_, index) => ({
      id: String(index + 1), courtNo: index + 1, name: null,
    })),
  };
  const divisions: DivisionGenerationInput[] = planned.map(({ index, name, plan, estimatedTeamCount, dayNos }) => {
    const dayIndexes = dayNos.map((dayNo) => dayNo - 1);
    const division: Division = {
      id: plan.divisionId, divisionOrder: index + 1, name,
      courtNos: resources.courts.map(({ courtNo }) => courtNo),
      dayIndexes,
      dayWindows: dayIndexes.map((dayIndex) => ({
        eventDayId: resources.days[dayIndex].id, startMinute: null, endMinute: null,
      })),
    };
    return {
      division,
      stages: plan.stages.map(({ clientKey, name, config }, stageIndex) => ({
        id: `${division.id}/${clientKey}`, divisionId: division.id, stageOrder: stageIndex + 1,
        name, format: config.format, config, status: 'draft',
      })),
      roster: Array.from({ length: estimatedTeamCount }, (_, teamIndex) => ({
        id: `${division.id}/${teamIndex}`, name: String(teamIndex + 1), seed: teamIndex + 1, org: null,
      })),
    };
  });
  const { result } = trialSchedule({ tournamentId: 'estimate', resources, divisions });
  const diagnostics = !result.ok && 'diagnostics' in result ? result.diagnostics : undefined;
  if (!result.ok && !diagnostics?.unplaced.length) {
    const invalidDivisions = planned
      .filter(({ plan }) => !diagnostics?.errorDivisionId || plan.divisionId === diagnostics.errorDivisionId)
      .map(({ name }) => name);
    return { ...missing, invalidDivisions };
  }
  let latest: TimePoint | null = null;
  const estimates = new Map<number, EstimateDivision>();
  for (const [position, { index, name, templateId, preview, plan }] of planned.entries()) {
    const { division } = divisions[position];
    const available = describeAvailability(resources, division);
    const summary = (result.ok ? result.divisionSummaries : diagnostics?.divisionSummaries)
      ?.find(({ divisionId }) => divisionId === plan.divisionId);
    const unplaced = diagnostics?.unplaced.find(({ divisionId }) => divisionId === plan.divisionId)?.unplaced ?? 0;
    const spans: EstimateSpan[] = result.ok
      ? placedSpans(result, division.id, resources.days)
      : summary?.stages.flatMap(({ start, end, stageOrder }) => {
          if (!start || !end) return [];
          // Failed trials expose stage ranges, without individual round timestamps.
          return available.days.flatMap((day) => {
            if (day.dayIndex < start.dayIndex || day.dayIndex > end.dayIndex) return [];
            return [{
              kind: stageOrder === 1 ? 'qualifying' as const : 'final' as const,
              dayIndex: day.dayIndex,
              startMinute: day.dayIndex === start.dayIndex ? start.minute : day.startMinute,
              endMinute: day.dayIndex === end.dayIndex ? end.minute : day.endMinute,
              roundStarts: [],
            }];
          });
        }) ?? [];
    const end = summary?.end;
    if (end && (!latest || end.dayIndex > latest.dayIndex || (end.dayIndex === latest.dayIndex && end.minute > latest.minute))) {
      latest = end;
    }
    estimates.set(index, {
      name, templateId, unplaced, end: end ?? null, spans,
      matchCount: preview.stages.reduce((total, stage) => total + (stage.playableMatchCount ?? 0), 0),
      courtMinutes: preview.stages.reduce((total, stage) => total + (stage.courtMinutes ?? 0), 0),
    });
  }
  if (!result.ok) return { status: 'over', divisions: estimates, missingFormats, missingTeamCounts };
  return latest ? { status: 'fits', latest, divisions: estimates, missingFormats, missingTeamCounts } : missing;
}

function placedSpans(result: GenerationSuccess, divisionId: string, days: EventResources['days']): EstimateSpan[] {
  const dayIndexByDate = new Map(days.map(({ date }, index) => [date, index]));
  return result.stages.filter(({ stage }) => stage.divisionId === divisionId).flatMap(({ stage, rows }) => {
    const spans = new Map<number, { start: number; end: number; rounds: Map<number, number> }>();
    for (const row of rows) {
      if (!row.scheduled_at) continue;
      const date = calendarDateFromTimestamp(row.scheduled_at);
      const dayIndex = dayIndexByDate.get(date);
      if (dayIndex === undefined) continue;
      const start = eventMinute(row.scheduled_at, date);
      const existing = spans.get(dayIndex) ?? { start, end: start, rounds: new Map<number, number>() };
      existing.start = Math.min(existing.start, start);
      existing.end = Math.max(existing.end, start + playMinutes(stage));
      existing.rounds.set(row.round_no, Math.min(existing.rounds.get(row.round_no) ?? start, start));
      spans.set(dayIndex, existing);
    }
    return Array.from(spans, ([dayIndex, { start, end, rounds }]) => ({
      kind: stage.stageOrder === 1 ? 'qualifying' : 'final',
      dayIndex, startMinute: start, endMinute: end,
      roundStarts: [...new Set(rounds.values())].sort((a, b) => a - b),
    }));
  });
}
