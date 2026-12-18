/**
 * #168 S1 — what the standings page shows for 主辦方調整: undoing the records
 * on a stored list, the view model, and the panel markup.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/app/(app)/t/[id]/standings/actions', () => ({ advanceToNextStage: vi.fn() }));
vi.mock('@/app/(app)/t/[id]/standings/override-actions', () => ({
  recordAdvancementOverride: vi.fn(),
  revertAdvancementOverride: vi.fn(),
}));

import { AdvancePanel } from '@/app/(app)/t/[id]/standings/AdvancePanel';
import { receivingStageStarted, reverseOverrides } from '@/app/(app)/t/[id]/standings/override-model';
import { buildOverrideView, planWithOverrides } from '@/app/(app)/t/[id]/standings/override-view';

import type { AdvancementCandidate, AdvancementOverride, AdvancementPlan } from './advance';
import { defaultStageConfig } from './config';

const standings: AdvancementCandidate[] = [1, 2].flatMap((group) => [1, 2, 3].map((rank) => ({
  teamId: `g${group}-r${rank}`, group, rank,
})));
const byRank = (ranks: number[]) => standings.filter((candidate) => ranks.includes(candidate.rank));
const names = new Map(standings.map((candidate) => [candidate.teamId, `隊 ${candidate.group}-${candidate.rank}`]));

function record(
  teamId: string, replacementTeamId: string, createdAt = '2026-10-21T02:00:00.000Z',
): AdvancementOverride {
  return { stageId: 'source', teamId, kind: 'disqualified', replacementTeamId, createdAt };
}

const plan: AdvancementPlan = {
  advanceCount: 4, qualified: byRank([1, 2]), contenders: [], openPlaces: 0, outstanding: 0, blockedReason: null,
};

describe('reverseOverrides', () => {
  const seats = standings.map((candidate) => candidate.teamId);

  it('puts the removed team back where its replacement sits', () => {
    expect(reverseOverrides(['g1-r1', 'g1-r3', 'g2-r1', 'g2-r2'], [record('g1-r2', 'g1-r3')], seats))
      .toEqual(['g1-r1', 'g1-r2', 'g2-r1', 'g2-r2']);
  });

  it('unwinds a chain newest first', () => {
    const chain = [
      record('g1-r2', 'g1-r3', '2026-10-21T02:00:00.000Z'),
      record('g1-r3', 'g2-r3', '2026-10-21T03:00:00.000Z'),
    ];
    expect(reverseOverrides(['g1-r1', 'g2-r3'], chain, ['g1-r1', 'g1-r2'])).toEqual(['g1-r1', 'g1-r2']);
  });

  it('leaves a replacement alone when the removed team never held a seat', () => {
    // g2-r3 was in contention for nothing; the record changed nothing.
    expect(reverseOverrides(['g1-r1', 'g1-r3'], [record('g2-r3', 'g1-r3')], ['g1-r1', 'g1-r2']))
      .toEqual(['g1-r1', 'g1-r3']);
  });

  it('with no records returns a copy', () => {
    const ids = ['a', 'b'];
    const result = reverseOverrides(ids, [], []);
    expect(result).toEqual(ids);
    expect(result).not.toBe(ids);
  });
});

describe('receivingStageStarted', () => {
  const match = { stageId: 't', status: 'pending' as const, scoreA: null, scoreB: null };

  it('is true for a match no longer pending, or with a score', () => {
    expect(receivingStageStarted([match], 't')).toBe(false);
    expect(receivingStageStarted([{ ...match, status: 'playing' }], 't')).toBe(true);
    expect(receivingStageStarted([{ ...match, scoreB: 0 }], 't')).toBe(true);
    expect(receivingStageStarted([{ ...match, stageId: 'other', status: 'done' as const }], 't')).toBe(false);
  });
});

describe('buildOverrideView', () => {
  const input = {
    source: { id: 'source', config: { ...defaultStageConfig('round_robin'), groupCount: 2 } },
    target: { name: '決賽', config: { ...defaultStageConfig('single_elim'), pairingRule: 'draw-v1' as const } },
    plan,
    records: [] as AdvancementOverride[],
    audits: [],
    teamNames: names,
    groupLabel: (groupNo: number) => String.fromCharCode(64 + groupNo),
    sourceStandings: standings,
    fillerTeamIds: [] as string[],
    advancedTeamIds: [] as string[],
    receivingStageStarted: false,
  };

  it('without records lists the plan as it is and offers the next team of the same group', () => {
    const view = buildOverrideView(input);

    expect(view.qualified.map((entry) => entry.teamId)).toEqual(plan.qualified.map((c) => c.teamId));
    expect(view.qualified[0]).toMatchObject({ teamId: 'g1-r1', label: '隊 1-1（A 組 第 1 名）' });
    expect(view.qualified[0]!.adjust.choices.suggestedTeamId).toBe('g1-r3');
    expect(view.qualified[0]!.adjust.choices.options.map((option) => option.teamId)).toEqual(['g1-r3']);
    expect(view.adjustments).toEqual([]);
    expect(view.adjustDisabledReason).toBeNull();
    expect(view.plan).toBe(plan);
  });

  it('shows the replacement in the seat, the record and its reason', () => {
    const view = buildOverrideView({
      ...input,
      records: [record('g1-r2', 'g1-r3')],
      audits: [{ stageId: 'source', teamId: 'g1-r2', reason: '<b>未出賽</b>', createdAt: '2026-10-21T02:00:00.000Z' }],
      advancedTeamIds: ['g1-r1', 'g1-r3', 'g2-r1', 'g2-r2'],
    });

    const seat = view.qualified.find((entry) => entry.teamId === 'g1-r3');
    expect(seat).toMatchObject({ label: '隊 1-3（A 組 第 2 名）', replacedName: '隊 1-2' });
    expect(view.qualified.map((entry) => entry.teamId)).not.toContain('g1-r2');
    expect(view.adjustments).toHaveLength(1);
    expect(view.adjustments[0]).toMatchObject({
      teamName: '隊 1-2', kindLabel: '取消資格', replacementName: '隊 1-3', status: 'applied',
      reason: '<b>未出賽</b>',
    });
    expect(view.adjustments[0]!.timeLabel).toContain('10');
    expect(view.alreadyAdvanced).toBe(true);
    expect(view.plan.blockedReason).toBeNull();
  });

  it('needs a new replacement once the replacement qualified on its own', () => {
    const view = buildOverrideView({ ...input, records: [record('g1-r2', 'g1-r1')] });

    expect(view.adjustments[0]!.status).toBe('needs-new-replacement');
    expect(view.plan.blockedReason).toContain('已自然晉級');
    expect(view.qualified.map((entry) => entry.teamId)).not.toContain('g1-r2');
    expect(view.adjustments[0]!.rechoose.choices.suggestedTeamId).toBe('g1-r3');
    expect(view.adjustments[0]!.rechoose.currentKind).toBe('disqualified');
    expect(view.alreadyAdvanced).toBe(false);
  });

  it('locks adjusting while results are open or the receiving stage has started', () => {
    const open = buildOverrideView({ ...input, plan: { ...plan, blockedReason: '還有 2 場比賽未結束' } });
    const started = buildOverrideView({ ...input, receivingStageStarted: true });

    expect(open.adjustDisabledReason).toBe('還有 2 場比賽未結束');
    expect(started.adjustDisabledReason).toBe('無法再調整或撤銷晉級名單，因為「決賽」已有比賽開打。');
  });

  it('does not offer a best-next filler or, with a group limit, another group', () => {
    const view = buildOverrideView({ ...input, fillerTeamIds: ['g1-r3'] });

    expect(view.qualified[0]!.adjust.choices.options).toEqual([]);
    expect(view.qualified[0]!.adjust.choices.suggestedTeamId).toBeNull();
  });

  it('planWithOverrides leaves the plan alone without records', () => {
    expect(planWithOverrides(plan, [], names).plan).toBe(plan);
  });
});

describe('AdvancePanel with adjustments', () => {
  function render(overrides: Partial<Parameters<typeof AdvancePanel>[0]> = {}) {
    const view = buildOverrideView({
      source: { id: 'source', config: { ...defaultStageConfig('round_robin'), groupCount: 2 } },
      target: { name: '決賽', config: { ...defaultStageConfig('single_elim'), pairingRule: 'draw-v1' as const } },
      plan,
      records: [record('g1-r2', 'g1-r1')],
      audits: [{ stageId: 'source', teamId: 'g1-r2', reason: '<script>alert(1)</script>', createdAt: '2026-10-21T02:00:00.000Z' }],
      teamNames: names,
      groupLabel: (groupNo) => String.fromCharCode(64 + groupNo),
      sourceStandings: standings,
      fillerTeamIds: [],
      advancedTeamIds: [],
      receivingStageStarted: false,
    });

    return renderToStaticMarkup(createElement(AdvancePanel, {
      tournamentId: 't', divisionId: 'd', stageId: 'source', stageName: '預賽', nextStageName: '決賽',
      advanceCount: 4, qualified: view.qualified, adjustments: view.adjustments,
      adjustDisabledReason: view.adjustDisabledReason, openPlaces: 0, contenders: [],
      blockedReason: view.plan.blockedReason, ...overrides,
    }));
  }

  it('shows the reason as text, the category, and the re-choose and revert buttons', () => {
    const html = render();

    expect(html).toContain('主辦方調整：取消資格');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script>alert');
    expect(html).toContain('改選替補');
    expect(html).toContain('撤銷調整');
    expect(html).toContain('已自然晉級');
  });

  it('disables adjusting and reverting with the reason when the receiving stage has started', () => {
    const html = render({ adjustDisabledReason: '決賽已有比賽開打，不能再調整或撤銷晉級名單。' });

    expect(html).toContain('無法調整：決賽已有比賽開打');
    const buttons = [...html.matchAll(/<button([^>]*)>([\s\S]*?)<\/button>/g)]
      .filter((match) => /調整|改選替補/.test(match[2]!));
    expect(buttons.length).toBeGreaterThanOrEqual(3);
    for (const button of buttons) expect(button[1]).toContain('disabled');
  });
});
