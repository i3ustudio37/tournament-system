import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { buildMatchViews, type MatchView } from '@/app/(app)/t/[id]/schedule/model';
import { PublicNowNext } from '@/app/p/[slug]/PublicNowNext';
import { NowTab as PhoneNowTab } from '@/app/p/[slug]/phone/now/NowTab';
import { clone, match, twoDivisions } from '@participant/__fixtures__/snapshots';
import { formatNowSlot, selectNowRounds } from '@participant/model/now';
import type { PublicMatchV1, PublicTournamentV1 } from '@contract/v1';

import { selectPublicNowNext, selectPublicNowRounds } from './priority';
import { fixtureBoard } from './contract-fixture';

function view(
  id: string,
  overrides: Partial<MatchView> = {},
): MatchView {
  return {
    id,
    ref: `stage-1:${id}`,
    stageId: 'stage-1',
    matchKey: id,
    stageName: '決賽',
    matchNo: 1,
    matchNoLabel: '場次 1',
    divisionOrder: 1,
    divisionName: '公開組',
    divisionLabel: '組別 1 · 公開組',
    roundNo: 1,
    label: '第 1 輪第 1 場',
    fullLabel: '場次 1 · 決賽 · 第 1 輪第 1 場',
    teamA: '甲隊',
    teamB: '乙隊',
    byeLine: '輪空，直接晉級',
    status: '未開始',
    statusTone: 'neutral',
    availability: { kind: 'ready' },
    scoreEntry: {
      teamAId: 'team-a',
      teamBId: 'team-b',
      mode: 'timed',
      pointsToWin: 13,
      endsLimit: 0,
      scoreA: null,
      scoreB: null,
      endScores: null,
      status: 'pending',
    },
    conditional: false,
    conflicted: false,
    walkover: false,
    reserved: false,
    court: 1,
    minute: 540,
    timeLabel: '09:00',
    actualClock: null,
    timing: null,
    overdueWindow: null,
    startTime: '09:00',
    exactTime: true,
    ...overrides,
  };
}

function legacyViewsWithTimestamps(
  views: MatchView[],
  days = [{ date: '2026-09-24', dayOrder: 1 }],
) {
  return selectPublicNowRounds(views, {
    matches: views.map(({ id, minute }) => ({
      id,
      scheduledAt: minute === null ? null
        : new Date(Date.parse(`${days[0].date}T00:00:00+08:00`) + minute * 60_000).toISOString(),
    })),
    days,
    divisions: [],
    stages: [],
    timeZone: 'Asia/Taipei',
  });
}

