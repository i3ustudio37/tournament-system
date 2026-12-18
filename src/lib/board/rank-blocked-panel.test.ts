// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MatchPanel } from '@/app/(board)/board/[id]/MatchPanel';
import { boardFixture, fixtureNow } from '@/app/style-check/board/fixture';
import { RANK_CONFIRM_COPY, rankBlockedMessage } from './rank-confirm';
import { shortMatchNo, type BoardMatch } from './model';

const mocks = vi.hoisted(() => ({ save: vi.fn(), rollback: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/app/(board)/board/[id]/actions', () => ({ applyCalls: vi.fn(), cancelBoardCall: vi.fn(), rollbackBoardScore: mocks.rollback, voidBoardResult: vi.fn() }));
vi.mock('@/app/(app)/t/[id]/scoring/actions', () => ({ saveScore: mocks.save, setMatchStart: vi.fn(), forfeitMatch: vi.fn() }));
vi.mock('@/app/(app)/t/[id]/schedule/actions', () => ({ adjustMatch: vi.fn() }));
vi.mock('@/components/ProductDialog', () => ({ ProductDialog: ({ title, children, footer, error }: { title: ReactNode; children?: ReactNode; footer?: ReactNode; error?: string }) => createElement('section', { role: 'dialog' }, title, children, error, footer) }));

let host: HTMLDivElement, root: Root;
const data = boardFixture(16);
const done = data.matches.find((m) => m.boardStatus === 'dn')!;
const other = data.matches.find((m) => m.boardStatus === 'dn' && m.id !== done.id)!;
const live = data.matches.find((m) => m.boardStatus === 'lv')!;
const missing = '00000000-0000-4000-8000-0000000000ff';
const error = rankBlockedMessage([{ stageName: '決賽', matchKey: 'se:r1:m1', matchNo: 26 }], false);
beforeEach(() => {
  vi.clearAllMocks();
  mocks.rollback.mockResolvedValue({ ok: false, code: 'blocked_next_stage' });
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
async function render(match: BoardMatch = done) {
  await act(async () => root.render(createElement(MatchPanel, { match, data, now: fixtureNow, offline: false, previewOnly: false, onOffline: vi.fn(), onRefresh: vi.fn(), onClose: vi.fn(), onScoreSaved: vi.fn() })));
}
const buttons = () => [...host.querySelectorAll('button')];
async function click(text: string) { const b = buttons().find((x) => x.textContent === text); expect(b, text).toBeDefined(); await act(async () => b!.click()); }
async function pick(group: number, score: number) { await act(async () => host.querySelectorAll('[role=group]')[group].querySelectorAll('button')[score].click()); }
async function correct() { await render(); await click('更正比分'); await pick(0, 13); await pick(1, 2); await click('儲存更正'); }
const rows = () => [...host.querySelectorAll('[data-rank-blocked] [data-rank-blocked-row]')].map((row) => row.textContent);
const doneRow = (m: BoardMatch) => `${m.court ?? '—'}${shortMatchNo(m)}${m.divisionName}${m.roundLabel}${m.teamA}${m.teamB}已完賽${m.scoreA ?? ''}${m.scoreB ?? ''}`;

describe('MatchPanel U2 blocked list as schedule rows (F4)', () => {
  it('shows the lead and one row per match in the returned order, with court, number, teams, status and score', async () => {
    mocks.save.mockResolvedValue({ error, savedAt: null, blocked: { matches: [{ id: other.id, matchNo: other.matchNo }, { id: done.id, matchNo: done.matchNo }], truncated: false } });
    await correct();
    expect(host.querySelector('[data-rank-blocked] [role=alert]')?.textContent).toBe(RANK_CONFIRM_COPY.blockedLead);
    expect(rows()).toEqual([doneRow(other), doneRow(done)]);
    expect(host.querySelector('[data-rank-blocked] [class*=voidMore]')).toBeNull();
    // The full sentence is not shown on top of the rows; the rest of the blocked state is unchanged.
    expect(host.textContent).not.toContain(error);
    expect(host.textContent).toContain('後續場次已計分，無法更正');
    expect(buttons().find((b) => b.textContent === '儲存更正')).toBeUndefined();
  });
  it('truncated adds the … row', async () => {
    mocks.save.mockResolvedValue({ error, savedAt: null, blocked: { matches: [{ id: other.id, matchNo: other.matchNo }], truncated: true } });
    await correct();
    expect(rows()).toHaveLength(1);
    expect(host.querySelector('[data-rank-blocked] [class*=voidMore]')?.textContent).toBe('…');
  });
  it('a live match shows the schedule label 進行中 and no score', async () => {
    mocks.save.mockResolvedValue({ error, savedAt: null, blocked: { matches: [{ id: live.id, matchNo: live.matchNo }], truncated: false } });
    await correct();
    expect(rows()).toEqual([`${live.court ?? '—'}${shortMatchNo(live)}${live.divisionName}預賽 · 第 3 輪${live.teamA}${live.teamB}進行中`]);
  });
  it('a match missing from the board shows only its number, or — without one', async () => {
    mocks.save.mockResolvedValue({ error, savedAt: null, blocked: { matches: [{ id: missing, matchNo: 99 }, { id: `${missing.slice(0, -1)}e`, matchNo: null }], truncated: false } });
    await correct();
    expect(rows()).toEqual(['—#99', '——']);
  });
  it.each([
    ['blocked list without rows', error],
    ['full unwind', RANK_CONFIRM_COPY.fullUnwind],
    ['unsupported', RANK_CONFIRM_COPY.unsupported],
  ])('a refusal without blocked (%s) still shows the sentence', async (_name, message) => {
    mocks.save.mockResolvedValue({ error: message, savedAt: null });
    await correct();
    expect(host.querySelector('[data-rank-blocked]')).toBeNull();
    expect(host.querySelector('[role=alert]')?.textContent).toBe(message);
  });
  it('no stale rows after resending, after the dialog resend, or after leaving the view', async () => {
    mocks.save.mockResolvedValueOnce({ error, savedAt: null, blocked: { matches: [{ id: other.id, matchNo: other.matchNo }], truncated: false } })
      .mockResolvedValueOnce({ error: RANK_CONFIRM_COPY.fullUnwind, savedAt: null });
    await correct(); expect(rows()).toHaveLength(1);
    await pick(1, 3); expect(host.querySelector('[data-rank-blocked]')).toBeNull();
    await click('儲存更正');
    expect(host.querySelector('[data-rank-blocked]')).toBeNull();
    expect(host.querySelector('[role=alert]')?.textContent).toBe(RANK_CONFIRM_COPY.fullUnwind);
    // Through the confirmation dialog: the resend's rows replace the old ones and a later refusal clears them.
    mocks.save.mockReset();
    mocks.save.mockResolvedValueOnce({ error: null, savedAt: null, confirm: { revision: 41, groups: ['A 組'], swaps: [], relabeled: false } })
      .mockResolvedValueOnce({ error, savedAt: null, blocked: { matches: [{ id: live.id, matchNo: live.matchNo }], truncated: false } });
    await pick(1, 4); await click('儲存更正');
    await act(async () => host.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
    await act(async () => buttons().at(-1)!.click());
    expect(mocks.save.mock.calls[1][1].get('rankingConfirmed')).toBe('41');
    expect(rows()).toEqual([`${live.court ?? '—'}${shortMatchNo(live)}${live.divisionName}${live.roundLabel}${live.teamA}${live.teamB}進行中`]);
    await click('取消');
    expect(host.querySelector('[data-rank-blocked]')).toBeNull();
    await click('更正比分');
    expect(host.querySelector('[data-rank-blocked]')).toBeNull();
  });
});
