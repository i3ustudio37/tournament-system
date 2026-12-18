import type { PublicTournamentV1 } from '@contract/v1';
import { buildRules, type RulesView } from '@participant/model/rules';
import { deriveAutoBlocks, eligibilityLines } from '@/lib/rules/derive';
import { buildOrganizerRulesSource } from '@/lib/rules/organizer-input';
import { buildRenderedRules } from '@/lib/rules/render-model';
import type { TournamentRenderSnapshot } from '@/lib/organizer-flow-data';
import { byeScoreItem, forfeitScoreItem, type SummaryItem } from '@/lib/stages/summary';

export interface BoardFormatView {
  snapshot: PublicTournamentV1;
  eligibility: Record<string, RulesView>;
  forfeitScores: Readonly<Partial<Record<string, SummaryItem>>>;
  byeScores: BoardFormatView['forfeitScores'];
}

export function buildBoardFormat(snapshot: TournamentRenderSnapshot, publicSnapshot: PublicTournamentV1): BoardFormatView {
  const forfeitScores = Object.fromEntries(snapshot.stages.flatMap(({ id, config }) => {
    const item = forfeitScoreItem(config);
    return item ? [[id, item] as const] : [];
  }));
  const byeScores = Object.fromEntries(snapshot.stages.flatMap(({ id, config }) => {
    const item = byeScoreItem(config);
    return item ? [[id, item] as const] : [];
  }));

  return { snapshot: publicSnapshot, eligibility: buildBoardEligibility(snapshot, publicSnapshot), forfeitScores, byeScores };
}

function buildBoardEligibility(snapshot: TournamentRenderSnapshot, publicSnapshot: PublicTournamentV1): BoardFormatView['eligibility'] {
  const { rules, tournament } = snapshot;
  if (!rules) return {};

  const source = buildOrganizerRulesSource({ ...snapshot, registration: rules.registration, awardRule: rules.awardRule });
  const rendered = buildRenderedRules({ document: rules.document, auto: deriveAutoBlocks(source), title: tournament.name, updatedAt: rules.contentUpdatedAt });
  const chapter = rendered.chapters.find(({ key }) => key === 'eligibility');
  if (!chapter) return {};

  const { no, title, autoLines, body } = chapter;
  const view = buildRules({
    ...publicSnapshot,
    rules: { updatedAt: rules.contentUpdatedAt, registration: null, awardRule: null, chapters: [{ no, title, autoLines, body }] },
  });
  if (!view) return {};

  const [eligibility] = view.chapters;
  const lines = new Map(eligibilityLines(source.divisions ?? []).map(({ order }, index) => [order, eligibility.lines[index]]));
  return Object.fromEntries(publicSnapshot.schedule.divisions.flatMap(({ id, divisionOrder }) => {
    const line = lines.get(divisionOrder);
    if (!line && !body.trim()) return [];
    return [[id, { ...view, chapters: [{ ...eligibility, lines: line ? [line] : [] }] }]];
  }));
}