describe('selectPublicNowNext', () => {
  it('shows the match number in the public now and next cards', () => {
    const html = renderToStaticMarkup(createElement(PublicNowNext, {
      now: [],
      next: [view('next')],
    }));

    expect(html).toContain('場次 1 · 決賽');
  });

  it('projects a playing match into now without rebuilding its view', () => {
    const playing = view('playing', {
      status: '3 : 2',
      statusTone: 'info',
      scoreEntry: {
        ...view('base').scoreEntry,
        scoreA: 3,
        scoreB: 2,
        status: 'playing',
      },
    });

    const projection = selectPublicNowNext([playing]);

    expect(projection).toEqual({ now: [playing], next: [] });
    expect(projection.now[0]).toBe(playing);
  });

  it('uses the raw playing status and ready availability for now', () => {
    const displayOnly = view('display-only', { status: '進行中' });
    const waitingPlaying = view('waiting-playing', {
      status: '進行中',
      availability: { kind: 'waiting', reason: '等待前場', dependencies: [] },
      scoreEntry: { ...view('base').scoreEntry, status: 'playing' },
    });

    const projection = selectPublicNowNext([displayOnly, waitingPlaying]);

    expect(projection.now).toEqual([]);
    expect(projection.next).toEqual([displayOnly]);
  });

  it('projects a placed ready pending match into next and preserves its estimated time', () => {
    const estimated = view('estimated', {
      minute: 615,
      court: 3,
      timeLabel: '約 10:15',
      startTime: '10:15',
      exactTime: false,
    });

    const projection = selectPublicNowNext([estimated]);

    expect(projection).toEqual({ now: [], next: [estimated] });
    expect(projection.next[0]).toBe(estimated);
    expect(projection.next[0]).toMatchObject({
      minute: 615,
      court: 3,
      timeLabel: '約 10:15',
      exactTime: false,
    });
  });

  it('excludes done, walkover, waiting, and unplaced matches', () => {
    const done = view('done', {
      availability: { kind: 'done' },
      scoreEntry: { ...view('base').scoreEntry, status: 'done' },
    });
    const walkover = view('walkover', {
      availability: { kind: 'bye', winnerTeamId: 'team-a' },
      walkover: true,
    });
    const waiting = view('waiting', {
      availability: { kind: 'waiting', reason: '等待前場', dependencies: [] },
    });
    const missingCourt = view('missing-court', { court: null });
    const missingTime = view('missing-time', { minute: null, timeLabel: null });

    expect(
      selectPublicNowNext([done, walkover, waiting, missingCourt, missingTime]),
    ).toEqual({ now: [], next: [] });
  });

  it('excludes Swiss reservations from public now and next', () => {
    const reservedNext = view('reserved-next', { reserved: true });
    const reservedNow = view('reserved-now', {
      reserved: true,
      scoreEntry: { ...view('base').scoreEntry, status: 'playing' },
    });

    expect(selectPublicNowNext([reservedNext, reservedNow])).toEqual({ now: [], next: [] });
  });

  it('keeps only the earliest ready next match for each court without mutating the input', () => {
    const views = [
      view('z-late', { minute: 600, court: 1 }),
      view('z-court', { minute: 540, court: 2 }),
      view('b-id', { minute: 540, court: 1 }),
      view('a-id', { minute: 540, court: 1 }),
    ];

    const projection = selectPublicNowNext(views);

    expect(projection.next.map((match) => match.id)).toEqual(['a-id', 'z-court']);
    expect(views.map((match) => match.id)).toEqual([
      'z-late',
      'z-court',
      'b-id',
      'a-id',
    ]);
    expect(projection.next).toHaveLength(2);
  });
});

describe('PublicNowNext', () => {
  it('does not invent a zero score before the current result is recorded', () => {
    const playing = view('playing', {
      status: '進行中',
      scoreEntry: {
        ...view('base').scoreEntry,
        status: 'playing',
      },
    });

    const html = renderToStaticMarkup(
      createElement(PublicNowNext, { now: [playing], next: [] }),
    );

    expect(html).toContain('aria-label="目前比分 — 比 —"');
    expect(html).toContain('>—</strong>');
    expect(html).not.toContain('目前比分 0 比 0');
  });

  it('labels an estimated next-match time without relying on color alone', () => {
    const estimated = view('estimated-next', {
      minute: 580,
      timeLabel: '約 09:40',
      startTime: '09:40',
      exactTime: false,
    });

    const html = renderToStaticMarkup(
      createElement(PublicNowNext, { now: [], next: [estimated] }),
    );

    expect(html).toContain('aria-label="預估開賽時間 約 09:40"');
    expect(html).toContain('約 09:40');
    expect(html).toContain('估算');
  });

  it('shows the scheduled date and day order for fixtures on a later event day', () => {
    const nextDay = view('next-day', {
      minute: 1980,
      timeLabel: '09:00',
      startTime: '09:00',
    });
    const eventDays = [
      { date: '2026-09-24', dayOrder: 1 },
      { date: '2026-09-25', dayOrder: 2 },
    ];
    const html = renderToStaticMarkup(
      createElement(PublicNowNext, {
        ...legacyViewsWithTimestamps([nextDay], eventDays),
        eventDays,
      }),
    );

    expect(html).toContain('第 2 天 · 2026 年 9 月 25 日');
    expect(html).toContain('09:00');
  });
});

