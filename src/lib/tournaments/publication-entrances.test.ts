// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { PublishControls } from '@/app/(app)/t/[id]/publish/PublishControls';
import publishStyles from '@/app/(app)/t/[id]/publish/publish.module.css';
import PosterPage from '@/app/(app)/t/[id]/publish/poster/page';
import { ScheduleStepView } from '@/app/(app)/t/[id]/schedule-step/ScheduleStepView';
import scheduleStyles from '@/app/(app)/t/[id]/GeneratePanel.module.css';
import { IntroHero } from '@/app/p/[slug]/intro/IntroHero';
import { fixtureSchedule } from '@/lib/divisions/fixtures';
import { loadTournamentRenderSnapshot } from '@/lib/organizer-flow-data';
import { schedulePrerequisites } from '@/lib/schedule-prerequisites';
import { defaultStageConfig } from '@/lib/stages/config';
import { schedulePanelModel } from '@/lib/stages/generate-panel-model';
import { buildGenerateReadiness } from '@/lib/stages/generate-readiness';
import { eventTimestamp } from '@/lib/stages/mapping';
import type { ScoredMatchRecord } from '@/lib/stages/results';
import { buildScheduleOverview, type ScheduleOverview } from '@/lib/stages/schedule-overview';
import { stageOf, teamsOf } from '@/lib/stages/trial-fixtures';
import { EMPTY_TEAM_STAFF } from '@/lib/teams/staff';
import { summarizePublishOverview, type PublishOverview } from './publication-overview';
import { posterSubtitle } from './publication-stats';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/preparation-data', () => ({ loadPreparationData: vi.fn() }));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: async () => ({ id: 'organizer' }) }));
vi.mock('@/lib/organizer-flow-data', () => ({ loadTournamentRenderSnapshot: vi.fn() }));

const actions = { publish: vi.fn(), cancel: vi.fn(), renameSlug: vi.fn(), saveDirectory: vi.fn() };
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const overview: PublishOverview = {
  bracketHref: '/t/tournament-396?step=generate&d=1&view=bracket',
  isPublished: true, publishedAt: null, publicSlug: 'autumn', divisionCount: 1,
  matchCount: 1, playableMatchCount: 1, eventDateLabel: '',
  conflictCount: 0, unplacedMatchCount: 0, scoredMatchCount: 0,
  progress: { total: 1, done: 0, playing: 0, donePercent: 0, playingPercent: 0 },
  divisionMatchCounts: [], divisions: [],
  checklist: { ready: true, passed: 0, total: 0, items: [] },
};

