import { describe, expect, it } from 'vitest';

import {
  activeOrganizerStep,
  buildOrganizerFlow,
  collapseDivisionLabel,
  divisionRailItemHref,
  generateScheduleHref,
  organizerRailCollapsed,
  scheduleRailTooltip,
  usesScheduleRailMemory,
  legacyOrganizerHref,
  nextStepForDivisionStep,
  organizerRailScope,
  readOrganizerFlowMemory,
  resolveOrganizerDivision,
  stepDotKind,
  stepLineKind,
  writeOrganizerFlowMemory,
  type OrganizerFlowSnapshot,
} from './organizer-flow';

const TOURNAMENT_ID = '11111111-1111-4111-8111-111111111111';
const DIVISION_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DIVISION_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const DIVISION_C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

function snapshot(overrides: Partial<OrganizerFlowSnapshot> = {}): OrganizerFlowSnapshot {
  return {
    tournamentId: TOURNAMENT_ID,
    isPublic: false,
    eventDayCount: 0,
    courtCount: 0,
    matchCount: 0,
    completedMatchCount: 0,
    divisions: [],
    ...overrides,
  };
}

const divisions: OrganizerFlowSnapshot['divisions'] = [
  {
    id: DIVISION_A,
    divisionOrder: 1,
    name: '公開組',
    teamCount: 4,
    stageCount: 1,
    matchCount: 3,
    completedMatchCount: 3,
    resourcesReady: true,
    scheduleGenerated: true,
  },
  {
    id: DIVISION_B,
    divisionOrder: 2,
    name: '女子組',
    teamCount: 0,
    stageCount: 0,
    matchCount: 0,
    completedMatchCount: 0,
    resourcesReady: true,
    scheduleGenerated: false,
  },
];

function byKey(input: OrganizerFlowSnapshot, divisionId: string | null = null) {
  return Object.fromEntries(buildOrganizerFlow(input, divisionId).map((step) => [step.key, step]));
}

