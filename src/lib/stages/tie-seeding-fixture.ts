/** Completed ratio tables for seeding-tie regression tests. */
import { generateSingleElimination } from '@/lib/engine';
import { rrConfirmationFixture } from './group-confirmation-fixture';
import { defaultStageConfig } from './config';
import { placeholderEntrants } from './types';

export function seedingTieFixture(groupCount = 1) {
  const b = rrConfirmationFixture();
  const [source, target] = b.stages;
  source.config = { ...source.config, groupCount, advanceCount: 4, tiebreakRule: 'ratio-v1' };
  b.teams = Array.from({ length: groupCount * 4 }, (_, i) => ({ ...b.teams[0], id: `team-${i + 1}`, name: `隊${i + 1}`, teamNo: i + 1 }));
  b.entries = b.teams.map((t, i) => ({ stageId: source.id, teamId: t.id, groupNo: groupCount > 1 ? Math.floor(i / 4) + 1 : null, seedInStage: i + 1 }));
  const template = b.matches[0];
  // One group: a perfect three-way cycle for first. Two groups: two tied
  // leaders with equal wins and whole-table ratios despite their head-to-head.
  const pairs = groupCount === 1
    ? [[1, 2, 13, 7], [2, 3, 13, 7], [3, 1, 13, 7], [1, 4, 13, 0], [2, 4, 13, 0], [3, 4, 13, 0]]
    : [[1, 2, 13, 7], [1, 3, 13, 0], [1, 4, 7, 13], [2, 3, 13, 0], [2, 4, 13, 7], [3, 4, 13, 0]];
  source.config.allowDraws = false;
  b.matches = Array.from({ length: groupCount }, (_, group) => pairs.map(([a, c, sa, sb], i) => ({ ...template,
    id: `rr-${group}-${i}`, stageId: source.id, matchKey: `rr:g${group + 1}:r${Math.floor(i / 2) + 1}:m${i % 2 + 1}`,
    groupNo: groupCount > 1 ? group + 1 : null, roundNo: Math.floor(i / 2) + 1,
    teamAId: `team-${group * 4 + a}`, teamBId: `team-${group * 4 + c}`, scoreA: sa, scoreB: sb, status: 'done' as const,
  }))).flat();
  target.config = { ...defaultStageConfig('single_elim'), pairingRule: groupCount > 1 ? 'crossover-v1' : 'avoid-v1' };
  b.matches.push(...generateSingleElimination(placeholderEntrants(4), target.config).matches.map((m, i) => ({ ...template,
    id: `final-${i}`, stageId: target.id, matchKey: m.key, groupNo: null, roundNo: m.round, teamAId: null, teamBId: null,
    scoreA: null, scoreB: null, actualStartedAt: null, status: 'pending' as const,
  })));
  b.tieResolutions = [];
  b.manualRankings = [];
  b.groupConfirmations = [];
  return b;
}