it.each([
  { dates: ['2026-12-12'], expected: '12/12（六）', publicLabel: '12/12' },
  { dates: ['2026-12-13', '2026-12-12'], expected: '12/12（六） – 12/13（日）', publicLabel: '12/12–12/13' },
  { dates: ['2026-12-12', '2026-12-19'], expected: '12/12（六）、12/19（六）', publicLabel: '12/12、12/19' },
  { dates: ['2026-12-12', '2026-12-13', '2026-12-19'], expected: '12/12（六） – 12/13（日）、12/19（六）', publicLabel: '12/12–12/13、12/19' },
  { dates: ['2026-11-30', '2026-12-01'], expected: '11/30（一） – 12/1（二）', publicLabel: '11/30–12/1' },
  { dates: ['2026-12-31', '2027-01-01'], expected: '12/31（四） – 1/1（五）', publicLabel: '12/31–1/1' },
  { dates: [], expected: '', publicLabel: '' },
])('shows publication dates with weekdays and preserves the public label for $dates', async ({ dates, expected, publicLabel }) => {
  const id = '11111111-1111-4111-8111-111111111111';
  const tournament = {
    id, name: '冬季公開賽', venue: '市立體育館', publicSlug: 'winter-open', isPublic: true,
    publishedAt: null, createdAt: '2026-11-01T00:00:00Z', teamCount: 0, stageCount: 0, units: { host: ['主辦測試資料'] },
  };
  const schedule = fixtureSchedule({ courtCount: 1 });
  schedule.days = dates.map((date, index) => ({ ...schedule.days[0], id: `day-${index}`, dayOrder: index + 1, date }));
  const snapshot = { tournament, schedule, teams: [], stages: [], matches: [], revision: 1 };
  vi.mocked(loadTournamentRenderSnapshot).mockResolvedValueOnce(snapshot);
  const summary = summarizePublishOverview({
    snapshot, blockedReason: null, prerequisites: schedulePrerequisites(schedule, null), publicationRetry: null,
    readiness: {
      divisions: [], readyCount: 0, total: 0, temporaryDraw: false,
      courtSharing: { policy: { mode: 'sequential', fillIdleCourts: true }, sharesCourts: false, comparison: null, fillFallback: null },
    },
  });
  const publicHtml = renderToStaticMarkup(createElement(IntroHero, {
    intro: { code: tournament.publicSlug, name: tournament.name, dates },
  }));
  const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html');
  expect(parse(publicHtml).querySelector('small')?.textContent ?? '').toBe(publicLabel);
  expect.soft(summary.eventDateLabel).toBe(expected);
  const expectedSubtitle = expected ? `${expected} · ${tournament.venue}` : tournament.venue;
  expect.soft(posterSubtitle(dates, tournament.venue)).toBe(expectedSubtitle);
  const posterHtml = renderToStaticMarkup(await PosterPage({ params: Promise.resolve({ id }) }));
  const subtitle = parse(posterHtml).querySelector('[aria-label="QR 海報預覽"] h2 + p')?.textContent;
  expect.soft(subtitle).toBe(expectedSubtitle);
  expect(posterHtml).not.toContain('主辦測試資料');

  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(PublishControls, {
      tournamentId: id, tournamentName: tournament.name,
      overview: { ...summary, isPublished: false, checklist: overview.checklist },
      listedInDirectory: null, ...actions,
    })));
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="發布操作"] button')!.click());
    const dialogDate = host.querySelector(`[role="dialog"] .${publishStyles.dateValue}`)?.textContent;
    expect.soft(dialogDate).toBe(expected || '日期未定');
    if (expected) expect(subtitle).toBe(`${dialogDate} · ${tournament.venue}`);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it.each([true, false])('shows the heading board entrance only when published (published=%s)', async (isPublished) => {
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(PublishControls, {
      tournamentId: 'tournament-396', tournamentName: '秋季公開賽', overview: { ...overview, isPublished },
      listedInDirectory: null, ...actions,
    })));
    const links = [...host.querySelectorAll('a')].filter((link) => (link.querySelector('span')?.textContent ?? link.textContent)?.trim() === '前往主控板');
    expect(links).toHaveLength(isPublished ? 1 : 0);
    for (const link of links) {
      expect(link.getAttribute('href')).toBe('/board/tournament-396');
      expect(link.tabIndex).toBe(0);
    }
    expect(host.textContent).not.toContain('前往記分台');
    expect(host.textContent).toContain('賽事代碼');
    expect(host.textContent).not.toContain('App 賽事代碼');
    // #410 P2: 修改 sits beside the code, published or not.
    const share = host.querySelector('[aria-label="分享給隊伍與觀眾"]')!;
    expect([...share.querySelectorAll('button')].filter(button => button.textContent === '修改')).toHaveLength(1);
    expect(host.querySelector('[aria-label="進度概況"]')).toBeNull();
    const destinations = (container: Element | null) => [...(container?.querySelectorAll('a[target="_blank"]') ?? [])]
      .map(link => [link.textContent, link.getAttribute('href'), link.getAttribute('rel')]);
    const draftLinks = [
      ['公開頁', '/t/tournament-396/public', 'noopener noreferrer'],
      ['賽事介紹頁', '/t/tournament-396/intro/preview', 'noopener noreferrer'],
    ];
    expect(destinations(host.querySelector('[aria-label="發布操作"]'))).toEqual(isPublished ? [] : draftLinks);
    if (isPublished) {
      const prepRows = [...host.querySelectorAll('[aria-label="賽前準備"] li')];
      expect(prepRows.map(row => [...row.querySelectorAll('button, a')]
        .map(control => [control.localName, control.textContent, control.getAttribute('href')]))).toEqual([
        [['button', '列印賽程表', null]],
        [['button', '列印賽程圖', null]],
        [['button', '列印隊伍名單', null]],
        [['button', '列印 QR 海報', null], ['a', '預覽', '/t/tournament-396/publish/poster']],
      ]);
      expect(share.querySelector('a[aria-label="公開連結"]')).not.toBeNull();
      expect(destinations(share)).toEqual([
        ['公開頁', '/p/autumn', 'noopener noreferrer'],
        ['賽事介紹頁', '/p/autumn/intro', 'noopener noreferrer'],
      ]);
      expect(share.textContent).not.toContain('列印 QR 海報');
    } else {
      expect(share.textContent).toBe('分享給隊伍與觀眾賽事代碼autumn修改');
      expect(share.querySelector('a, img')).toBeNull();
      expect([...share.querySelectorAll('button')].map(button => button.textContent)).toEqual(['修改']);
      expect(host.querySelector('[aria-label="發布前檢查"]')).not.toBeNull();
      expect(destinations(host.querySelector('[aria-label="觀眾會看到"]'))).toEqual(draftLinks);
      expect(host.textContent).toContain('發布賽事');
    }
  } finally { await act(async () => root.unmount()); host.remove(); }
});