describe('buildOrganizerFlow (6 steps)', () => {
  it('provides the six v2 steps and route contract without 比賽日', () => {
    const steps = buildOrganizerFlow(snapshot({ divisions, matchCount: 3 }), DIVISION_A);
    expect(steps.map((step) => step.key)).toEqual([
      'resources', 'divisions', 'teams', 'stages', 'generate', 'publish',
    ]);
    expect(steps.map((step) => step.label)).toEqual([
      '賽事設定', '組別', '隊伍', '賽制', '賽程', '發布',
    ]);
    expect(steps.map((step) => step.href)).toEqual([
      `/t/${TOURNAMENT_ID}?step=resources`,
      `/t/${TOURNAMENT_ID}?step=divisions`,
      `/t/${TOURNAMENT_ID}/d/${DIVISION_A}/teams`,
      `/t/${TOURNAMENT_ID}/d/${DIVISION_A}/stages`,
      `/t/${TOURNAMENT_ID}?step=generate`,
      `/t/${TOURNAMENT_ID}/publish`,
    ]);
  });

  it('requires every division to finish before marking teams, stages, or generate complete (A6, C2)', () => {
    const partial = byKey(snapshot({ divisions }), DIVISION_A);
    expect(partial.teams.completed).toBe(false);
    expect(partial.teams.doneCount).toBe(1);
    expect(partial.teams.totalCount).toBe(2);
    expect(partial.stages.completed).toBe(false);
    expect(partial.generate.completed).toBe(false);

    const allDone = divisions.map((d) => ({
      ...d,
      teamCount: 8,
      stageCount: 1,
      matchCount: 6,
      scheduleGenerated: true,
    }));
    const full = byKey(snapshot({ divisions: allDone }), DIVISION_A);
    expect(full.teams.completed).toBe(true);
    expect(full.stages.completed).toBe(true);
    expect(full.generate.completed).toBe(true);
  });

  it('allows stepping ahead to generate and publish when divisions exist even before completion (A6)', () => {
    const steps = byKey(snapshot({ divisions }));
    expect(steps.generate.available).toBe(true);
    expect(steps.generate.href).toBe(`/t/${TOURNAMENT_ID}?step=generate`);
    expect(steps.publish.available).toBe(true);
    expect(steps.publish.href).toBe(`/t/${TOURNAMENT_ID}/publish`);
  });

  it('blocks teams, stages, generate, and publish when there are zero divisions', () => {
    const steps = byKey(snapshot());
    expect(steps.resources.available).toBe(true);
    expect(steps.divisions.available).toBe(true);
    expect(steps.divisions.completed).toBe(false);
    for (const key of ['teams', 'stages', 'generate', 'publish'] as const) {
      expect(steps[key].available).toBe(false);
      expect(steps[key].href).toBeNull();
      expect(steps[key].status).toBe('尚未新增組別');
      expect(steps[key].blockedReason).toContain('請先新增組別');
    }
  });

  it('keeps trusted selected division and blocks invalid supplied division IDs', () => {
    const trusted = byKey(snapshot({ divisions }), DIVISION_B);
    expect(trusted.teams.href).toBe(`/t/${TOURNAMENT_ID}/d/${DIVISION_B}/teams`);

    const unknown = byKey(snapshot({ divisions }), 'unknown-id');
    expect(unknown.teams.href).toBeNull();
    expect(unknown.stages.href).toBeNull();
    expect(unknown.teams.blockedReason).toContain('有效的組別');
  });

  it('marks divisions step incomplete for placeholder names while keeping other steps unchanged (DIV3)', () => {
    const base = snapshot({
      eventDayCount: 2,
      courtCount: 8,
      divisions: [
        { ...divisions[0], name: '公開組', resourcesReady: true },
        { ...divisions[1], name: '女子組', resourcesReady: true },
      ],
    });
    const baseline = buildOrganizerFlow(base, DIVISION_A);
    expect(baseline[1]).toMatchObject({ key: 'divisions', completed: true, status: '已完成' });

    for (const placeholder of ['未命名組別', '未命名組別 2']) {
      const withPlaceholder = buildOrganizerFlow({
        ...base,
        divisions: [
          base.divisions[0],
          { ...base.divisions[1], name: placeholder, resourcesReady: true },
        ],
      }, DIVISION_A);
      expect(withPlaceholder[1]).toMatchObject({ key: 'divisions', completed: false, status: '未開始' });
      expect(withPlaceholder[0]).toEqual(baseline[0]);
      expect(withPlaceholder[4]).toEqual(baseline[4]);
      expect(withPlaceholder[5]).toEqual(baseline[5]);
    }
  });

  it('preserves default organizer-flow output for normal divisions when optional fields are omitted', () => {
    const input = snapshot({
      eventDayCount: 1,
      courtCount: 2,
      divisions: [
        {
          id: DIVISION_A,
          divisionOrder: 1,
          name: '公開組',
          teamCount: 4,
          stageCount: 1,
          matchCount: 3,
          completedMatchCount: 1,
          resourcesReady: true,
        },
      ],
    });
    const steps = buildOrganizerFlow(input, DIVISION_A);
    expect(steps.map((s) => ({ key: s.key, completed: s.completed, status: s.status }))).toEqual([
      { key: 'resources', completed: true, status: '已完成' },
      { key: 'divisions', completed: true, status: '已完成' },
      { key: 'teams', completed: true, status: '已完成' },
      { key: 'stages', completed: true, status: '已完成' },
      { key: 'generate', completed: true, status: '已完成' },
      { key: 'publish', completed: false, status: '未開始' },
    ]);
  });

  it('requires every division rosterConfirmed === true when confirmation data is present (S07)', () => {
    const bothWithTeams = [
      { ...divisions[0], teamCount: 8, rosterConfirmed: true },
      { ...divisions[1], teamCount: 6, rosterConfirmed: false },
    ];
    const partial = byKey(snapshot({
      eventDayCount: 1,
      courtCount: 2,
      rosterConfirmationReadable: true,
      divisions: bothWithTeams,
    }), DIVISION_A);
    expect(partial.teams.completed).toBe(false);
    expect(partial.teams.doneCount).toBe(1);
    expect(partial.teams.totalCount).toBe(2);
    expect(partial.teams.status).toBe('1／2 組');

    const allConfirmed = byKey(snapshot({
      eventDayCount: 1,
      courtCount: 2,
      rosterConfirmationReadable: true,
      divisions: bothWithTeams.map((d) => ({ ...d, rosterConfirmed: true })),
    }), DIVISION_A);
    expect(allConfirmed.teams.completed).toBe(true);
    expect(allConfirmed.teams.doneCount).toBe(2);
    expect(allConfirmed.teams.status).toBe('已完成');
  });

  it('keeps teams incomplete when confirmation state is unreadable while leaving other steps unchanged', () => {
    const baseDivs = [
      { ...divisions[0], teamCount: 8, stageCount: 1, matchCount: 6, scheduleGenerated: true, resourcesReady: true },
      { ...divisions[1], teamCount: 6, stageCount: 1, matchCount: 6, scheduleGenerated: true, resourcesReady: true },
    ];
    const baseline = buildOrganizerFlow(snapshot({
      eventDayCount: 1,
      courtCount: 2,
      divisions: baseDivs,
    }), DIVISION_A);
    const unreadable = buildOrganizerFlow(snapshot({
      eventDayCount: 1,
      courtCount: 2,
      rosterConfirmationReadable: false,
      divisions: baseDivs,
    }), DIVISION_A);

    expect(unreadable[2]).toMatchObject({
      key: 'teams',
      completed: false,
      doneCount: 0,
      totalCount: 2,
      status: '0／2 組',
    });
    for (const index of [0, 1, 3, 4, 5]) {
      expect(unreadable[index]).toEqual(baseline[index]);
    }
  });
});

