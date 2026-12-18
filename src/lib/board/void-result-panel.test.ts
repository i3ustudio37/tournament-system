// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MatchPanel } from '@/app/(board)/board/[id]/MatchPanel';
import { boardFixture, fixtureNow } from '@/app/style-check/board/fixture';
import type { BoardMatch } from './model';

const mocks = vi.hoisted(() => ({ void: vi.fn(), rollback: vi.fn(), save: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/app/(board)/board/[id]/actions', () => ({ applyCalls: vi.fn(), cancelBoardCall: vi.fn(), rollbackBoardScore: mocks.rollback, voidBoardResult: mocks.void }));
vi.mock('@/app/(app)/t/[id]/scoring/actions', () => ({ saveScore: mocks.save, setMatchStart: vi.fn(), forfeitMatch: vi.fn() }));
vi.mock('@/app/(app)/t/[id]/schedule/actions', () => ({ adjustMatch: vi.fn() }));
vi.mock('@/components/ProductDialog', () => ({ ProductDialog: ({ title, children, footer, error }: { title: ReactNode; children?: ReactNode; footer?: ReactNode; error?: string }) => createElement('section', { role: 'dialog' }, title, children, error, footer) }));

let host: HTMLDivElement, root: Root;
const data = boardFixture(16);
const done = data.matches.find((m) => m.boardStatus === 'dn')!;
const other = data.matches.find((m) => m.boardStatus === 'dn' && m.id !== done.id) ?? done;
let refresh = vi.fn<() => void>(), close = vi.fn<() => void>(), offline = vi.fn<() => void>();
beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  refresh = vi.fn(); close = vi.fn(); offline = vi.fn();
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
async function render(match: BoardMatch, isOffline = false, previewOnly = false) {
  await act(async () => root.render(createElement(MatchPanel, { match, data, now: fixtureNow, offline: isOffline, previewOnly, onOffline: offline, onRefresh: refresh, onClose: close, onScoreSaved: vi.fn() })));
}
const button = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === text);
async function click(text: string) { const b = button(text); expect(b, text).toBeDefined(); await act(async () => b!.click()); }
const checkbox = () => host.querySelector<HTMLInputElement>('input[type=checkbox]');
async function openAndCheck() {
  await render(done); await click('取消賽果');
  await act(async () => checkbox()!.click());
}
const confirm = () => [...host.querySelectorAll('button')].filter((b) => b.textContent === '取消賽果').at(-1)!;

describe('MatchPanel 取消賽果', () => {
  it('offers the action next to 更正比分 only for finished matches', async () => {
    await render(done);
    const labels = [...host.querySelectorAll('button')].map((b) => b.textContent);
    expect(labels.indexOf('取消賽果')).toBe(labels.indexOf('更正比分') - 1);
    for (const status of ['lv', 'wt'] as const) {
      const match = data.matches.find((m) => m.boardStatus === status)!;
      await render(match);
      expect(button('取消賽果')).toBeUndefined();
    }
  });
  it('shows division, round, both teams and the score; confirm stays disabled until checked', async () => {
    await render(done); await click('取消賽果');
    expect(host.textContent).toContain('取消賽果？');
    expect(host.querySelector('small')?.textContent).toBe(`場地 ${done.court} · ${done.divisionName} 預賽 · 第 1 輪 · #${done.matchNo}`);
    expect(host.textContent).toContain(done.teamA); expect(host.textContent).toContain(done.teamB);
    expect(host.textContent).toContain(String(done.scoreA)); expect(host.textContent).toContain(String(done.scoreB));
    expect(host.querySelector('label')?.textContent).toBe('我確定這場賽果作廢');
    expect(confirm().disabled).toBe(true);
    await act(async () => confirm().click());
    expect(mocks.void).not.toHaveBeenCalled();
    await act(async () => checkbox()!.click());
    expect(confirm().disabled).toBe(false);
  });
  it('sends the screen state and board revision, then refreshes and closes', async () => {
    mocks.void.mockResolvedValue({ ok: true, code: 'applied', revision: data.revision + 1, clearedCount: 0 });
    await openAndCheck(); await act(async () => confirm().click());
    expect(mocks.void).toHaveBeenCalledOnce();
    const [tournamentId, expected, revision] = mocks.void.mock.calls[0];
    expect(tournamentId).toBe(data.tournamentId); expect(revision).toBe(data.revision);
    expect(expected).toMatchObject({ id: done.id, tournamentId: data.tournamentId, stageId: done.stageId, matchKey: done.matchKey,
      teamAId: done.teamAId, teamBId: done.teamBId, scoreA: done.scoreA, scoreB: done.scoreB, status: done.status });
    expect(refresh).toHaveBeenCalledOnce(); expect(close).toHaveBeenCalledOnce();
  });
  it('lists the matches to cancel first, hides the checkbox and keeps confirm disabled', async () => {
    mocks.void.mockResolvedValue({ ok: false, code: 'blocked_dependency', truncated: false,
      blocked: [{ match_id: other.id, match_no: other.matchNo, stage_id: other.stageId }] });
    await openAndCheck(); await act(async () => confirm().click());
    expect(host.querySelector('[role=alert]')?.textContent).toBe('後面的比賽已有賽果，請先取消：');
    expect([...host.querySelectorAll('[data-void-row]')].map((row) => row.textContent)).toEqual([`${other.court ?? '—'}#${other.matchNo}${other.divisionName}${other.roundLabel}${other.teamA}${other.teamB}已完賽${other.scoreA ?? ''}${other.scoreB ?? ''}`]);
    expect(checkbox()).toBeNull(); expect(confirm().disabled).toBe(true);
    expect(close).not.toHaveBeenCalled();
  });
  it.each([
    ['advancement_submitted', '這個階段的晉級已送出，請先到「晉級處理」撤回。'],
    ['team_withdrawn', '這場有隊伍已退賽，請先恢復參賽。'],
    ['unsupported_format', '循環賽與瑞士制無法取消賽果，請用「更正比分」。'],
    ['not_done', '這場尚無賽果。'],
  ])('%s shows its notice and blocks confirmation', async (code, message) => {
    mocks.void.mockResolvedValue({ ok: false, code });
    await openAndCheck(); await act(async () => confirm().click());
    expect(host.querySelector('[role=alert]')?.textContent).toBe(message);
    expect(confirm().disabled).toBe(true); expect(close).not.toHaveBeenCalled(); expect(refresh).not.toHaveBeenCalled();
  });
  it.each(['stale_revision', 'stale_target'])('%s shows the moved message and reloads the board', async (code) => {
    mocks.void.mockResolvedValue({ ok: false, code });
    await openAndCheck(); await act(async () => confirm().click());
    expect(host.textContent).toContain('這場比賽的資料已更新，請重新整理頁面後再試。');
    expect(refresh).toHaveBeenCalledOnce(); expect(close).not.toHaveBeenCalled();
    expect(checkbox()!.checked).toBe(false);
  });
  it.each([
    ['not_owner', '無法儲存，請稍後再試。'],
    ['not_published', '賽事尚未發布，發布後才能記錄比分。'],
    ['unknown', '無法確認比分是否已儲存。請先重新整理並核對目前比分，確認前不要再次送出。'],
  ])('%s reuses the rollback path message', async (code, message) => {
    mocks.void.mockResolvedValue({ ok: false, code });
    await openAndCheck(); await act(async () => confirm().click());
    expect(host.textContent).toContain(message); expect(close).not.toHaveBeenCalled();
  });
  it('a thrown action marks the board offline', async () => {
    mocks.void.mockRejectedValue(new Error('network'));
    await openAndCheck(); await act(async () => confirm().click());
    expect(offline).toHaveBeenCalledOnce(); expect(close).not.toHaveBeenCalled();
  });
  it('返回 and Escape go back to the result without sending', async () => {
    await openAndCheck(); await click('返回');
    expect(host.textContent).not.toContain('取消賽果？'); expect(button('更正比分')).toBeDefined();
    await click('取消賽果');
    expect(checkbox()!.checked).toBe(false);
    await act(async () => checkbox()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(checkbox()).toBeNull(); expect(button('更正比分')).toBeDefined();
    expect(mocks.void).not.toHaveBeenCalled();
  });
  it('Enter on the checkbox does not send', async () => {
    await openAndCheck();
    await act(async () => checkbox()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    expect(mocks.void).not.toHaveBeenCalled();
  });
  it('offline disables the entry; style preview never sends', async () => {
    await render(done, true);
    expect(button('取消賽果')?.disabled).toBe(true);
    await render(done, false, true); await click('取消賽果');
    await act(async () => checkbox()!.click()); await act(async () => confirm().click());
    expect(mocks.void).not.toHaveBeenCalled(); expect(host.textContent).toContain('此頁為樣式預覽。');
  });
});