it('opens and closes cancellation with name confirmation intact', async () => {
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(PublishControls, {
      tournamentId: 'tournament-410', tournamentName: '秋季公開賽', overview, listedInDirectory: true, ...actions,
    })));
    const cancel = host.querySelector<HTMLButtonElement>('[aria-label="取消賽事"] button')!;
    await act(async () => cancel.click());
    const dialog = host.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain('請輸入完整名稱以確認');
    expect(dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(true);
    const back = [...dialog.querySelectorAll('button')].find(button => button.textContent === '返回')!;
    await act(async () => back.click());
    expect(host.querySelector('[role="dialog"]')).toBeNull();
  } finally { await act(async () => root.unmount()); host.remove(); }
});

it.each([true, false])('uses the same stored rows in schedule and publication (bye=%s)', async (hasBye) => {
  const tournamentId = 'tournament-bye';
  const schedule = fixtureSchedule({ courtCount: 2 });
  const [open, senior] = schedule.divisions = [
    { ...schedule.divisions[0], name: '公開組' },
    { ...schedule.divisions[0], id: 'senior', name: '全齡組', divisionOrder: 2 },
  ];
  const stages = [
    stageOf('swiss', 1, '預賽', 'swiss', { ...defaultStageConfig('swiss'), roundCount: hasBye ? 2 : 1 }, open.id),
    stageOf('round-robin', 1, '預賽', 'round_robin', defaultStageConfig('round_robin'), senior.id),
  ];
  const teams = [open, senior].flatMap(({ id }, index) => teamsOf(index === 0 && hasBye ? 3 : 2, index + 1)
    .map((team, teamIndex) => ({
      ...team, org: team.org ?? null, seed: team.seed ?? null, divisionId: id, teamNo: teamIndex + 1, ...EMPTY_TEAM_STAFF,
    })));
  const row: ScoredMatchRecord = {
    id: 'swiss-1', stageId: 'swiss', matchKey: 'swiss:r1:m1', roundNo: 1, groupNo: null,
    teamAId: teams[0].id, teamBId: teams[1].id, scoreA: 13, scoreB: 4, endScores: null,
    matchNo: 1, courtNo: 1, scheduledAt: eventTimestamp(schedule.days[0].date, 540),
    status: 'done', conditional: false, exactTime: true,
  };
  const unplaced = { courtNo: null, scheduledAt: null, matchNo: null, scoreA: null, scoreB: null, status: 'pending' } as const;
  const reserved = { ...row, ...unplaced, id: 'reserved', matchKey: 'swiss:r2:m1', roundNo: 2, teamAId: null, teamBId: null };
  const bye = { ...row, ...unplaced, id: 'bye', matchKey: 'swiss:r1:m2', teamAId: teams[2].id, teamBId: null };
  const ordinary: ScoredMatchRecord = {
    ...row, id: 'rr-1', stageId: 'round-robin', matchKey: 'rr:g1:r1:m1', matchNo: 2, courtNo: 2,
    teamAId: teams.at(-2)!.id, teamBId: teams.at(-1)!.id, scoreA: null, scoreB: null, status: 'pending',
  };
  const matches = [row, reserved, ...(hasBye ? [bye] : []), ordinary];
  const input = { tournamentId, schedule, teams, stages, matches, drawSnapshots: {} };
  const readiness = buildGenerateReadiness(input);
  const scheduleOverview = buildScheduleOverview({ ...input, readiness });
  const scheduled = (view: ScheduleOverview, divisionId: string | null) => new DOMParser().parseFromString(
    renderToStaticMarkup(createElement(ScheduleStepView, {
      tournamentId, overview: view, model: schedulePanelModel(view, tournamentId, divisionId, { isPublished: false }),
      reorderDisabled: false, onHelp: vi.fn(), onMove: vi.fn(), renderButton: () => null, renderRowButton: () => null,
    })), 'text/html',
  );
  const included = hasBye ? '（含輪空 1 場）' : '';
  expect(scheduled(scheduleOverview, null).querySelector(`.${scheduleStyles.pageCount}`)?.textContent)
    .toBe(`${matches.length} 場${included}`);
  const openSchedule = scheduled(scheduleOverview, open.id);
  expect(openSchedule.querySelector(`.${scheduleStyles.pageCount}`)?.textContent).toBe(`${matches.length - 1} 場${included}`);
  const stageCard = openSchedule.querySelector(`.${scheduleStyles.stageCard}`)!;
  expect(stageCard.querySelector(`.${scheduleStyles.stageCount}`)?.textContent).toBe(String(matches.length - 1));
  expect(stageCard.textContent?.match(/（含輪空 \d+ 場）/g) ?? []).toEqual(included ? [included] : []);
  expect(scheduled(scheduleOverview, senior.id).querySelector(`.${scheduleStyles.pageCount}`)?.textContent).toBe('1 場');

  const previewInput = { ...input, matches: [] };
  const preview = buildScheduleOverview({ ...previewInput, readiness: buildGenerateReadiness(previewInput) });
  expect(preview.matchCount).toBeGreaterThan(0);
  expect(scheduled(preview, open.id).querySelector(`.${scheduleStyles.pageCount}`)?.textContent)
    .toBe(`${preview.divisions[0].matchCount} 場`);
  expect(scheduled(preview, null).body.textContent).not.toContain('含輪空');

  const tournament = {
    id: tournamentId, name: '秋季公開賽', venue: null, publicSlug: 'autumn', isPublic: false,
    publishedAt: null, createdAt: '2026-11-01T00:00:00Z', teamCount: teams.length, stageCount: stages.length, units: {},
  };
  const publishOverview = summarizePublishOverview({
    snapshot: { tournament, schedule, teams, stages, matches, revision: 1 }, readiness, blockedReason: null,
    prerequisites: schedulePrerequisites(schedule, null), publicationRetry: null,
  });
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const props = { tournamentId, tournamentName: tournament.name, listedInDirectory: null, ...actions };
  try {
    await act(async () => root.render(createElement(PublishControls, { ...props, overview: publishOverview })));
    expect(host.querySelector('[aria-label="發布前檢查"]')?.textContent)
      .toContain(hasBye ? '公開組 需出賽 1 場、全齡組 1 場' : '公開組 1 場、全齡組 1 場');
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="發布操作"] button')!.click());
    const tiles = host.querySelectorAll(`[role="dialog"] .${publishStyles.tile}`);
    expect(tiles[1]?.textContent).toBe(hasBye ? '需出賽2場' : '場次2');

    await act(async () => root.render(createElement(PublishControls, { ...props, overview: { ...publishOverview, isPublished: true } })));
    const cancelSection = host.querySelector('[aria-label="取消賽事"]')!;
    const clear = `全部 ${matches.length} 場賽程${included}，其中 1 場有比分`;
    expect(cancelSection.querySelector('p')?.textContent).toBe(`公開頁下架；清除${clear}；保留日期、場地、組別、隊伍、階段。無法復原。`);
    await act(async () => cancelSection.querySelector('button')!.click());
    const impacts = [...host.querySelectorAll('[role="dialog"] li')].map((item) => item.textContent);
    expect(impacts).toContain(`清除：${clear}`);
  } finally { await act(async () => root.unmount()); host.remove(); }
});