describe('stepper lines and dots (STEP1)', () => {
  it('classifies connector lines as solid (completed), dashed (skipped incomplete before current), or pending (after current)', () => {
    const steps = buildOrganizerFlow(snapshot({
      eventDayCount: 2,
      courtCount: 4,
      divisions,
    }), DIVISION_A);
    // resources=done, divisions=done, teams=incomplete(1/2), stages=incomplete(1/2), generate=current
    expect(stepLineKind(steps, 1, 'generate')).toBe('solid'); // resources -> divisions
    expect(stepLineKind(steps, 2, 'generate')).toBe('solid'); // divisions -> teams
    expect(stepLineKind(steps, 3, 'generate')).toBe('dashed'); // teams (incomplete) -> stages
    expect(stepLineKind(steps, 4, 'generate')).toBe('dashed'); // stages (incomplete) -> generate (current)
    expect(stepLineKind(steps, 5, 'generate')).toBe('pending'); // generate -> publish (after current)
  });

  it('shows partial ring only when doneCount > 0, current, or skipped before current', () => {
    const zeroDoneDivs = divisions.map((d) => ({ ...d, teamCount: 0, stageCount: 0, matchCount: 0, scheduleGenerated: false }));
    const steps = buildOrganizerFlow(snapshot({
      eventDayCount: 1,
      courtCount: 1,
      divisions: zeroDoneDivs,
    }), DIVISION_A);

    // Current at teams (0/2): teams is partial, stages/generate after current are pending
    expect(stepDotKind(steps[2], 2, steps, 'teams')).toBe('partial');
    expect(stepDotKind(steps[3], 3, steps, 'teams')).toBe('pending');
    expect(stepDotKind(steps[4], 4, steps, 'teams')).toBe('pending');
  });
});

