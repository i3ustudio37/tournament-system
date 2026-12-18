// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { boardFixture } from '@/app/style-check/board/fixture';
import type { StartAllResult } from '@/app/(app)/t/[id]/scoring/actions';
import type { BoardData } from './model';

const { startAllMatches, refresh } = vi.hoisted(() => ({ startAllMatches: vi.fn(), refresh: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }), useSearchParams: () => new URLSearchParams() }));
vi.mock('@/app/(app)/t/[id]/scoring/actions', () => ({ saveScore: vi.fn(), setMatchStart: vi.fn(), forfeitMatch: vi.fn() }));
vi.mock('@/app/(board)/board/[id]/actions', () => ({ startBoardMatches: startAllMatches, applyCalls: vi.fn(), setCourtDisabled: vi.fn() }));
vi.mock('@/app/(board)/board/[id]/CourtFire', () => ({ CourtFire: () => null }));
vi.mock('@/app/(board)/board/[id]/OpsTab', () => ({ OpsTab: () => null }));
vi.mock('@/app/(board)/board/[id]/InfoTab', () => ({ InfoTab: () => null }));
vi.mock('@/app/(board)/board/[id]/Announcements', () => ({ Announcements: () => null }));
import { Board } from '@/app/(board)/board/[id]/Board';

it('locks before response, projects partial success, retries the rest and respects newer snapshots', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const fixture = boardFixture(16);
  const extra = fixture.matches.find((match) => match.boardStatus === 'no' && match.court === 13)!;
  const base: BoardData = {
    ...fixture,
    matches: fixture.matches.map((match) => match.id === extra.id ? { ...match, boardStatus: 'wt' } : match),
  };
  const waiting = base.matches.filter(({ boardStatus }) => boardStatus === 'wt').sort((a, b) => a.court! - b.court!);
  const [first, second] = waiting;
  const render = (data: BoardData) => act(async () => root.render(createElement(Board, {
    data, tournamentId: data.tournamentId, features: { announce: false, courtDisable: false },
  })));
  const button = (label: string) => [...host.querySelectorAll('button')].find((el) => el.textContent?.trim() === label)!;
  const dialog = () => host.querySelector<HTMLElement>('[role=dialog]')!;
  const court = () => host.querySelector(`[data-court="${first.court}"]`);
  const scheduleRow = () => host.querySelector(`[data-match="${first.id}"]`);
  const changed = (revision: number, patch: Partial<typeof first>) => ({
    ...base, revision, matches: base.matches.map((match) => match.id === first.id ? { ...match, ...patch } : match),
  });
  const actualStartedAt = new Date(base.renderedAt).toISOString();
  let finish!: (result: StartAllResult) => void;
  startAllMatches.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  try {
    await render(base);
    await act(async () => button('全部開始').click());
    const titles = [...dialog().querySelectorAll('[class*="startRow"] [class*="group"] > span:last-child')].map((title) => title.textContent);
    expect(titles).toEqual(waiting.map(({ startRoundLabel }) => startRoundLabel));
    expect(titles).toContain('第 3 輪');
    expect(titles.some((title) => title?.startsWith('·'))).toBe(false);
    const submit = button(`開始（${waiting.length} 場）`);
    await act(async () => { submit.click(); submit.click(); });
    expect(startAllMatches).toHaveBeenCalledOnce();
    expect(button(`開始中（${waiting.length} 場）`).disabled).toBe(true);
    expect(dialog().getAttribute('aria-busy')).toBe('true');
    expect([...dialog().querySelectorAll('input, button')].every((el) => el.matches(':disabled'))).toBe(true);
    await act(async () => dialog().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(dialog()).not.toBeNull();

    await act(async () => finish({
      started: [{ matchId: first.id, actualStartedAt, revision: base.revision + 1 }],
      failed: { matchId: second.id, error: '資料已變動' },
    }));
    expect(dialog().textContent).toContain('進行中');
    expect(dialog().textContent).toContain('資料已變動');
    expect(court()?.getAttribute('data-state')).toBe('lv');
    expect(scheduleRow()?.textContent).toContain('進行中');
    await render({ ...base });
    expect(court()?.getAttribute('data-state')).toBe('lv');

    startAllMatches.mockResolvedValueOnce({ started: [], failed: null });
    await render({ ...base, matches: base.matches.map((match) => match.id === second.id
      ? { ...match, boardStatus: 'lv', status: 'playing', actualStartedAt } : match) });
    await act(async () => button(`開始（${waiting.length - 2} 場）`).click());
    const retryForm: FormData = startAllMatches.mock.calls[1][0];
    const retryMatches: { matchId: string }[] = JSON.parse(String(retryForm.get('matches')));
    expect(retryMatches.map(({ matchId }) => matchId)).toEqual(waiting.slice(2).map(({ id }) => id));
    expect(dialog()).toBeNull();
    await render(changed(base.revision + 2, { boardStatus: 'dn', status: 'done', scoreA: 13, scoreB: 11 }));
    expect(court()?.getAttribute('data-state')).not.toBe('lv');
    expect(scheduleRow()?.textContent).not.toContain('進行中');
    await render({ ...base });
    expect(court()?.getAttribute('data-state')).toBe('wt');
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it('confirms a whole selected batch and clears the check when the selection changes', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const data = boardFixture(16);
  const count = data.matches.filter(({ boardStatus }) => boardStatus === 'wt').length;
  const pending = {
    status: 'needs_confirmation', revision: data.revision, warningKey: 'batch-rest',
    warnings: [{ message: '甲隊在第 4 場後休息不足，最早 23:10 可開始', earliestStartAt: '2099-12-06T15:10:00Z' }],
  };
  startAllMatches.mockClear().mockResolvedValueOnce(pending).mockResolvedValueOnce({ ...pending, warningKey: 'reduced' })
    .mockResolvedValueOnce({ started: [], failed: null });
  const button = (label: string) => [...host.querySelectorAll('button')].find((element) => element.textContent?.trim() === label)!;
  const checkbox = () => host.querySelector<HTMLInputElement>('input[aria-label="我已確認以上情況，仍要開始"]')!;
  try {
    await act(async () => root.render(createElement(Board, { data, tournamentId: data.tournamentId, features: { announce: false, courtDisable: false } })));
    await act(async () => button('全部開始').click());
    await act(async () => button(`開始（${count} 場）`).click());
    expect(button(`開始（${count} 場）`).disabled).toBe(true);
    expect(startAllMatches).toHaveBeenCalledOnce();
    const oneCourt = host.querySelector<HTMLInputElement>('[role="dialog"] input[aria-label^="場地 "]')!;
    expect(checkbox().compareDocumentPosition(oneCourt) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await act(async () => checkbox().click());
    await act(async () => oneCourt.click());
    expect(checkbox()).toBeNull();
    await act(async () => button(`開始（${count - 1} 場）`).click());
    expect(startAllMatches.mock.calls[1][0].get('warningKey')).toBeNull();
    expect(checkbox().checked).toBe(false);
    await act(async () => checkbox().click());
    await act(async () => button(`開始（${count - 1} 場）`).click());
    expect(startAllMatches.mock.calls[2][0].get('warningKey')).toBe('reduced');
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
