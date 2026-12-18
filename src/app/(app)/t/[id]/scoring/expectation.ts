import { writeEndScores, type EndScore } from '@/lib/stages/results';
import type { MatchStatus } from '@/lib/stages/types';

import type { StartState } from './actions';

/** What the operator saw: every field the atomic RPCs compare before writing. */
export interface MatchExpectation {
  tournamentId: string;
  matchId: string;
  expectedRevision: number;
  stageId: string;
  matchKey: string;
  teamAId: string | null;
  teamBId: string | null;
  scoreA: number | null;
  scoreB: number | null;
  status: MatchStatus;
  actualStartedAt: string | null;
  endScores: readonly EndScore[] | null;
}

/**
 * The one wire form of a match expectation, shared by the score card's hidden
 * inputs and the desk's start/undo requests so both always send the same set.
 */
export function matchExpectationFields(match: MatchExpectation): [name: string, value: string][] {
  return [
    ['tournamentId', match.tournamentId],
    ['matchId', match.matchId],
    ['expectedRevision', String(match.expectedRevision)],
    ['expectedStageId', match.stageId],
    ['expectedMatchKey', match.matchKey],
    ['expectedTeamAId', match.teamAId ?? ''],
    ['expectedTeamBId', match.teamBId ?? ''],
    ['expectedScoreA', match.scoreA === null ? '' : String(match.scoreA)],
    ['expectedScoreB', match.scoreB === null ? '' : String(match.scoreB)],
    ['expectedStatus', match.status],
    ['expectedStartedAt', match.actualStartedAt ?? ''],
    ['expectedEndScores', JSON.stringify(match.endScores === null ? null : writeEndScores(match.endScores))],
  ];
}

/** A start/undo result before anything has been sent, or one that only failed. */
export function emptyStartState(error: string | null = null): StartState {
  return { error, savedAt: null, matchId: null, actualStartedAt: null, revision: null };
}