describe('selectPublicNowRounds', () => {
  const playing = (id: string, overrides: Partial<MatchView> = {}) => view(id, {
    scoreEntry: { ...view('base').scoreEntry, status: 'playing' },
    ...overrides,
  });

  it('lists every match being played in court order, then minute, then id', () => {
    const views = [
      playing('court-3', { court: 3, minute: 540 }),
      playing('unplaced', { court: null, minute: 540 }),
      playing('court-1-late', { court: 1, minute: 600 }),
      playing('court-1-b', { court: 1, minute: 540 }),
      playing('court-1-a', { court: 1, minute: 540 }),
    ];

    expect(legacyViewsWithTimestamps(views).now.map((match) => match.id)).toEqual([
      'court-1-a', 'court-1-b', 'court-1-late', 'court-3', 'unplaced',
    ]);
    expect(views.map((match) => match.id)[0]).toBe('court-3');
  });

  it('takes the earliest unstarted time slot as the next round, in court order', () => {
    const views = [
      view('later-court-1', { minute: 655, court: 1 }),
      view('slot-court-4', { minute: 595, court: 4 }),
      view('slot-court-2', { minute: 595, court: 2 }),
      playing('live-court-1', { minute: 595, court: 1 }),
      view('done', { minute: 540, court: 3, availability: { kind: 'done' }, scoreEntry: { ...view('base').scoreEntry, status: 'done' } }),
      view('waiting-early', { minute: 500, court: 5, availability: { kind: 'waiting', reason: '等待前場', dependencies: [] } }),
      view('walkover-early', { minute: 500, court: 6, walkover: true }),
      view('reserved-early', { minute: 500, court: 7, reserved: true }),
      view('unplaced-early', { minute: 500, court: null }),
    ];

    const rounds = legacyViewsWithTimestamps(views);

    expect(rounds.now.map((match) => match.id)).toEqual(['live-court-1']);
    expect(rounds.next.map((match) => match.id)).toEqual(['slot-court-2', 'slot-court-4']);
  });

  it('keeps a match left over from an earlier slot as the next round', () => {
    const rounds = legacyViewsWithTimestamps([
      view('on-time', { minute: 655, court: 1 }),
      view('left-over', { minute: 595, court: 2 }),
    ]);

    expect(rounds.next.map((match) => match.id)).toEqual(['left-over']);
  });

  it('returns nothing to start once every match has started or finished', () => {
    expect(legacyViewsWithTimestamps([playing('only', { court: 1 })]).next).toEqual([]);
    expect(legacyViewsWithTimestamps([])).toMatchObject({ now: [], next: [], pendingSwiss: [] });
  });
});

