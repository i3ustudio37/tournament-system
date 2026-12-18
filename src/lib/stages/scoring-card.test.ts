import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';

const actionState = vi.hoisted(() => ({
  current: { error: null as string | null, savedAt: null as number | null },
}));

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('server-only', () => ({}));
vi.mock('react', async () => {
  const actual = await vi.importActual<typeof import('react')>('react');
  return {
    ...actual,
    useActionState: () => [actionState.current, vi.fn(), false],
  };
});

import {
  MatchScoreCard,
  type MatchScoreCardProps,
} from '@/app/(app)/t/[id]/scoring/MatchScoreCard';
import {
  markMatchSubmissionUnknown,
  runGuardedScoreSubmission,
  matchSubmissionFenceFor,
} from '@/app/(app)/t/[id]/scoring/matchSubmissionFence';

const UNKNOWN_SCORE_ERROR =
  '無法確認比分是否已儲存。請先重新整理並核對目前比分，確認前不要再次送出。';

const BASE: MatchScoreCardProps = {
  tournamentId: 'tournament-1',
  matchId: 'match-1',
  expectedRevision: 4,
  stageId: 'stage-1',
  matchKey: 'A-1',
  teamAId: 'team-a',
  teamBId: 'team-b',
  fullLabel: '預賽 · A 組 · 第 1 輪',
  meta: '10:30 · 場地 2',
  teamA: '藍隊',
  teamB: '紅隊',
  mode: 'open',
  pointsToWin: 13,
  endsLimit: 5,
  scoreA: 7,
  scoreB: 4,
  endScores: null,
  status: 'playing',
  conditional: false,
};

function renderCard(overrides: Partial<MatchScoreCardProps> = {}): string {
  return renderToStaticMarkup(createElement(MatchScoreCard, { ...BASE, ...overrides }));
}

function submitButtons(html: string): string[] {
  return html.match(/<button\b[^>]*type="submit"[^>]*>/g) ?? [];
}

function scoreInput(html: string, name: 'scoreA' | 'scoreB'): string {
  return html.match(new RegExp(`<input\\b[^>]*name="${name}"[^>]*>`))?.[0] ?? '';
}

it('shows the scheduled and actual start clocks in Taipei and retains the raw expected start', () => {
  actionState.current = { error: null, savedAt: null };
  const actualStartedAt = '2026-08-01T02:35:00.123456+00:00';
  const html = renderCard({ panel: true, actualStartedAt });
  expect(html).toMatch(/預定<\/span><span>10:30<\/span>/);
  expect(html).toContain('· 實際 10:35');
  expect(html).toContain(`name="expectedStartedAt" value="${actualStartedAt}"`);
  expect(renderCard({ panel: true })).not.toContain('· 實際');
});

it('disables every score submission after an unknown outcome', () => {
  actionState.current = { error: UNKNOWN_SCORE_ERROR, savedAt: null };

  const cases: Partial<MatchScoreCardProps>[] = [
    { mode: 'ends', status: 'playing', scoreA: null, scoreB: null, endScores: [{ a: 2, b: 0 }] },
    { mode: 'open', status: 'playing' },
    { mode: 'timed', status: 'done' },
  ];

  for (const props of cases) {
    const buttons = submitButtons(renderCard(props));
    expect(buttons.length).toBeGreaterThan(0);
    expect(buttons.every((button) => button.includes('disabled=""'))).toBe(true);
  }
});

it('keeps score values available for inspection while the unknown fence is active', () => {
  actionState.current = { error: UNKNOWN_SCORE_ERROR, savedAt: null };
  const html = renderCard();

  expect(scoreInput(html, 'scoreA')).toContain('value="7"');
  expect(scoreInput(html, 'scoreB')).toContain('value="4"');
});

it('keeps ordinary validation errors editable and retryable', () => {
  actionState.current = { error: '同分無法結束比賽', savedAt: null };
  const html = renderCard();

  expect(submitButtons(html).every((button) => !button.includes('disabled=""'))).toBe(true);
  expect(scoreInput(html, 'scoreA')).not.toContain('disabled=""');
  expect(scoreInput(html, 'scoreB')).not.toContain('disabled=""');
});

it('keeps the old revision blocked after a confirmed save until refreshed props remount it', () => {
  actionState.current = { error: null, savedAt: 123 };
  const html = renderCard({ panel: true });

  expect(submitButtons(html).every((button) => button.includes('disabled=""'))).toBe(true);
  expect(scoreInput(html, 'scoreA')).toContain('value="7"');
});

