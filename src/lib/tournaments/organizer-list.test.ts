import { describe, expect, it } from 'vitest';
import type { OrganizerFlowDivision, OrganizerFlowSnapshot } from '@/lib/organizer-flow';
import { organizerListProgress, organizerRowActions } from './organizer-list';
import { defaultTournamentFilter, filterTournaments } from './status';

const completeDivision: OrganizerFlowDivision = {
  id: 'open', divisionOrder: 1, name: '公開組', teamCount: 32, stageCount: 2, matchCount: 55,
  completedMatchCount: 0, resourcesReady: true, rosterConfirmed: true, scheduleGenerated: true,
};
const draft: OrganizerFlowSnapshot = {
  tournamentId: 'cup', isPublic: false, eventDayCount: 2, courtCount: 8, matchCount: 55,
  completedMatchCount: 0, divisions: [completeDivision],
};

describe('organizer list progress', () => {
  it.each([
    [{ ...draft, courtCount: 0 }, 1, '賽事設定', '/t/cup?step=resources'],
    [{ ...draft, divisions: [] }, 2, '組別', '/t/cup?step=divisions'],
    [{ ...draft, divisions: [{ ...completeDivision, resourcesReady: false }] }, 2, '組別', '/t/cup?step=divisions'],
    [{ ...draft, rosterConfirmationReadable: false }, 3, '隊伍', '/t/cup/d/open/teams'],
    [{ ...draft, divisions: [{ ...completeDivision, rosterConfirmed: false }] }, 3, '隊伍', '/t/cup/d/open/teams'],
    [{ ...draft, divisions: [{ ...completeDivision, stageCount: 0 }] }, 4, '賽制', '/t/cup/d/open/stages'],
    [{ ...draft, divisions: [{ ...completeDivision, scheduleGenerated: false }] }, 5, '賽程', '/t/cup?step=generate'],
    [draft, 6, '發布', '/t/cup/publish'],
  ] as const)('uses the first available unfinished step (%s)', (snapshot, number, label, href) => {
    expect(organizerListProgress(snapshot)).toMatchObject({ number, label, href });
  });

  it('keeps separate completion markers when a step was skipped', () => {
    expect(organizerListProgress({ ...draft, rosterConfirmationReadable: false }).completed)
      .toEqual([true, true, false, true, true, false]);
  });

  it.each([
    [{ rosterConfirmed: false }, 'teams'],
    [{ stageCount: 0 }, 'stages'],
  ] as const)('resumes at the first unfinished division for %s', (changes, route) => {
    const divisions = [
      { ...completeDivision, ...changes, id: 'u13', divisionOrder: 3 },
      completeDivision,
      { ...completeDivision, ...changes, id: 'youth', divisionOrder: 2 },
    ];
    expect(organizerListProgress({ ...draft, divisions }).href).toBe(`/t/cup/d/youth/${route}`);
  });
});

describe('organizer row actions', () => {
  it('offers share, settings and the board for a published tournament', () => {
    expect(organizerRowActions({ id: 'cup', isPublic: true })).toEqual({
      share: true, settingsHref: '/t/cup', boardHref: '/board/cup', resumeHref: null,
    });
  });

  it('resumes a draft at its current step', () => {
    expect(organizerRowActions({ id: 'cup', isPublic: false, setupProgress: organizerListProgress(draft) })).toEqual({
      share: false, settingsHref: null, boardHref: null, resumeHref: '/t/cup/publish',
    });
  });
});

it('retains the calendar filter semantics for both published and unpublished rows', () => {
  const today = '2026-12-12';
  const rows = [
    { id: 'ended', isPublic: true, eventDate: '2026-12-01', eventEndDate: '2026-12-10' },
    { id: 'draft-now', isPublic: false, eventDate: today, eventEndDate: '2026-12-13' },
    { id: 'draft-undated', isPublic: false, eventDate: null, eventEndDate: null },
    { id: 'published-future', isPublic: true, eventDate: '2026-12-20', eventEndDate: null },
  ];
  expect(defaultTournamentFilter(rows, today)).toBe('ongoing');
  expect(filterTournaments(rows, 'ongoing', today).map((row) => row.id)).toEqual(['draft-now']);
  expect(filterTournaments(rows, 'upcoming', today).map((row) => row.id)).toEqual(['published-future', 'draft-undated']);
  expect(filterTournaments(rows, 'ended', today).map((row) => row.id)).toEqual(['ended']);
  expect(filterTournaments(rows, 'all', today).map((row) => row.id)).toEqual(['draft-now', 'published-future', 'draft-undated', 'ended']);
});
