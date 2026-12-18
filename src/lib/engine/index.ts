/**
 * Public surface of the tournament engine.
 *
 * Everything here is pure: same inputs, same output, no clock, no randomness,
 * no I/O. Callers own persistence and map `MatchKey` onto their own rows.
 */

export * from './types';
export * from './draw';
export * from './draw-adjust';
export * from './crossover';

export { generateRoundRobin } from './roundRobin';
export { generateSwissNextRound, generateSwissRound1 } from './swiss';
export {
  generateDoubleElimination,
  generateGroupDoubleElimination,
  generateSingleElimination,
  comparePlacementSeeds,
  orderTeamsByPlacementSeed,
  seedOrder,
  teamAtPlacementSeed,
  resolveEliminationPlacements,
  resolveEliminationPlaces,
  rankAllEntrants,
  type RankedEntrant,
} from './elimination';
export { computeStandings } from './standings';
export * from './tiebreak-order';
export {
  CROSS_GROUP_RULES,
  FINAL_RANKING_RULES,
  LEGACY_CROSS_GROUP_RULE,
  LEGACY_FINAL_RANKING_RULE,
  LEGACY_TIEBREAK_RULE,
  TIEBREAK_RULES,
  TIE_RESOLUTION_METHODS,
  SWISS_CODE_CRITERION,
  compareAcrossGroups,
  compareRate,
  compareRatio,
  compareRatioAcrossGroups,
  normalizeTiebreakRule,
  pointsRatioOf,
  tiebreakRuleAllowed,
  type CrossGroupLine,
  type CrossGroupRule,
  type FinalRankingRule,
  type FixedTiebreakRule,
  type SwissTiebreakValue,
  type TableRow,
  type TieResolution,
  type TieResolutionMethod,
  type TiebreakCriterion,
  type TiebreakOptions,
  type TiebreakRule,
} from './tiebreak';
export {
  NEW_SWISS_TIEBREAK_RULE,
  OPPONENT_CRITERIA,
  SWISS_CRITERIA,
  SWISS_MAX_CRITERIA,
  SWISS_OPP_OPTIONS,
  SWISS_SELF_OPTIONS,
  SWISS_TEMPLATE_IDS,
  SWISS_TEMPLATE_RULES,
  formatSwissRule,
  isSwissRuleString,
  normalizeSwissRule,
  parseSwissRule,
  swissHalfWinValues,
  swissRoundOf,
  templateOf,
  usesOpponents,
  type SwissCriterionCode,
  type SwissHalfWinValues,
  type SwissOpponentBye,
  type SwissRule,
  type SwissRuleString,
  type SwissSelfBye,
  type SwissTemplateId,
} from './swiss-ranking';
export {
  findConflicts,
  fitInWindow,
  isWalkover,
  occupancyMinutes,
  scheduleMatches,
  wholeEventDivision,
} from './scheduler';