it('uses per-team stage-target shortcuts and an explicit final-edit action', () => {
  actionState.current = { error: null, savedAt: null };
  const html = renderCard({ panel: true, pointsToWin: 21, status: 'playing' });

  expect(html).toContain('aria-label="藍隊 設為 0"');
  expect(html).toContain('aria-label="紅隊 設為 0"');
  expect(html).toContain('aria-label="藍隊 設為目標分數 21"');
  expect(html).toContain('aria-label="紅隊 設為目標分數 21"');
  expect(submitButtons(html).filter((button) => button.includes('background:var(--accent)'))).toHaveLength(1);
  const final = renderCard({ panel: true, status: 'done' });
  expect(final).toContain('編輯終場');
  expect(final).toContain('重新開啟');
  expect(submitButtons(final).some((button) => button.includes('name="intent"') && button.includes('value="reopen"'))).toBe(true);
});

it('uses the final-score editor for ends-mode stages and exposes no per-end controls', () => {
  actionState.current = { error: null, savedAt: null };
  const html = renderCard({
    mode: 'ends',
    scoreA: 4,
    scoreB: 2,
    endScores: [{ a: 3, b: 0 }, { a: 0, b: 2 }, { a: 1, b: 0 }],
  });

  expect(scoreInput(html, 'scoreA')).toContain('value="4"');
  expect(scoreInput(html, 'scoreB')).toContain('value="2"');
  expect(html).toContain('name="finish"');
  expect(html).not.toContain('name="endA"');
  expect(html).not.toContain('name="endB"');
  expect(html).not.toContain('儲存局分');
  expect(html).not.toMatch(/第\s*\d+\s*局/);
});

it('exposes the stable prerequisite-link target on every score card', () => {
  actionState.current = { error: null, savedAt: null };

  expect(renderCard({ stageId: 'stage-1', matchKey: 'de:wb:r1:m2' })).toContain(
    'id="match-stage-1-de-wb-r1-m2"',
  );
});

it('keeps every score submission above the mobile touch-target floor', () => {
  actionState.current = { error: null, savedAt: null };

  expect(submitButtons(renderCard()).every((button) =>
    button.includes('height:var(--control-lg)'),
  )).toBe(true);
});

it('reserves the crimson primary action for finishing the current next match', () => {
  actionState.current = { error: null, savedAt: null };

  const nextButtons = submitButtons(renderCard({ next: true, status: 'playing' }));
  const ordinaryButtons = submitButtons(renderCard({ next: false, status: 'playing' }));
  const completedButtons = submitButtons(renderCard({ next: true, status: 'done' }));

  expect(nextButtons.filter((button) => button.includes('background:var(--accent)'))).toHaveLength(1);
  expect(ordinaryButtons.some((button) => button.includes('background:var(--accent)'))).toBe(false);
  expect(completedButtons.some((button) => button.includes('background:var(--accent)'))).toBe(false);
});

it('keeps score readouts on the display face with tabular numerals', () => {
  actionState.current = { error: null, savedAt: null };
  const html = renderCard();
  const css = readFileSync(
    new URL('../../app/(app)/t/[id]/scoring/scoring.module.css', import.meta.url),
    'utf8',
  );

  expect(html).toContain('scoreEditor');
  expect(css).toContain('font-family: var(--font-display)');
  expect(css).toContain('font-variant-numeric: tabular-nums');
  expect(scoreInput(html, 'scoreA')).toContain('font-variant-numeric:tabular-nums');
  expect(scoreInput(html, 'scoreB')).toContain('font-variant-numeric:tabular-nums');
});

it('distinguishes confirmed and estimated start times', () => {
  actionState.current = { error: null, savedAt: null };

  const confirmed = renderCard({ meta: '10:30 · 場地 2' });
  const estimated = renderCard({ meta: '約 10:30 · 場地 2' });

  expect(confirmed).toContain('>10:30<');
  expect(confirmed).not.toContain('估算');
  expect(confirmed).not.toContain('data-estimated="true"');
  expect(estimated).toContain('>10:30<');
  expect(estimated).toContain('估算');
  expect(estimated).toContain('data-estimated="true"');
});