describe('PublicNowNext sections', () => {
  const html = (now: MatchView[], next: MatchView[]) =>
    renderToStaticMarkup(createElement(PublicNowNext, { ...legacyViewsWithTimestamps(next), now, next }));

  it('heads the tab with 進行中 n and the earliest scheduled date and time', () => {
    const markup = html(
      [view('live', { scoreEntry: { ...view('base').scoreEntry, status: 'playing', scoreA: 9, scoreB: 7 } })],
      [view('next', { timeLabel: '約 10:50', exactTime: false, minute: 650 })],
    );

    expect(markup.replace(/<[^>]+>/g, '')).toContain('進行中 1');
    expect(markup).toContain('接下來已排定的場次');
    expect(markup).toContain('9/24（四） · 約 10:50');
    expect(markup).not.toContain('現場焦點');
  });

  it('writes each match as two compact lines: meta and status, then teams around the score', () => {
    const live = view('live', {
      court: 4,
      matchNoLabel: '場次 10',
      actualClock: '10:01',
      scoreEntry: { ...view('base').scoreEntry, teamAId: 'team-a', teamBId: 'team-b', status: 'playing', scoreA: 6, scoreB: 6 },
    });
    const markup = html([live], []);
    const compact = markup.match(/<div class="[^"]*compactFixture[^"]*">([\s\S]*?)<div class="[^"]*matchCard/)?.[1] ?? '';
    const [meta = '', teams = ''] = compact.split(/<div class="[^"]*compactTeams[^"]*">/);

    expect(meta.replace(/<[^>]+>/g, '')).toBe('場地 4公開組 · 場次 10 · 實際 10:01進行中');
    expect(teams).toMatch(/<span[^>]*data-team-id="team-a"[^>]*>甲隊<\/span><strong[^>]*aria-label="目前比分 6 比 6"[^>]*><span>6<\/span><span aria-hidden="true">:<\/span><span>6<\/span><\/strong><span[^>]*data-team-id="team-b"[^>]*>乙隊<\/span>/);
    expect(markup).toContain('data-my-team-row');
  });

  it('shows vs instead of a score for the next round', () => {
    const markup = html([], [view('next')]);
    const compact = markup.match(/compactTeams[\s\S]*?<\/div>/)?.[0] ?? '';

    expect(compact).toContain('>vs</span>');
    expect(compact).not.toContain('目前比分');
    expect(markup.replace(/<[^>]+>/g, '')).toContain('進行中 0');
    expect(markup).toContain('目前沒有進行中的比賽。');
  });

  it('keeps the rows in the order it is given', () => {
    const markup = html([], [
      view('court-2', { court: 2, teamA: '二號場甲', teamB: '二號場乙' }),
      view('court-5', { court: 5, teamA: '五號場甲', teamB: '五號場乙' }),
    ]);

    expect(markup.indexOf('二號場甲')).toBeLessThan(markup.indexOf('五號場甲'));
  });
});

const SAT_1300 = '2026-12-12T05:00:00Z';
const SAT_1400 = '2026-12-12T06:00:00Z';
const SAT_1500 = '2026-12-12T07:00:00Z';
const SUN_0830 = '2026-12-13T00:30:00Z';
const swiss2 = match({ id: 'r2', reserved: true, roundNo: 2, scheduledAt: SAT_1400, teamAId: null, teamBId: null });
const swiss3 = { ...swiss2, id: 'r3', roundNo: 3, scheduledAt: SAT_1500 };
const publicPlaying = match({ id: 'r1', status: 'playing', scheduledAt: SAT_1300 });
const openMissing = match({ id: 'ko', stageId: 'stage-ko', scheduledAt: SAT_1500, teamBId: null });
const allAges = match({ id: 'all-ages', stageId: 'stage-w', scheduledAt: SUN_0830, courtNo: 2, teamAId: 'team-5', teamBId: 'team-6' });
const under13 = { ...allAges, id: 'u13', stageId: 'stage-u13', scheduledAt: '2026-12-13T08:30:00+08:00', courtNo: 3 };

function decemberSnapshot(matches: PublicMatchV1[], oneDivision = false) {
  const snapshot = oneDivision ? clone() : twoDivisions();
  snapshot.schedule.days.forEach((day, i) => { day.date = `2026-12-${12 + i}`; });
  snapshot.stages[0] = { ...snapshot.stages[0], format: 'swiss', name: '瑞士制' };
  if (!oneDivision) {
    snapshot.schedule.divisions[1].name = '全齡組';
    snapshot.stages[2] = { ...snapshot.stages[2], format: 'swiss', name: '瑞士制' };
    snapshot.schedule.divisions.push({ ...snapshot.schedule.divisions[1], id: 'div-u13', divisionOrder: 3, name: 'U13' });
    snapshot.stages.push({ ...snapshot.stages[2], id: 'stage-u13', divisionId: 'div-u13', format: 'round_robin', name: '循環' });
  }
  snapshot.matches = matches;
  snapshot.readAt = '2026-12-12T05:30:00Z';
  return snapshot;
}

