// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ save: vi.fn(), rollback: vi.fn(), refresh: vi.fn(), confirm: vi.fn(), unconfirm: vi.fn() }));
vi.mock('@/app/(board)/board/[id]/actions', () => ({ applyCalls: vi.fn(), cancelBoardCall: vi.fn(), rollbackBoardScore: mocks.rollback }));
vi.mock('@/app/(app)/t/[id]/scoring/actions', () => ({ saveScore: mocks.save, setMatchStart: vi.fn(), forfeitMatch: vi.fn() }));
vi.mock('@/app/(app)/t/[id]/schedule/actions', () => ({ adjustMatch: vi.fn() }));
vi.mock('@/app/(board)/board/[id]/confirmation-actions', () => ({ confirmGroup: mocks.confirm, unconfirmGroup: mocks.unconfirm }));
vi.mock('@/app/(board)/board/[id]/manual-ranking-actions', () => ({ setGroupManualRanking: vi.fn(), clearGroupManualRanking: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
vi.mock('@/app/(app)/t/[id]/standings/actions', () => ({ advanceToNextStage: vi.fn(), withdrawAdvancement: vi.fn(), redrawAdvancement: vi.fn() }));
vi.mock('@/app/(app)/t/[id]/standings/override-actions', () => ({ recordAdvancementOverride: vi.fn(), revertAdvancementOverride: vi.fn() }));
vi.mock('@/app/(app)/t/[id]/standings/tie-actions', () => ({ recordTieResolution: vi.fn(), deleteTieResolution: vi.fn() }));
vi.mock('@/app/(app)/t/[id]/stages/actions', () => ({ drawSwissRound: vi.fn(), withdrawSwissRound: vi.fn() }));
vi.mock('@/app/(board)/board/[id]/preview-actions', () => ({ previewAdvancement: vi.fn() }));
vi.mock('@/components/ProductDialog', () => ({ ProductDialog: ({ title, children, footer, error }: { title: ReactNode; children?: ReactNode; footer?: ReactNode; error?: string }) => createElement('section', { role: 'dialog' }, title, children, error, footer) }));
import { MatchPanel } from '@/app/(board)/board/[id]/MatchPanel';
import { GroupConfirmation } from '@/app/(board)/board/[id]/OpsActions';
import { boardFixture, fixtureNow } from '@/app/style-check/board/fixture';
import { advancementFixture } from '@/app/style-check/board/adv-fixture';
import { MOVED_ERROR } from '@/app/(app)/t/[id]/scoring/messages';
import { describeMatchKey } from '@/lib/stages/labels';
import { blockedReasonApplies, canConfirmRank, fullUnwindMessage, isRankBlockedMessage, RANK_CONFIRM_COPY, rankBlockedLabel, rankBlockedMessage, rankConfirmLines, scoringPageState } from './rank-confirm';
import { rollbackFailureMessage } from './rollback-correction';
import { rankConfirmedScoreForm, scoreForm } from './forms';
import type { BoardMatch } from './model';

describe('U2 copy is the approved final text, verbatim', () => {
  it('constants', () => {
    expect(RANK_CONFIRM_COPY.title).toBe('更正比分');
    expect(RANK_CONFIRM_COPY.groups('A 組、C 組')).toBe('A 組、C 組名次變動，存檔後要重新確認名次。');
    expect(RANK_CONFIRM_COPY.swap('甲隊', '乙隊')).toBe('甲隊 退出晉級名單，乙隊 接手原籤位');
    expect(RANK_CONFIRM_COPY.orderOnly).toBe('名次順序會改變，晉級隊伍和籤位都不變。');
    expect(RANK_CONFIRM_COPY.check).toBe('我已核對紙本比分');
    expect(RANK_CONFIRM_COPY.confirm).toBe('儲存更正');
    expect(RANK_CONFIRM_COPY.back).toBe('返回');
    expect(RANK_CONFIRM_COPY.blocked('X', false)).toBe('這次沒有存檔：更正後晉級名單會變動，請先取消下一階段這幾場：X。');
    expect(RANK_CONFIRM_COPY.blocked('X', true)).toBe('這次沒有存檔：更正後晉級名單會變動，請先取消下一階段這幾場：X，另有其他場次。');
    expect(RANK_CONFIRM_COPY.fullUnwind).toBe('未儲存：這個更正無法在原籤位換隊，下一階段須整個退回。請先將下一階段的比賽逐場「取消賽果」，再到「晉級處理」撤回晉級；改完比分、重新確認名次後，再送出晉級。');
    expect(RANK_CONFIRM_COPY.unsupported).toBe('未儲存：下一階段的賽制無法在系統內換隊，也無法退回。請保留紙本紀錄，並以大會公告處理。');
    expect(RANK_CONFIRM_COPY.goToBoard).toBe('這次沒有存檔：更正後名次或晉級名單會變動，請到主控板更正。');
    expect(RANK_CONFIRM_COPY.boardHint).toBe('請到主控板處理。');
  });
  it('F4: blockedLead opens the blocked sentence', () => {
    expect(RANK_CONFIRM_COPY.blockedLead).toBe('這次沒有存檔：更正後晉級名單會變動，請先取消下一階段這幾場：');
    for (const truncated of [false, true]) expect(RANK_CONFIRM_COPY.blocked('X', truncated).startsWith(RANK_CONFIRM_COPY.blockedLead)).toBe(true);
  });
  it('F4: the scoring page drops the board-only match list', () => {
    const error = rankBlockedMessage([{ stageName: '決賽', matchKey: 'k', matchNo: 2 }], false);
    expect(scoringPageState({ error, savedAt: null, blocked: { matches: [{ id: 'x', matchNo: 2 }], truncated: false } })).toEqual({ error: `${error}請到主控板處理。`, savedAt: null });
  });
  it('dialog lines, blocked list and refusal detection', () => {
    expect(rankConfirmLines({ groups: ['A 組', 'C 組'], swaps: [{ outTeam: '甲', inTeam: '乙' }, { outTeam: '丙', inTeam: '丁' }] }))
      .toEqual(['A 組、C 組名次變動，存檔後要重新確認名次。', '甲 退出晉級名單，乙 接手原籤位', '丙 退出晉級名單，丁 接手原籤位']);
    expect(rankConfirmLines({ groups: [], swaps: [] })).toEqual([RANK_CONFIRM_COPY.orderOnly]);
    expect(rankBlockedMessage([{ stageName: '決賽', matchKey: 'se:r1:m1', matchNo: null }, { stageName: '決賽', matchKey: 'se:r2:m1', matchNo: null }], false))
      .toBe(`這次沒有存檔：更正後晉級名單會變動，請先取消下一階段這幾場：決賽 · ${describeMatchKey('se:r1:m1')}、決賽 · ${describeMatchKey('se:r2:m1')}。`);
    for (const message of [RANK_CONFIRM_COPY.fullUnwind, RANK_CONFIRM_COPY.unsupported, rankBlockedMessage([{ stageName: '決賽', matchKey: 'se:r1:m1', matchNo: 26 }], true)]) expect(isRankBlockedMessage(message)).toBe(true);
    for (const message of [null, MOVED_ERROR, RANK_CONFIRM_COPY.goToBoard, '這次沒有存檔：改成這個比分會換掉後面比賽的出賽隊伍']) expect(isRankBlockedMessage(message)).toBe(false);
    expect(fullUnwindMessage('single_elim')).toBe(RANK_CONFIRM_COPY.fullUnwind); expect(fullUnwindMessage('double_elim')).toBe(RANK_CONFIRM_COPY.fullUnwind);
    expect(fullUnwindMessage('round_robin')).toBe(RANK_CONFIRM_COPY.unsupported); expect(fullUnwindMessage('swiss')).toBe(RANK_CONFIRM_COPY.unsupported);
    expect(canConfirmRank(false, false)).toBe(false); expect(canConfirmRank(true, true)).toBe(false); expect(canConfirmRank(true, false)).toBe(true);
  });
  it('F2: list items read like the board row, latest match first', () => {
    expect(rankBlockedLabel({ stageName: '決賽', matchKey: 'se:r2:m1', matchNo: 26, teamA: '敗B隊', teamB: '敗E隊' })).toBe('決賽 #26 敗B隊－敗E隊');
    expect(rankBlockedLabel({ stageName: '決賽', matchKey: 'se:r2:m1', matchNo: 26, teamA: '敗B隊', teamB: null })).toBe('決賽 #26');
    expect(rankBlockedLabel({ stageName: '決賽', matchKey: 'se:r2:m1', matchNo: 26 })).toBe('決賽 #26');
    expect(rankBlockedLabel({ stageName: '決賽', matchKey: 'se:r2:m1', matchNo: null, teamA: '甲', teamB: '乙' })).toBe(`決賽 · ${describeMatchKey('se:r2:m1')}`);
    expect(rankBlockedLabel({ stageName: ' 決賽 ', matchKey: 'k', matchNo: 3, teamA: '甲  隊', teamB: '乙' })).toBe('決賽 #3 甲 隊－乙');
    expect(rankBlockedMessage([
      { stageName: '決賽', matchKey: 'se:r1:m2', matchNo: null }, { stageName: '決賽', matchKey: 'se:r1:m1', matchNo: 20, teamA: '甲', teamB: '乙' },
      { stageName: '決賽', matchKey: 'se:r1:m1', matchNo: null }, { stageName: '決賽', matchKey: 'se:r3:m1', matchNo: 26 },
    ], false)).toBe(`這次沒有存檔：更正後晉級名單會變動，請先取消下一階段這幾場：決賽 #26、決賽 #20 甲－乙、決賽 · ${describeMatchKey('se:r1:m1')}、決賽 · ${describeMatchKey('se:r1:m2')}。`);
  });
  it('F3: full unwind and unsupported carry no "later matches scored" reason unless a scored block came first', () => {
    expect(blockedReasonApplies(RANK_CONFIRM_COPY.fullUnwind)).toBe(false); expect(blockedReasonApplies(RANK_CONFIRM_COPY.unsupported)).toBe(false);
    expect(blockedReasonApplies(RANK_CONFIRM_COPY.fullUnwind, true)).toBe(true);
    expect(blockedReasonApplies(rankBlockedMessage([{ stageName: '決賽', matchKey: 'k', matchNo: 1 }], false))).toBe(true);
    expect(blockedReasonApplies('這次沒有存檔：改成這個比分會換掉後面比賽的出賽隊伍')).toBe(true);
  });
  it('rollback refusals point to the full unwind (issue 496 ②)', () => {
    expect(rollbackFailureMessage('blocked_next_stage')).toBe(RANK_CONFIRM_COPY.fullUnwind);
    expect(rollbackFailureMessage('advancement_tie')).toBe(RANK_CONFIRM_COPY.fullUnwind);
  });
  it('the organizer scoring page never confirms: go to the board, refusals get the board hint', () => {
    expect(scoringPageState({ error: null, savedAt: null, confirm: { revision: 7, groups: ['A 組'], swaps: [], relabeled: false } })).toEqual({ error: RANK_CONFIRM_COPY.goToBoard, savedAt: null });
    for (const error of [RANK_CONFIRM_COPY.fullUnwind, RANK_CONFIRM_COPY.unsupported, rankBlockedMessage([{ stageName: '決賽', matchKey: 'se:r1:m1', matchNo: 26, teamA: '敗B隊', teamB: '敗E隊' }], false)]) {
      expect(scoringPageState({ error, savedAt: null })).toEqual({ error: `${error}請到主控板處理。`, savedAt: null });
    }
    const saved = { error: null, savedAt: 1 }; expect(scoringPageState(saved)).toBe(saved);
    const moved = { error: MOVED_ERROR, savedAt: null }; expect(scoringPageState(moved)).toBe(moved);
  });
  it('the confirmed resend is the same form plus rankingConfirmed', () => {
    const data = boardFixture(16); const match = data.matches.find((m) => m.boardStatus === 'dn')!;
    const form = rankConfirmedScoreForm(data.tournamentId, data.revision, match, 13, 2, 41);
    expect(form.get('rankingConfirmed')).toBe('41');
    form.delete('rankingConfirmed');
    expect(Object.fromEntries(form)).toEqual(Object.fromEntries(scoreForm(data.tournamentId, data.revision, match, 13, 2)));
  });
});

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.clearAllMocks();
  mocks.rollback.mockResolvedValue({ ok: false, code: 'blocked_next_stage' });
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

describe('MatchPanel rank-confirm view', () => {
  const data = boardFixture(16);
  const done = data.matches.find((m) => m.boardStatus === 'dn')!;
  const confirm = { revision: 41, groups: ['A 組'], swaps: [{ outTeam: '甲隊', inTeam: '乙隊' }], relabeled: false };
  let refresh = vi.fn(), close = vi.fn(), saved = vi.fn();
  async function render(match: BoardMatch = done) {
    refresh = vi.fn(); close = vi.fn(); saved = vi.fn();
    await act(async () => root.render(createElement(MatchPanel, { match, data, now: fixtureNow, offline: false, previewOnly: false, onOffline: vi.fn(), onRefresh: refresh, onClose: close, onScoreSaved: saved })));
  }
  const buttons = () => [...host.querySelectorAll('button')];
  const find = (text: string) => buttons().find((b) => b.textContent === text);
  async function click(text: string) { const b = find(text); expect(b, text).toBeDefined(); await act(async () => b!.click()); }
  async function correct() {
    await render(); await click('更正比分');
    await act(async () => { host.querySelectorAll('[role=group]')[0].querySelectorAll('button')[13].click(); host.querySelectorAll('[role=group]')[1].querySelectorAll('button')[2].click(); });
    await click('儲存更正');
  }
  const checkbox = () => host.querySelector<HTMLInputElement>('input[type=checkbox]');
  // The rank-confirm primary button is the last footer button.
  const primary = () => buttons().at(-1)!;

  it('a confirm result is not a save: it opens the dialog with groups and swaps', async () => {
    mocks.save.mockResolvedValue({ error: null, savedAt: null, confirm });
    await correct();
    expect(saved).not.toHaveBeenCalled(); expect(close).not.toHaveBeenCalled(); expect(refresh).not.toHaveBeenCalled();
    expect(host.textContent).toContain(RANK_CONFIRM_COPY.title);
    expect([...host.querySelectorAll('li')].map((li) => li.textContent)).toEqual(['A 組名次變動，存檔後要重新確認名次。', '甲隊 退出晉級名單，乙隊 接手原籤位']);
    expect(host.textContent).toContain(RANK_CONFIRM_COPY.check);
    expect(checkbox()?.checked).toBe(false);
    expect(primary().textContent).toBe(RANK_CONFIRM_COPY.confirm); expect(primary().disabled).toBe(true);
    expect(mocks.save).toHaveBeenCalledOnce(); expect(mocks.save.mock.calls[0][1].get('rankingConfirmed')).toBeNull();
  });
  it('the order-only case shows the order note', async () => {
    mocks.save.mockResolvedValue({ error: null, savedAt: null, confirm: { ...confirm, groups: [], swaps: [], relabeled: true } });
    await correct();
    expect([...host.querySelectorAll('li')].map((li) => li.textContent)).toEqual([RANK_CONFIRM_COPY.orderOnly]);
  });
  it('checking enables the save, which resends with rankingConfirmed and then closes', async () => {
    mocks.save.mockResolvedValueOnce({ error: null, savedAt: null, confirm }).mockResolvedValueOnce({ error: null, savedAt: 123 });
    await correct();
    await act(async () => checkbox()!.click());
    expect(primary().disabled).toBe(false);
    await act(async () => primary().click());
    expect(mocks.save).toHaveBeenCalledTimes(2);
    const resend = mocks.save.mock.calls[1][1] as FormData;
    expect(resend.get('rankingConfirmed')).toBe('41'); expect(resend.get('scoreA')).toBe('13'); expect(resend.get('scoreB')).toBe('2');
    expect(saved).toHaveBeenCalledExactlyOnceWith(done, 13, 2, false); expect(refresh).toHaveBeenCalledOnce(); expect(close).toHaveBeenCalledOnce();
  });
  it('MOVED_ERROR returns to the score view and reloads', async () => {
    mocks.save.mockResolvedValueOnce({ error: null, savedAt: null, confirm }).mockResolvedValueOnce({ error: MOVED_ERROR, savedAt: null });
    await correct(); await act(async () => checkbox()!.click()); await act(async () => primary().click());
    expect(host.textContent).not.toContain(RANK_CONFIRM_COPY.check);
    expect(host.querySelectorAll('[role=group]')).toHaveLength(2);
    expect(host.textContent).toContain(MOVED_ERROR); expect(refresh).toHaveBeenCalledOnce();
    expect(saved).not.toHaveBeenCalled(); expect(close).not.toHaveBeenCalled();
  });
  it('a fresh confirm replaces the dialog content and requires checking again', async () => {
    const next = { revision: 42, groups: [], swaps: [{ outTeam: '丙隊', inTeam: '丁隊' }], relabeled: false };
    mocks.save.mockResolvedValueOnce({ error: null, savedAt: null, confirm }).mockResolvedValueOnce({ error: null, savedAt: null, confirm: next });
    await correct(); await act(async () => checkbox()!.click()); await act(async () => primary().click());
    expect([...host.querySelectorAll('li')].map((li) => li.textContent)).toEqual(['丙隊 退出晉級名單，丁隊 接手原籤位']);
    expect(checkbox()?.checked).toBe(false); expect(primary().disabled).toBe(true);
    expect(saved).not.toHaveBeenCalled();
  });
  it('返回 and Escape leave without sending', async () => {
    mocks.save.mockResolvedValue({ error: null, savedAt: null, confirm });
    await correct(); await click(RANK_CONFIRM_COPY.back);
    expect(host.textContent).not.toContain(RANK_CONFIRM_COPY.check); expect(host.querySelectorAll('[role=group]')).toHaveLength(2);
    await click('儲存更正');
    await act(async () => checkbox()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(host.textContent).not.toContain(RANK_CONFIRM_COPY.check);
    expect(mocks.save).toHaveBeenCalledTimes(2); expect(mocks.save.mock.calls.every((c) => c[1].get('rankingConfirmed') === null)).toBe(true);
  });
  it.each([
    ['blocked list', rankBlockedMessage([{ stageName: '決賽', matchKey: 'se:r1:m1', matchNo: 26, teamA: '敗B隊', teamB: '敗E隊' }], false)],
    ['full unwind', RANK_CONFIRM_COPY.fullUnwind],
    ['unsupported', RANK_CONFIRM_COPY.unsupported],
  ])('the %s refusal shows in the blocked-correction area without a save button', async (_name, error) => {
    mocks.save.mockResolvedValue({ error, savedAt: null });
    await correct();
    expect(host.querySelector('[role=alert]')?.textContent).toBe(error);
    expect(find('儲存更正')).toBeUndefined(); expect(saved).not.toHaveBeenCalled();
    // F3: only the blocked list implies scored later matches.
    expect(host.textContent?.includes('後續場次已計分，無法更正')).toBe(_name === 'blocked list');
  });
});

describe('G2 re-confirmation after advancement (K8)', () => {
  const fixture = advancementFixture('219')!; const selected = fixture.ops.list.stages.find((s) => s.stageId === 'senior-rr')!;
  const group = { groupNo: 1, label: 'A 組', ranking: [{ teamId: 'a', rank: 1 }], complete: true, tied: false, submitted: true, confirmed: false, invalid: true };
  const render = async (changes = {}) => { await act(async () => root.render(createElement(GroupConfirmation, { group: { ...group, ...changes }, tournamentId: 'tournament', selected, revision: 42 }))); };
  const button = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === text) ?? null;
  it('an invalidated record after advancement can be confirmed again', async () => {
    mocks.confirm.mockResolvedValue({ error: null, savedAt: 1, revision: 43 });
    await render();
    expect(host.textContent).toContain('名次變動，請重新確認'); expect(host.textContent).not.toContain('晉級已送出，要改請先撤回晉級。');
    expect(button('確認名次')?.disabled).toBe(false);
    await act(async () => button('確認名次')!.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(mocks.confirm).toHaveBeenCalledOnce();
    expect(host.textContent).toContain('已確認'); expect(button('復原')).toBeNull(); expect(button('取消確認')).toBeNull();
  });
  it('other post-advancement states stay frozen', async () => {
    await render({ invalid: false });
    expect(button('確認名次')?.disabled).toBe(true); expect(host.textContent).toContain('晉級已送出，要改請先撤回晉級。');
  });
});
