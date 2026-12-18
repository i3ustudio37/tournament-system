import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { icons } from 'lucide-react';

vi.mock('@/app/(app)/t/[id]/schedule/actions', () => ({ adjustMatch: vi.fn() }));
vi.mock('@/app/(app)/t/[id]/schedule/ScheduleScoreControl', () => ({
  ScheduleScoreControl: () => null,
}));
vi.mock('react', async () => ({
  ...await vi.importActual<typeof import('react')>('react'),
  useActionState: (_action: unknown, initial: unknown) => [initial, vi.fn(), false],
}));

import { AdjustMatchControl } from '@/app/(app)/t/[id]/schedule/AdjustMatchControl';
import { buildMatchViews, matchSettled, type MatchView } from '@/app/(app)/t/[id]/schedule/model';
import { defaultStageConfig } from '@/lib/stages/config';
import type { MatchRecord, StageRecord } from '@/lib/stages/types';

const tournamentId = '00000000-0000-4000-8000-000000000001';
const stage: StageRecord = {
  id: 'stage', divisionId: 'division', stageOrder: 1, name: '決賽',
  format: 'single_elim', config: defaultStageConfig('single_elim'), status: 'active',
};
const match: MatchRecord = {
  id: 'match', stageId: stage.id, matchKey: 'se:r1:m1', roundNo: 1, groupNo: null,
  teamAId: 'a', teamBId: 'b', scoreA: null, scoreB: null, matchNo: 1,
  courtNo: 1, scheduledAt: '2026-08-01T09:00:00+08:00', exactTime: true,
  conditional: false, status: 'pending',
};

function view(overrides: Partial<MatchView> = {}): MatchView {
  const [base] = buildMatchViews({
    stages: [stage], matches: [match], teamNames: new Map(),
    eventDate: '2026-08-01', conflictRefs: new Set(),
  });
  return { ...base, ...overrides };
}

describe('schedule adjustment control', () => {
  it.each<[string, Partial<MatchView>, boolean]>([
    ['done', { availability: { kind: 'done' } }, true],
    ['bye', { availability: { kind: 'bye', winnerTeamId: 'a' } }, true],
    ['walkover', { walkover: true }, true],
    ['void', { availability: { kind: 'void', reason: 'Unnecessary reset final' } }, true],
    ['sched', {}, false],
    ['live', { scoreEntry: { ...view().scoreEntry, status: 'playing' } }, false],
    ['wait', { availability: { kind: 'waiting', reason: 'Awaiting result', dependencies: [] } }, false],
    ['hold', { reserved: true }, false],
  ])('classifies whether %s is settled', (_name, overrides, settled) => {
    expect(matchSettled(view(overrides))).toBe(settled);
  });

  it('uses a small secondary text button with a clock and the original accessible label', () => {
    const html = renderToStaticMarkup(createElement(AdjustMatchControl, {
      tournamentId, matchId: 'match', matchLabel: '第 1 場',
      courts: [{ courtNo: 1, name: 'A 場' }], courtNo: 1, startTime: '09:00', scheduledAt: match.scheduledAt, exactTime: true,
    }));
    expect(icons.Clock).toBeDefined();
    expect(html).toContain('lucide-clock');
    expect(html).toContain('場地時間</button>');
    expect(html).toContain('aria-label="調整「第 1 場」的場地與時間"');
    expect(html).toContain('height:var(--control-sm)');
    expect(html).toContain('border-color:var(--border-strong)');
    expect(html).not.toContain('lucide-pencil');
  });
});