describe('nextStepForDivisionStep (C2, 457)', () => {
  const threeDivs: OrganizerFlowSnapshot['divisions'] = [
    { id: DIVISION_A, divisionOrder: 1, name: '公開組', teamCount: 32, stageCount: 2, matchCount: 0, completedMatchCount: 0 },
    { id: DIVISION_B, divisionOrder: 2, name: '全齡組', teamCount: 0, stageCount: 1, matchCount: 0, completedMatchCount: 0 },
    { id: DIVISION_C, divisionOrder: 3, name: 'U13', teamCount: 12, stageCount: 0, matchCount: 0, completedMatchCount: 0 },
  ];

  it('advances division-by-division before moving to the next step', () => {
    expect(nextStepForDivisionStep('teams', TOURNAMENT_ID, threeDivs, DIVISION_A)).toEqual({
      href: `/t/${TOURNAMENT_ID}/d/${DIVISION_B}/teams`,
      label: '全齡組',
      isLastDivision: false,
      incompleteHint: null,
    });
    expect(nextStepForDivisionStep('stages', TOURNAMENT_ID, threeDivs, DIVISION_B)).toEqual({
      href: `/t/${TOURNAMENT_ID}/d/${DIVISION_C}/stages`,
      label: 'U13',
      isLastDivision: false,
      incompleteHint: null,
    });
  });

  it('advances from last division to next step while surfacing incomplete hint (457)', () => {
    expect(nextStepForDivisionStep('teams', TOURNAMENT_ID, threeDivs, DIVISION_C)).toEqual({
      href: `/t/${TOURNAMENT_ID}/d/${DIVISION_A}/stages`,
      label: '賽制',
      isLastDivision: true,
      incompleteHint: {
        href: `/t/${TOURNAMENT_ID}/d/${DIVISION_B}/teams`,
        label: '全齡組尚無隊伍',
      },
    });
    expect(nextStepForDivisionStep('stages', TOURNAMENT_ID, threeDivs, DIVISION_C)).toEqual({
      href: `/t/${TOURNAMENT_ID}?step=generate`,
      label: '賽程',
      isLastDivision: true,
      incompleteHint: {
        href: `/t/${TOURNAMENT_ID}/d/${DIVISION_C}/stages`,
        label: 'U13尚未設定賽制',
      },
    });
  });

  it('surfaces 名單未確認 on the last division when another division has teams but is unconfirmed (457)', () => {
    const s07Divs: OrganizerFlowSnapshot['divisions'] = [
      { id: DIVISION_A, divisionOrder: 1, name: '公開組', teamCount: 32, stageCount: 0, matchCount: 0, completedMatchCount: 0, rosterConfirmed: true },
      { id: DIVISION_B, divisionOrder: 2, name: '全齡組', teamCount: 28, stageCount: 0, matchCount: 0, completedMatchCount: 0, rosterConfirmed: false },
      { id: DIVISION_C, divisionOrder: 3, name: 'U13', teamCount: 12, stageCount: 0, matchCount: 0, completedMatchCount: 0, rosterConfirmed: true },
    ];
    expect(nextStepForDivisionStep('teams', TOURNAMENT_ID, s07Divs, DIVISION_C, { rosterConfirmationReadable: true })).toEqual({
      href: `/t/${TOURNAMENT_ID}/d/${DIVISION_A}/stages`,
      label: '賽制',
      isLastDivision: true,
      incompleteHint: {
        href: `/t/${TOURNAMENT_ID}/d/${DIVISION_B}/teams`,
        label: '全齡組名單未確認',
      },
    });

    const allConfirmed = s07Divs.map((d) => ({ ...d, rosterConfirmed: true }));
    expect(nextStepForDivisionStep('teams', TOURNAMENT_ID, allConfirmed, DIVISION_C, { rosterConfirmationReadable: true })).toEqual({
      href: `/t/${TOURNAMENT_ID}/d/${DIVISION_A}/stages`,
      label: '賽制',
      isLastDivision: true,
      incompleteHint: null,
    });

    // Only checks OTHER divisions: when current last division is unconfirmed/empty but others are confirmed, no hint.
    const onlyCurrentUnconfirmed = [
      { ...s07Divs[0], rosterConfirmed: true },
      { ...s07Divs[1], rosterConfirmed: true },
      { ...s07Divs[2], rosterConfirmed: false },
    ];
    expect(nextStepForDivisionStep('teams', TOURNAMENT_ID, onlyCurrentUnconfirmed, DIVISION_C, { rosterConfirmationReadable: true })).toEqual({
      href: `/t/${TOURNAMENT_ID}/d/${DIVISION_A}/stages`,
      label: '賽制',
      isLastDivision: true,
      incompleteHint: null,
    });

    const onlyCurrentEmpty = [
      { ...s07Divs[0], rosterConfirmed: true },
      { ...s07Divs[1], rosterConfirmed: true },
      { ...s07Divs[2], teamCount: 0, rosterConfirmed: false },
    ];
    expect(nextStepForDivisionStep('teams', TOURNAMENT_ID, onlyCurrentEmpty, DIVISION_C, { rosterConfirmationReadable: true })).toEqual({
      href: `/t/${TOURNAMENT_ID}/d/${DIVISION_A}/stages`,
      label: '賽制',
      isLastDivision: true,
      incompleteHint: null,
    });

    const currentAndOtherUnconfirmed = [
      { ...s07Divs[0], rosterConfirmed: true },
      { ...s07Divs[1], rosterConfirmed: false },
      { ...s07Divs[2], rosterConfirmed: false },
    ];
    expect(nextStepForDivisionStep('teams', TOURNAMENT_ID, currentAndOtherUnconfirmed, DIVISION_C, { rosterConfirmationReadable: true })).toEqual({
      href: `/t/${TOURNAMENT_ID}/d/${DIVISION_A}/stages`,
      label: '賽制',
      isLastDivision: true,
      incompleteHint: {
        href: `/t/${TOURNAMENT_ID}/d/${DIVISION_B}/teams`,
        label: '全齡組名單未確認',
      },
    });

    const unreadableDivs = s07Divs.map((div) => ({
      id: div.id,
      divisionOrder: div.divisionOrder,
      name: div.name,
      teamCount: div.teamCount,
      stageCount: div.stageCount,
      matchCount: div.matchCount,
      completedMatchCount: div.completedMatchCount,
    }));
    expect(nextStepForDivisionStep('teams', TOURNAMENT_ID, unreadableDivs, DIVISION_C, { rosterConfirmationReadable: false })).toEqual({
      href: `/t/${TOURNAMENT_ID}/d/${DIVISION_A}/stages`,
      label: '賽制',
      isLastDivision: true,
      incompleteHint: null,
    });
  });
});

