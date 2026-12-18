import { describe, expect, it } from 'vitest';
import { fixtureCourts, fixtureDivisionWith } from '@/lib/divisions/fixtures';
import type { DivisionGenerationInput } from '@/lib/stages/generate';
import { createStageTemplateDraft } from '@/lib/stages/templates';
import { trialSchedule } from '@/lib/stages/trial';
import { stageOf, teamsOf } from '@/lib/stages/trial-fixtures';
import type { QuickSetupDraft } from './quick-setup';
import { estimateQuickSetup, QUICK_SETUP_COURT_SHARING } from './quick-setup-estimate';

const draft: QuickSetupDraft = {
  name: '2026 星芽盃', venue: null,
  days: ['2026-12-12', '2026-12-13'].map((date) => ({
    date, startMinute: 480, endMinute: 1020, breaks: [{ startMinute: 720, durationMinutes: 60 }],
  })),
  courtCount: 8,
  divisions: [
    { name: '公開組', estimatedTeamCount: 32, templateId: 'groups-double-elim-final', dayNos: [1, 2] },
    { name: '全齡組', estimatedTeamCount: 32, templateId: 'groups-double-elim-final', dayNos: [1, 2] },
    { name: 'U13', estimatedTeamCount: 12, templateId: null, dayNos: [1, 2] },
    { name: '女子組', estimatedTeamCount: null, templateId: 'groups-round-robin-final', dayNos: [1, 2] },
  ],
};