it('lets the style-check substitute a side-effect-free submit action', () => {
  actionState.current = { error: null, savedAt: null };
  const previewAction = vi.fn(async () => ({ error: null, savedAt: 1 }));

  renderCard({ submitAction: previewAction });

  expect(previewAction).not.toHaveBeenCalled();
});

it('keeps an unknown-outcome fence after the card is remounted', () => {
  actionState.current = { error: null, savedAt: null };
  const matchId = 'remounted-unknown-match';
  markMatchSubmissionUnknown(matchId);

  const html = renderCard({ matchId });

  expect(submitButtons(html).every((button) => button.includes('disabled=""'))).toBe(true);
  expect(html).toContain('無法確認比分是否已儲存');
});

it('prioritizes a shared unknown outcome over an earlier local validation error', () => {
  actionState.current = { error: '同分無法結束比賽', savedAt: null };
  const matchId = 'unknown-after-validation-match';
  markMatchSubmissionUnknown(matchId);
  const html = renderCard({ matchId });

  expect(submitButtons(html).every((button) => button.includes('disabled=""'))).toBe(true);
  expect(html).toContain('無法確認儲存結果');
  expect(html).toContain(UNKNOWN_SCORE_ERROR);
  expect(html).toContain('儲存結果待確認');
  expect(html).not.toContain('比分尚未儲存');
  const alert = html.match(/<div role="alert"[\s\S]*?<\/div>/)?.[0] ?? '';
  expect(alert).toContain(UNKNOWN_SCORE_ERROR);
  expect(alert).not.toContain('同分無法結束比賽');
});

it('shares pending and unknown state across every instance of one match', async () => {
  const matchId = 'shared-unknown-match';
  let resolve!: (state: { error: string | null; savedAt: number | null }) => void;
  const submit = vi.fn(() => new Promise<{ error: string | null; savedAt: number | null }>(
    (done) => { resolve = done; },
  ));
  const result = runGuardedScoreSubmission(
    matchId,
    submit,
    { error: null, savedAt: null },
    new FormData(),
  );

  expect(matchSubmissionFenceFor(matchId)).toEqual({ pending: true, unknown: false });
  resolve({ error: UNKNOWN_SCORE_ERROR, savedAt: null });
  await expect(result).resolves.toEqual({ error: UNKNOWN_SCORE_ERROR, savedAt: null });
  expect(matchSubmissionFenceFor(matchId)).toEqual({ pending: false, unknown: true });
});

it('refuses queued or unknown duplicate submissions at the action boundary', async () => {
  const pendingId = 'guarded-pending-match';
  let resolve!: (state: { error: string | null; savedAt: number | null }) => void;
  const submit = vi.fn(() => new Promise<{ error: string | null; savedAt: number | null }>(
    (done) => { resolve = done; },
  ));
  const first = runGuardedScoreSubmission(
    pendingId,
    submit,
    { error: null, savedAt: null },
    new FormData(),
  );
  await expect(runGuardedScoreSubmission(
    pendingId,
    submit,
    { error: null, savedAt: null },
    new FormData(),
  )).resolves.toEqual({ error: null, savedAt: null });
  expect(submit).toHaveBeenCalledTimes(1);
  resolve({ error: null, savedAt: 1 });
  await first;

  const unknownId = 'guarded-unknown-match';
  markMatchSubmissionUnknown(unknownId);
  await expect(runGuardedScoreSubmission(
    unknownId,
    submit,
    { error: null, savedAt: null },
    new FormData(),
  )).resolves.toEqual({ error: UNKNOWN_SCORE_ERROR, savedAt: null });
  expect(submit).toHaveBeenCalledTimes(1);
});

it('renders a completed draw with neutral teams, two grey score hooks and 和', () => {
  actionState.current = { error: null, savedAt: null };
  const html = renderCard({ status: 'done', scoreA: 6, scoreB: 6, allowDraws: true });
  expect(html).toContain('data-draw="true"');
  expect(html).toContain('>和</span>');
  expect(html).not.toContain('winnerLabel');
  expect(html.match(/<strong>6<\/strong>/g)).toHaveLength(2);
});

it('uses the approved no-court cancel-start description', async () => {
  const { CANCEL_START_COPY } = await import('@/lib/board/cancel-start-copy');
  expect(CANCEL_START_COPY.description(null)).toBe('這場回到未安排。');
  expect(CANCEL_START_COPY.description(4)).toBe('取消後場地 4 變空場，這場回到未安排。');
});