describe('organizer flow routes, rail scope, and memory', () => {
  it('resolves path and query division context only against trusted divisions', () => {
    expect(resolveOrganizerDivision(`/t/${TOURNAMENT_ID}/d/${DIVISION_B}/teams`, null, divisions)).toBe(DIVISION_B);
    expect(resolveOrganizerDivision(`/t/${TOURNAMENT_ID}/schedule`, '1', divisions)).toBe(DIVISION_A);
    expect(resolveOrganizerDivision(`/t/${TOURNAMENT_ID}/schedule`, '99', divisions)).toBeNull();
    expect(resolveOrganizerDivision(`/t/${TOURNAMENT_ID}/d/%E0%A4%A/teams`, null, divisions)).toBeNull();
  });

  it('maps view subpages to their parent setup step (A4)', () => {
    expect(activeOrganizerStep(`/t/${TOURNAMENT_ID}/rules`, '')).toBe('resources');
    expect(activeOrganizerStep(`/t/${TOURNAMENT_ID}/rules/print`, '')).toBe('resources');
    expect(activeOrganizerStep(`/t/${TOURNAMENT_ID}/summary`, '')).toBe('stages');
    expect(activeOrganizerStep(`/t/${TOURNAMENT_ID}/schedule`, '')).toBe('generate');
    expect(activeOrganizerStep(`/t/${TOURNAMENT_ID}/d/${DIVISION_A}/bracket`, '')).toBe('generate');
    expect(activeOrganizerStep(`/t/${TOURNAMENT_ID}/d/${DIVISION_A}/standings`, '')).toBe('publish');
    expect(activeOrganizerStep(`/t/${TOURNAMENT_ID}/publish`, '')).toBe('publish');
    expect(activeOrganizerStep(`/t/${TOURNAMENT_ID}/public`, '')).toBe('publish');
    expect(activeOrganizerStep(`/t/${TOURNAMENT_ID}`, '', 'generate')).toBe('generate');
    expect(activeOrganizerStep(`/t/${TOURNAMENT_ID}`, '#courts')).toBe('resources');
    expect(activeOrganizerStep(`/t/${TOURNAMENT_ID}`, '#publish')).toBe('publish');
  });

  it('migrates legacy hashes only on overview path', () => {
    const root = `/t/${TOURNAMENT_ID}`;
    expect(legacyOrganizerHref(root, '#event-days', TOURNAMENT_ID)).toBe(`${root}?step=resources`);
    expect(legacyOrganizerHref(root, '#divisions', TOURNAMENT_ID)).toBe(`${root}?step=divisions`);
    expect(legacyOrganizerHref(root, '#publish', TOURNAMENT_ID)).toBe(`${root}/publish`);
    expect(legacyOrganizerHref(`${root}/schedule`, '#publish', TOURNAMENT_ID)).toBeNull();
  });

  it('determines rail scope, collapsed label (<= 3 chars), and schedule ?d= links', () => {
    expect(organizerRailScope(`/t/${TOURNAMENT_ID}/d/${DIVISION_A}/teams`, TOURNAMENT_ID, null)).toBe('teams');
    expect(organizerRailScope(`/t/${TOURNAMENT_ID}/d/${DIVISION_A}/stages`, TOURNAMENT_ID, null)).toBe('stages');
    expect(organizerRailScope(`/t/${TOURNAMENT_ID}/d/${DIVISION_A}/bracket`, TOURNAMENT_ID, null)).toBe('bracket');
    expect(organizerRailScope(`/t/${TOURNAMENT_ID}/d/${DIVISION_A}/standings`, TOURNAMENT_ID, null)).toBe('standings');
    expect(organizerRailScope(`/t/${TOURNAMENT_ID}/schedule`, TOURNAMENT_ID, null)).toBe('schedule');
    expect(organizerRailScope(`/t/${TOURNAMENT_ID}`, TOURNAMENT_ID, 'generate')).toBe('generate');
    expect(organizerRailScope(`/t/${TOURNAMENT_ID}`, TOURNAMENT_ID, 'resources')).toBeNull();
    expect(organizerRailScope(`/t/${TOURNAMENT_ID}/publish`, TOURNAMENT_ID, null)).toBeNull();

    expect(collapseDivisionLabel('公開男子組')).toBe('公開男');
    expect(collapseDivisionLabel('U13')).toBe('U13');
    expect(divisionRailItemHref('generate', TOURNAMENT_ID, divisions[1])).toBe(`/t/${TOURNAMENT_ID}?step=generate&d=2`);
    expect(divisionRailItemHref('schedule', TOURNAMENT_ID, divisions[0])).toBe(`/t/${TOURNAMENT_ID}?step=generate&d=1&view=table`);
  });

  it('reads and writes sessionStorage memory and ignores unavailable or throwing storage', () => {
    const store = new Map<string, string>();
    const fakeStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
    };

    writeOrganizerFlowMemory(fakeStorage, TOURNAMENT_ID, { collapsed: true, divisionId: DIVISION_B });
    expect(readOrganizerFlowMemory(fakeStorage, TOURNAMENT_ID)).toEqual({
      collapsed: true,
      divisionId: DIVISION_B,
    });
    expect(readOrganizerFlowMemory(fakeStorage, 'other-tournament')).toEqual({});

    const throwingStorage = {
      getItem: () => { throw new Error('SecurityError'); },
      setItem: () => { throw new Error('QuotaExceededError'); },
    };
    expect(() => writeOrganizerFlowMemory(throwingStorage, TOURNAMENT_ID, { collapsed: true })).not.toThrow();
    expect(readOrganizerFlowMemory(throwingStorage, TOURNAMENT_ID)).toEqual({});
    expect(readOrganizerFlowMemory(null, TOURNAMENT_ID)).toEqual({});

    const corruptStorage = { getItem: () => '{bad json', setItem: () => {} };
    expect(readOrganizerFlowMemory(corruptStorage, TOURNAMENT_ID)).toEqual({});
  });
});