function selectDesktop(snapshot: PublicTournamentV1) {
  const views = snapshot.matches.map((record) => {
    const stage = snapshot.stages.find((item) => item.id === record.stageId);
    const divisionName = snapshot.schedule.divisions.find((item) => item.id === stage?.divisionId)?.name;
    return view(record.id, {
      stageId: record.stageId,
      stageName: stage?.name ?? '',
      divisionName: divisionName ?? null,
      reserved: record.reserved,
      roundNo: record.roundNo,
      timeLabel: null,
      minute: null,
      exactTime: record.exactTime,
      court: record.courtNo,
      scoreEntry: { ...view(record.id).scoreEntry, status: record.status },
      availability: record.voided ? { kind: 'void', reason: '作廢' }
        : record.teamAId === null || record.teamBId === null
          ? { kind: 'waiting', reason: '等待前場', dependencies: [] }
          : { kind: 'ready' },
    });
  });
  return selectPublicNowRounds(views, {
    matches: snapshot.matches,
    stages: snapshot.stages,
    days: snapshot.schedule.days,
    divisions: snapshot.schedule.divisions,
    timeZone: snapshot.timeZone,
  });
}

const caseA = [publicPlaying, swiss2, swiss3, openMissing, allAges];
const caseB = [publicPlaying, { ...swiss2, reserved: false, teamAId: 'team-1', teamBId: 'team-2' }, swiss3, openMissing, allAges];
const saturday = '第 1 天 · 12/12（六）';
const sunday = '第 2 天 · 12/13（日）';

