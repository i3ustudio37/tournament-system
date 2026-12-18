/** Apply the approved single-elimination bracket caption without rewriting the historical payload. */
export function withChampionRoundCaption<T extends {
  matches: { id: string; bracket?: { roundLabel: string } | null }[];
}>(snapshot: T, matchId: string): T {
  const expected = structuredClone(snapshot);
  const bracket = expected.matches.find((match) => match.id === matchId)?.bracket;
  if (bracket?.roundLabel !== '決賽') throw new Error(`Missing historical final heading for ${matchId}`);
  bracket.roundLabel = '冠軍賽';
  return expected;
}