describe('generate schedule inspection links and collapse memory', () => {
  it('keeps the active view for division links and falls back to table for all divisions', () => {
    const division = { id: 'division-2', divisionOrder: 2 };
    expect(divisionRailItemHref('generate', TOURNAMENT_ID, division, 'list')).toBe(`/t/${TOURNAMENT_ID}?step=generate&d=2&view=list`);
    expect(divisionRailItemHref('generate', TOURNAMENT_ID, division, 'bracket')).toBe(`/t/${TOURNAMENT_ID}?step=generate&d=2&view=bracket`);
    expect(generateScheduleHref(TOURNAMENT_ID, null, 'bracket', { stage: 3 })).toBe(`/t/${TOURNAMENT_ID}?step=generate&view=table`);
    expect(generateScheduleHref(TOURNAMENT_ID, 2, 'bracket', { stage: 3, day: 2 })).toBe(`/t/${TOURNAMENT_ID}?step=generate&d=2&view=bracket&stage=3`);
  });

  it('uses the full row content in the collapsed tooltip', () => {
    expect(scheduleRailTooltip('全齡女子組', { count: 55, range: '12/12 08:00–15:30', status: '排得進 · 已產生' }))
      .toEqual(['全齡女子組', '55 場', '12/12 08:00–15:30', '排得進 · 已產生']);
  });

  it('uses separate narrow memory for the inspection sheet while preserving summary and desktop defaults', () => {
    expect(organizerRailCollapsed({}, usesScheduleRailMemory('generate', 'table'), true)).toBe(true);
    expect(organizerRailCollapsed({}, usesScheduleRailMemory('generate', 'table'), false)).toBe(false);
    expect(organizerRailCollapsed({}, usesScheduleRailMemory('generate', 'summary'), true)).toBe(false);
    expect(organizerRailCollapsed({ narrowScheduleCollapsed: false, collapsed: true }, usesScheduleRailMemory('generate', 'bracket'), true)).toBe(false);
    expect(organizerRailCollapsed({ narrowScheduleCollapsed: false, collapsed: true }, usesScheduleRailMemory('generate', 'summary'), true)).toBe(true);
  });
});
