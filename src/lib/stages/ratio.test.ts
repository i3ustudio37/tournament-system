import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { StandingsBlock } from '@/app/(app)/t/[id]/standings/StandingsBlock';
import { DivisionStandingsView } from '@/app/(app)/t/[id]/d/[divisionId]/standings/DivisionStandingsView';
import { divisions, entries, snapshot, tournament } from '@/app/style-check/organizer-v2/standings/fixture';
import { fixtureBoard } from '@/lib/public/contract-fixture';
import { readStageConfig, toStoredConfig, validateStageConfig } from './config';
import { buildStageStandings } from './results';
import { decidedByLabel, standingsIntro, tiebreakNote, tiebreakWords, TIEBREAK_RULE_OPTIONS } from './ranking-text';
import { tiebreakRuleAllowed } from '@/lib/engine/tiebreak';

vi.mock('@/app/(app)/t/[id]/stages/actions', () => ({
  applyStagePlan: vi.fn(), changeStageStructure: vi.fn(), editStage: vi.fn(),
  previewStageStructureChange: vi.fn(), removeStage: vi.fn(), reorderStage: vi.fn(),
}));
vi.mock('@/app/(app)/t/[id]/standings/actions', () => ({
  advanceToNextStage: vi.fn(), previewSeatReuse: vi.fn(), redrawAdvancement: vi.fn(), withdrawAdvancement: vi.fn(),
}));
vi.mock('@/app/(app)/t/[id]/standings/override-actions', () => ({
  recordAdvancementOverride: vi.fn(), revertAdvancementOverride: vi.fn(),
}));
vi.mock('@/app/(app)/t/[id]/standings/tie-actions', () => ({
  deleteTieResolution: vi.fn(), recordTieResolution: vi.fn(),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

describe('ratio-v1 configuration and standings UI', () => {
  const board = fixtureBoard();
  const stage = { ...board.stages[0], config: { ...board.stages[0].config, groupCount: 1, tiebreakRule: 'ratio-v1' as const } };
  it('round-trips the stored rule and permits it only for round robin', () => {
    expect(validateStageConfig(stage.name, stage.config, { entrantCount: 4, isLastStage: false }).ok).toBe(true);
    expect(readStageConfig(toStoredConfig(stage.config), 'round_robin').tiebreakRule).toBe('ratio-v1');
    for (const format of ['swiss', 'single_elim', 'group_double_elim'] as const) {
      expect(tiebreakRuleAllowed(format, 'ratio-v1')).toBe(false);
    }
  });
  it('offers the approved temporary wording and does not describe head-to-head recursion', () => {
    expect(TIEBREAK_RULE_OPTIONS.find((option) => option.value === 'ratio-v1')).toEqual({
      value: 'ratio-v1', label: '總商率制', example: '積分 → 全組得失分商率 → 加賽。例：同上，不看對戰關係，比全組商率，A 最高排第一。',
    });
    expect(TIEBREAK_RULE_OPTIONS.map(({ value }) => value)).toEqual(['h2h-ratio-v1', 'h2h-diff-v1', 'ratio-v1', 'diff-v1']);
    expect(tiebreakWords('ratio-v1')).toEqual(['積分', '全組商率', '加賽']);
    expect(tiebreakWords('ratio-v1', true)[0]).toBe('積分');
    for (const allowDraws of [false, true]) expect(standingsIntro('ratio-v1', allowDraws)).toBe(`積分榜排名依序比較：${tiebreakWords('ratio-v1', allowDraws).join(' → ')}。輪空算一勝，但不計得失分。`);
    expect(tiebreakNote('ratio-v1')).not.toContain('重新比');
    expect(decidedByLabel('ratio-v1', 'pointsRatio')).toBe('全組商率');

  });
  it('shows the same whole-table ratio column and cross-group order for organizer and public use', () => {
    const standings = buildStageStandings({ manualRankings: [], stage, matches: board.matches, teams: board.teams, entries: board.entries });
    for (const highlightLeader of [false, true]) {
      const html = renderToStaticMarkup(createElement(StandingsBlock, {
        table: { ...standings.tables[0], slots: { guaranteed: 0, contested: 1 } },
        stageName: stage.name, nextStageName: '決賽', teamNames: new Map(board.teams.map((team) => [team.id, team.name])),
        tiebreakRule: 'ratio-v1', crossGroupRule: 'stats-v1', allowDraws: true, highlightLeader,
      }));
      expect(html).toMatch(/<th[^>]*>商率<\/th>/);
      expect(html).not.toContain('商率（全組，參考）');
      expect(html).toContain('每場平均積分 → 勝率 → 商率 → 每場平均分差 → 每場平均得分');
    }
  });
  it.each(['h2h-ratio-v1', 'h2h-diff-v1'] as const)('renders a plain organizer ratio heading and keeps the shared default for %s', (tiebreakRule) => {
    const standings = buildStageStandings({ manualRankings: [], stage, matches: board.matches, teams: board.teams, entries: board.entries });
    const props = {
      table: standings.tables[0], stageName: stage.name, nextStageName: '決賽',
      teamNames: new Map(board.teams.map((team) => [team.id, team.name])), tiebreakRule,
    };
    const publicHtml = renderToStaticMarkup(createElement(StandingsBlock, props));
    const division = divisions[0];
    const organizerHtml = renderToStaticMarkup(createElement(DivisionStandingsView, {
      tieRevision: snapshot.revision,
      tournament, division,
      snapshot: {
        ...snapshot,
        stages: snapshot.stages.map(stage =>
          stage.id === 'open-rr' ? { ...stage, config: { ...stage.config, tiebreakRule } } : stage,
        ),
      },
      entries, tieResolutions: [], overrides: [], overrideAudits: [],
      awardSettings: [], manualRankings: [], redrawSnapshots: new Map(),
    }));
    expect(publicHtml).toMatch(/<th[^>]*>商率（全組，參考）<\/th>/);
    expect(organizerHtml).toMatch(/<th[^>]*>商率<\/th>/);
    expect(organizerHtml).not.toContain('商率（全組，參考）');
  });
});
