import type { CallsPayload } from './call-mode';
import type { BoardData, BoardMatch } from './model';

export interface MatchFeedback { match: BoardMatch; revision: number }

export function playingFeedback(match: BoardMatch, revision: number): MatchFeedback {
  return { match: { ...match, boardStatus: 'lv', status: 'playing' }, revision };
}

export function calledFeedback(data: BoardData, payload: CallsPayload, revision: number): MatchFeedback[] {
  const courts = new Map([...payload.calls, ...payload.moves].map(({ match_id, court_no }) => [match_id, court_no]));
  return data.matches.flatMap((match) => {
    const court = courts.get(match.id);
    return court === undefined ? [] : [{ match: { ...match, court, boardStatus: 'wt' }, revision }];
  });
}

export function pendingFeedback(match: BoardMatch, revision: number): MatchFeedback {
  // Cancel call only deletes the call. Starting a match also deletes its call,
  // so neither undo start nor void result can restore a call record.
  return { match: { ...match, boardStatus: 'no', status: 'pending', scoreA: null, scoreB: null,
    endScores: null, actualStartedAt: null, availability: { kind: 'ready' } }, revision };
}

/** The board's revision and matches come from the same authoritative snapshot. */
export function unconfirmedMatches(data: BoardData, entries: readonly MatchFeedback[]): MatchFeedback[] {
  return entries.filter(({ revision }) => data.revision < revision);
}

export function projectMatches(data: BoardData, entries: readonly MatchFeedback[]): BoardData {
  if (!entries.length) return data;
  const byId = new Map(entries.map(({ match }) => [match.id, match]));
  return { ...data, matches: data.matches.map((match) => byId.get(match.id) ?? match) };
}