it('shows the affected division in the roster check and disables publication', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const detail = '請重新產生「男子組」的賽程。';
  try {
    await act(async () => root.render(createElement(PublishControls, {
      tournamentId: 'tournament-396', tournamentName: '秋季公開賽', listedInDirectory: null, ...actions,
      overview: {
        ...overview, isPublished: false, checklist: {
          ready: false, passed: 0, total: 1, items: [{
            key: 'roster-schedule', label: '名單與賽程一致', ready: false, detail,
            href: '/t/tournament-396?step=generate&d=1', linkLabel: '前往產生賽程',
          }],
        },
      },
    })));
    const check = host.querySelector('[aria-label="發布前檢查"] li');
    expect(check?.querySelector('[role="status"]')?.textContent).toBe(detail);
    expect(check?.querySelector('a')?.getAttribute('href')).toBe('/t/tournament-396?step=generate&d=1');
    expect(host.querySelector<HTMLButtonElement>('[aria-label="發布操作"] button')?.disabled).toBe(true);
  } finally { await act(async () => root.unmount()); host.remove(); }
});

it('asks for a refresh after STALE and keeps all three accepted checklist rows', async () => {
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  const publish = vi.fn().mockResolvedValue({ error: '賽程已變更，請重新整理後再發布。', savedAt: null });
  try {
    await act(async () => root.render(createElement(PublishControls, {
      tournamentId: 'tournament-396', tournamentName: '秋季公開賽', overview: {
        ...overview, isPublished: false, checklist: {
          ready: true, passed: 3, total: 3,
          items: (['generate-check', 'division-matches', 'schedule-conflicts'] as const).map(key => ({
            key, label: key, ready: true, detail: key, href: '/schedule', linkLabel: '前往賽程表',
          })),
        },
      },
      listedInDirectory: null, ...actions, publish,
    })));
    const bar = host.querySelector('[aria-label="發布操作"]')!;
    const trigger = bar.querySelector<HTMLButtonElement>('button')!;
    await act(async () => trigger.click());
    const dialog = host.querySelector('[role="dialog"]')!;
    await act(async () => dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    await act(async () => dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
    expect(publish).toHaveBeenCalledTimes(1);
    expect(trigger.disabled).toBe(true);
    expect(host.querySelector('[aria-label="發布前檢查"]')?.textContent).toContain('3／3 通過');
    expect(host.querySelector('#publish-blocked-reason')?.textContent).toBe('請重新整理後再發布');
    expect(bar.textContent).toContain('請重新整理後再發布');
    expect(host.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect([...host.querySelectorAll('button')].filter(button => button.textContent?.trim() === '重新整理')).toHaveLength(1);
    expect(host.textContent).not.toContain('資料已過時，請重新整理');
    expect(host.textContent).not.toContain('請先完成所有發布前檢查項目');
  } finally { await act(async () => root.unmount()); host.remove(); }
});