describe('quick setup estimates use the shared stage preview and trial', () => {
  it('reports the latest finish, playable matches and court occupancy and omits unfinished divisions', () => {
    const outcome = estimateQuickSetup(draft);
    expect(outcome.status).toBe('fits');
    if (outcome.status !== 'fits') throw new Error('Expected the board fixture to fit');
    expect(outcome.latest).toEqual({ dayIndex: 1, minute: 720 });
    expect([...outcome.divisions.keys()]).toEqual([0, 1]);
    expect(outcome.missingFormats).toEqual([{ name: 'U13', index: 2 }]);
    expect(outcome.missingTeamCounts).toEqual([{ name: '女子組', index: 3 }]);
    expect(outcome.divisions.get(0)).toMatchObject({ matchCount: 56, courtMinutes: 2800, unplaced: 0 });
    expect(outcome.divisions.get(0)?.spans.find(({ kind }) => kind === 'qualifying')?.roundStarts).toEqual([480, 680, 930]);
  });

  it('uses the new-tournament default from M10', () => {
    expect(QUICK_SETUP_COURT_SHARING).toEqual({ mode: 'alternate', fillIdleCourts: true });
  });

  it('finishes two 12-team divisions on three courts at the same times as an alternating trial', () => {
    const templateId = 'groups-double-elim-final';
    const groups = draft.divisions.slice(0, 2).map(({ name, dayNos }) => ({ name, templateId, estimatedTeamCount: 12, dayNos } as const));
    const days = draft.days.map((day, index) => ({
      ...day, id: day.date, dayOrder: index + 1,
      breaks: day.breaks.map((pause) => ({ ...pause, label: '休息' })),
    }));
    const courts = fixtureCourts(3);
    const divisions: DivisionGenerationInput[] = groups.map(({ name, estimatedTeamCount }, index) => {
      const id = String(index + 1);
      const plan = createStageTemplateDraft(templateId, id, 0, estimatedTeamCount);
      return {
        division: fixtureDivisionWith(days, { id, name, divisionOrder: index + 1, courtNos: [1, 2, 3] }),
        stages: plan.stages.map(({ clientKey, name, config }, stageIndex) =>
          stageOf(`${id}/${clientKey}`, stageIndex + 1, name, config.format, config, id)),
        roster: teamsOf(estimatedTeamCount, index + 1),
      };
    });
    const input = { tournamentId: 'trial', resources: { days, courts }, divisions };
    const { result: alternate } = trialSchedule({
      ...input,
      resources: { ...input.resources, courtSharing: { mode: 'alternate', fillIdleCourts: true } },
    });
    const { result: sequential } = trialSchedule(input);
    const estimate = estimateQuickSetup({ ...draft, courtCount: 3, divisions: groups });

    expect(alternate.ok).toBe(true);
    expect(sequential.ok).toBe(true);
    expect(estimate.status).toBe('fits');
    if (!alternate.ok || !sequential.ok || estimate.status !== 'fits') throw new Error('Expected these trial schedules to fit');
    const ends = [...estimate.divisions.values()].map(({ end }) => end);
    expect(ends).toEqual(alternate.divisionSummaries.map(({ end }) => end));
    expect(ends).not.toEqual(sequential.divisionSummaries.map(({ end }) => end));
  });

  it('uses the trial diagnostics for unplaced matches when the event cannot fit', () => {
    const outcome = estimateQuickSetup({ ...draft, courtCount: 4 });
    expect(outcome.status).toBe('over');
    if (outcome.status !== 'over') throw new Error('Expected less capacity than occupied court minutes');
    expect(outcome.missingFormats).toEqual([{ name: 'U13', index: 2 }]);
    expect(outcome.missingTeamCounts).toEqual([{ name: '女子組', index: 3 }]);
    expect([...outcome.divisions.values()].reduce((total, entry) => total + entry.unplaced, 0)).toBeGreaterThan(0);
  });

  it('uses only the selected day for placed matches and for overflow counts', () => {
    const dayOne = { ...draft.days[0], endMinute: 540, breaks: [] };
    const division = { ...draft.divisions[0], estimatedTeamCount: 12, dayNos: [2] };
    const restricted = { ...draft, days: [dayOne, draft.days[1]], divisions: [division] };
    const dayTwoOnly = {
      ...draft, days: [draft.days[1]], divisions: [{ ...division, dayNos: [1] }],
    };
    const single = estimateQuickSetup(dayTwoOnly);
    const selected = estimateQuickSetup(restricted);
    expect(single.status).toBe('fits');
    expect(selected.status).toBe('fits');
    if (single.status !== 'fits' || selected.status !== 'fits') throw new Error('Expected both estimates to fit');
    expect(selected.latest).toEqual({ dayIndex: 1, minute: single.latest.minute });
    const spans = selected.divisions.get(0)?.spans ?? [];
    expect(spans.length).toBeGreaterThan(0);
    expect(spans.every(({ dayIndex }) => dayIndex === 1)).toBe(true);

    const overflowing = estimateQuickSetup({ ...restricted, courtCount: 1 });
    const overflowSingle = estimateQuickSetup({ ...dayTwoOnly, courtCount: 1 });
    expect(overflowing.status).toBe('over');
    expect(overflowSingle.status).toBe('over');
    if (overflowing.status !== 'over' || overflowSingle.status !== 'over') throw new Error('Expected both to overflow');
    expect(overflowing.divisions.get(0)?.unplaced).toBeGreaterThan(0);
    expect(overflowing.divisions.get(0)?.unplaced).toBe(overflowSingle.divisions.get(0)?.unplaced);
  });

  it('passes each interruption and compares the result with the shared two-division trial', () => {
    const days = draft.days.map((day, index) => ({
      ...day,
      endMinute: index === 0 ? 960 : 1020,
      breaks: [
        { startMinute: 600, durationMinutes: 15 },
        { startMinute: 720, durationMinutes: 60 },
        { startMinute: 870, durationMinutes: 20 },
      ],
    }));
    const source = { ...draft, days, divisions: draft.divisions.slice(0, 2) };
    const resources = {
      days: days.map((day, index) => ({
        ...day, id: day.date, dayOrder: index + 1,
        breaks: day.breaks.map((pause) => ({ ...pause, label: '休息' })),
      })),
      courts: fixtureCourts(source.courtCount),
      courtSharing: QUICK_SETUP_COURT_SHARING,
    };
    const { result } = trialSchedule({
      tournamentId: 'estimate',
      resources,
      divisions: source.divisions.map(({ name, estimatedTeamCount, templateId }, index) => {
        const id = String(index + 1);
        const plan = createStageTemplateDraft(templateId!, id, 0, estimatedTeamCount!);
        return {
          division: fixtureDivisionWith(resources.days, {
            id, name, divisionOrder: index + 1, courtNos: resources.courts.map(({ courtNo }) => courtNo),
          }),
          stages: plan.stages.map(({ clientKey, name, config }, stageIndex) =>
            stageOf(`${id}/${clientKey}`, stageIndex + 1, name, config.format, config, id)),
          roster: teamsOf(estimatedTeamCount!, index + 1),
        };
      }),
    });
    const estimate = estimateQuickSetup(source);
    expect(estimate.status).toBe('fits');
    expect(result.ok).toBe(true);
    if (estimate.status !== 'fits' || !result.ok) throw new Error('Expected both trials to fit');
    const ends = result.divisionSummaries.map(({ end }) => end);
    expect([...estimate.divisions.values()].map(({ end }) => end)).toEqual(ends);
    const latest = ends.reduce((best, next) => !best || (next &&
      next.dayIndex * 1440 + next.minute > best.dayIndex * 1440 + best.minute) ? next : best);
    expect(estimate.latest).toEqual(latest);
  });

  it('distinguishes missing resources, no eligible divisions and non-applicable templates', () => {
    expect(estimateQuickSetup({ ...draft, days: [], courtCount: 0 })).toEqual({
      status: 'missing', days: true, courts: true, divisions: false, invalidDivisions: [],
      missingFormats: [{ name: 'U13', index: 2 }], missingTeamCounts: [{ name: '女子組', index: 3 }],
    });
    expect(estimateQuickSetup({ ...draft, divisions: draft.divisions.slice(-2) })).toMatchObject({
      status: 'missing', divisions: true,
      missingFormats: [{ name: 'U13', index: 0 }], missingTeamCounts: [{ name: '女子組', index: 1 }],
    });
    expect(estimateQuickSetup({ ...draft, divisions: [{ ...draft.divisions[0], estimatedTeamCount: 2 }] }))
      .toMatchObject({ status: 'missing', invalidDivisions: ['公開組'] });
  });
});
