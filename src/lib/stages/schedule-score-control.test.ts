import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';

vi.mock('react', async () => {
  const actual = await vi.importActual<typeof import('react')>('react');
  return {
    ...actual,
    useState: () => [true, vi.fn()],
  };
});

vi.mock('@/app/(app)/t/[id]/scoring/MatchScoreCard', () => ({
  MatchScoreCard: () => createElement('div', { 'data-testid': 'match-score-card' }),
}));

import {
  ScheduleScoreControl,
  type ScheduleScoreControlProps,
} from '@/app/(app)/t/[id]/schedule/ScheduleScoreControl';
import type { MatchScoreCardProps } from '@/app/(app)/t/[id]/scoring/MatchScoreCard';

const dialogStyles = readFileSync(new URL('../../components/ProductDialog.module.css', import.meta.url), 'utf8');

const BASE_SCORE_CARD: MatchScoreCardProps = {
  tournamentId: 'tournament-1',
  matchId: 'match-1',
  expectedRevision: 4,
  stageId: 'stage-1',
  matchKey: 'se:r1:m1',
  teamAId: 'team-a',
  teamBId: 'team-b',
  fullLabel: '淘汰賽 · 第 1 輪 · 第 1 場',
  meta: '10:30 · 場地 2',
  teamA: '藍隊',
  teamB: '白隊',
  mode: 'open',
  pointsToWin: 13,
  endsLimit: 5,
  scoreA: null,
  scoreB: null,
  endScores: null,
  status: 'pending',
  conditional: false,
};

function renderControl(props: Omit<ScheduleScoreControlProps, 'tournamentId'>): string {
  return renderToStaticMarkup(createElement(ScheduleScoreControl, {
    tournamentId: 'tournament-1',
    ...props,
  }));
}

it('opens the shared score card from a compact neutral ready control', () => {
  const html = renderControl({
    availability: { kind: 'ready' },
    scoreCardProps: BASE_SCORE_CARD,
  });

  expect(html).toContain('記分');
  expect(html).toContain('data-testid="match-score-card"');
  expect(html.match(/height:var\(--control-sm\)/g)).toHaveLength(2);
  expect(html).not.toContain('background:var(--accent)');
});

it('fails closed when a ready match has no score card props', () => {
  expect(renderControl({
    availability: { kind: 'ready' },
    scoreCardProps: null,
  })).toBe('');
});

it('opens the shared score card for correcting a completed result', () => {
  const html = renderControl({
    availability: { kind: 'done' },
    scoreCardProps: { ...BASE_SCORE_CARD, status: 'done', scoreA: 13, scoreB: 8 },
  });

  expect(html).toContain('更正比分');
  expect(html).toContain('data-testid="match-score-card"');
  expect(html).not.toContain('name="courtNo"');
  expect(html).not.toContain('name="startTime"');
});

it('opens a waiting explanation with its full reason and plain dependency labels', () => {
  const html = renderControl({
    availability: {
      kind: 'waiting',
      reason: '要等勝部第 1 輪兩場比賽都完成，才能確定這一場的隊伍。',
      dependencies: [
        {
          matchRef: 'stage-1:se:r1:m1',
          stageId: 'stage-1',
          matchKey: 'se:r1:m1',
          label: '勝部第 1 輪第 1 場',
        },
        {
          matchRef: 'stage-2:de:wb:r2:m3',
          stageId: 'stage-2',
          matchKey: 'de:wb:r2:m3',
          label: '敗部第 2 輪第 3 場',
        },
      ],
    },
    scoreCardProps: null,
  });

  expect(html).toContain('等待結果');
  expect(html).not.toContain('<a ');
  expect(html).toContain('關閉');
  expect(html).not.toContain('disabled=""');
  expect(html).toContain('要等勝部第 1 輪兩場比賽都完成，才能確定這一場的隊伍。');
  expect(html).toContain('等待勝部第 1 輪第 1 場');
  expect(html).toContain('等待敗部第 2 輪第 3 場');
  expect(html).not.toContain('data-testid="match-score-card"');
  expect(html).not.toContain('name="courtNo"');
  expect(html).not.toContain('name="startTime"');
});

it.each([
  { kind: 'bye', winnerTeamId: 'team-a' } as const,
  { kind: 'void', reason: '這一場不用打。' } as const,
])('renders no score control for $kind matches', (availability) => {
  expect(renderControl({ availability, scoreCardProps: null })).toBe('');
});

it('keeps the score dialog inside a scrollable viewport-height boundary', () => {
  const html = renderControl({
    availability: { kind: 'ready' },
    scoreCardProps: BASE_SCORE_CARD,
  });

  expect(html).toContain('role="dialog"');
  expect(dialogStyles).toContain('max-height: calc(100dvh - var(--space-12))');
  expect(dialogStyles).toMatch(/\.dialogBody\s*\{[^}]*overflow-y: auto/);
});

it('keeps a long waiting dependency list inside the same scrollable boundary', () => {
  const dependencies = Array.from({ length: 10 }, (_unused, index) => ({
    matchRef: `stage-1:se:r1:m${index + 1}`,
    stageId: 'stage-1',
    matchKey: `se:r1:m${index + 1}`,
    label: `第 1 輪 第 ${index + 1} 場`,
  }));
  const html = renderControl({
    availability: { kind: 'waiting', reason: '等待十場前置結果。', dependencies },
    scoreCardProps: null,
  });

  expect(html).toContain('role="dialog"');
  expect(dialogStyles).toContain('max-height: calc(100dvh - var(--space-12))');
  expect(dialogStyles).toMatch(/\.dialogBody\s*\{[^}]*overflow-y: auto/);
  expect(html.match(/等待第 1 輪 第 \d+ 場/g)).toHaveLength(10);
});