describe('F14 shared inputs for App, phone web and public desktop', () => {
  it.each([
    ['A', caseA, false, ['r1'], ['all-ages'], `全齡組 · ${sunday} · 08:30`, '公開組 · 第 2 輪待配對', `${saturday} · 預留時段 14:00`],
    ['B', caseB, false, ['r1'], ['r2'], `公開組 · ${saturday} · 14:00`, '公開組 · 第 3 輪待配對', `${saturday} · 預留時段 15:00`],
    ['C', [allAges, under13], false, [], ['all-ages', 'u13'], `${sunday} · 08:30`, null, null],
    ['D', [swiss2], true, [], [], null, '第 2 輪待配對', '12/12（六） · 預留時段 14:00'],
    ['E', [{ ...publicPlaying, status: 'pending' }, swiss2], true, [], ['r1'], '12/12（六） · 13:00', '第 2 輪待配對', '12/12（六） · 預留時段 14:00'],
  ] as const)('%s keeps playable rows and reservations in their own lists', (scenario, matches, oneDivision, nowIds, nextIds, when, pendingTitle, pendingTime) => {
    const snapshot = decemberSnapshot([...matches], oneDivision);
    const app = selectNowRounds(snapshot);
    const desktop = selectDesktop(snapshot);
    for (const rounds of [app, desktop]) {
      expect(rounds.now.map((row) => row.id)).toEqual(nowIds);
      expect(rounds.next.map((row) => row.id)).toEqual(nextIds);
      expect(rounds.nextSlot ? formatNowSlot(rounds.nextSlot) : null).toBe(when);
      expect(rounds.pendingSwiss ?? []).toEqual(pendingTitle
        ? [{ stageId: 'stage-rr', title: pendingTitle, when: pendingTime }]
        : []);
    }

    const html = [
      renderToStaticMarkup(createElement(PhoneNowTab, { rounds: app })),
      renderToStaticMarkup(createElement(PublicNowNext, { ...desktop, eventDays: snapshot.schedule.days })),
    ];
    for (const markup of html) {
      if (when) {
        expect(markup).toContain('接下來已排定的場次');
        expect(markup).toContain(when);
      } else {
        expect(markup).not.toContain('接下來已排定的場次');
        expect(markup).not.toContain('目前沒有進行中或已就緒的場次');
      }
      if (pendingTitle) {
        expect(markup).toContain(pendingTitle);
        expect(markup).toContain(pendingTime);
        expect(markup).not.toContain('data-match-id="r3"');
      }
      if (scenario === 'C') {
        expect(markup).toContain('全齡組');
        expect(markup).toContain('U13');
        expect(markup).not.toContain(`全齡組 · ${sunday}`);
      }
    }
    if (scenario === 'D') expect(app.state).toBe('waiting');
  });

  it('uses the earliest usable reservation in each smallest Swiss round', () => {
    const snapshot = decemberSnapshot([
      { ...swiss2, id: 'later', scheduledAt: SAT_1500 },
      { ...swiss2, id: 'missing', scheduledAt: null },
      { ...swiss2, id: 'bad-round', roundNo: NaN },
      { ...swiss2, id: 'void', roundNo: 1, voided: true },
      { ...swiss2, id: 'already-started', roundNo: 1, status: 'playing' },
      { ...swiss2, id: 'actual-start', roundNo: 1, actualStartedAt: SAT_1300 },
      { ...swiss2, id: 'not-swiss', stageId: 'stage-ko' },
      { ...swiss2, id: 'other-stage', stageId: 'stage-w', scheduledAt: 'invalid' },
      swiss2,
    ]);
    const expected = [
      { stageId: 'stage-rr', title: '公開組 · 第 2 輪待配對', when: `${saturday} · 預留時段 14:00` },
      { stageId: 'stage-w', title: '全齡組 · 第 2 輪待配對', when: '時間待定' },
    ];
    expect(selectNowRounds(snapshot).pendingSwiss).toEqual(expected);
    expect(selectDesktop(snapshot).pendingSwiss).toEqual(expected);
  });

  it.each([1, 2])('keeps the mixed-precision heading exact when the estimated row is on court %s', (estimatedCourt) => {
    const snapshot = decemberSnapshot([
      { ...allAges, id: 'estimated', exactTime: false, courtNo: estimatedCourt },
      { ...allAges, id: 'exact', courtNo: 3 - estimatedCourt },
    ]);
    for (const exact of [true, false]) {
      snapshot.matches[1].exactTime = exact;
      const app = selectNowRounds(snapshot);
      const desktop = selectDesktop(snapshot);
      const when = `全齡組 · ${sunday} · ${exact ? '' : '約 '}08:30`;
      expect(app.nextWhen).toBe(when);
      expect(desktop.nextSlot).toEqual(app.nextSlot);
      for (const html of [
        renderToStaticMarkup(createElement(PhoneNowTab, { rounds: app })),
        renderToStaticMarkup(createElement(PublicNowNext, desktop)),
      ]) {
        expect(html).toContain(when);
        expect(html.match(/約 08:30/g)).toHaveLength(1);
      }
    }
  });

  it('uses raw scheduledAt when actual schedule views have no eventDate and minute is null', () => {
    const board = fixtureBoard();
    const snapshot = decemberSnapshot([allAges, openMissing, { ...allAges, id: 'later', scheduledAt: '2026-12-13T03:00:00Z' }]);
    const raw = snapshot.matches.map((record) => ({ ...record, stageId: 'stage-rr' }));
    snapshot.matches = raw;
    const views = buildMatchViews({
      stages: board.stages,
      matches: raw,
      teamNames: new Map(snapshot.teams.map((team) => [team.id, team.name])),
      divisions: snapshot.schedule.divisions,
      eventDate: null,
      conflictRefs: new Set(),
    });
    expect(views.every((row) => row.minute === null)).toBe(true);
    const desktop = selectPublicNowRounds(views, {
      matches: raw, stages: snapshot.stages, divisions: snapshot.schedule.divisions,
      days: [...snapshot.schedule.days].reverse(), timeZone: snapshot.timeZone,
    });
    const app = selectNowRounds(snapshot);
    expect(desktop.next.map((row) => row.id)).toEqual(['all-ages']);
    expect(desktop.nextSlot).toEqual(app.nextSlot);
    expect(desktop.matchDates.get('all-ages')).toBe('2026-12-13');
  });
});
