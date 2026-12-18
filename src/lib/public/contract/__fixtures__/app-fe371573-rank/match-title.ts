// 凍結來源 fe371573 · apps/participant/src/model/match-title.ts。
export interface MatchTitleInput {
  stageName?: string;
  format?: string;
  roundNo?: number;
  region?: string;
  bracketRound?: number;
  lastWinnersRound?: number;
  groupLabel?: string | null;
  cycles?: number;
  cycleNo?: number;
  placeFrom?: number;
  placeTo?: number;
  classificationSemi?: 1 | 2;
}

export interface MatchTitle {
  group: string | null;
  round: string | null;
  title: string;
}

function positiveInteger(value: number | undefined): value is number {
  return value !== undefined && Number.isSafeInteger(value) && value > 0;
}

function numberedRound(round: number | undefined): string | null {
  return positiveInteger(round) ? `第 ${round} 輪` : null;
}

function knockoutRound({ bracketRound, lastWinnersRound, roundNo }: MatchTitleInput): string | null {
  if (positiveInteger(bracketRound) && positiveInteger(lastWinnersRound) && bracketRound <= lastWinnersRound) {
    const remaining = lastWinnersRound - bracketRound;
    if (remaining === 0) return '冠軍賽';
    const seats = 2 ** (remaining + 1);
    if (Number.isSafeInteger(seats)) return `${seats} 強`;
  }
  return numberedRound(roundNo);
}

function placementRound({ format, placeFrom, placeTo, classificationSemi }: MatchTitleInput): string {
  if (!positiveInteger(placeFrom) || !positiveInteger(placeTo) || placeFrom >= placeTo) {
    return '名次賽';
  }
  const classification = classificationSemi === 1 || classificationSemi === 2;
  if (format === 'single_elim' && placeFrom === 3 && placeTo === 4 && !classification) {
    return '季軍賽';
  }
  return `${placeFrom}–${placeTo}名賽`;
}

function eliminationRound(input: MatchTitleInput): string | null {
  const { format, region, bracketRound, roundNo } = input;
  if (region === 'placement') return placementRound(input);
  if (format === 'single_elim') return region === 'winners' ? knockoutRound(input) : numberedRound(roundNo);
  if (region === 'grand_final') return bracketRound === 2 ? '冠軍賽 第 2 場' : '冠軍賽';
  if (region === 'winners' || region === 'losers') {
    return [region === 'winners' ? '勝部' : '敗部', numberedRound(bracketRound)].filter(Boolean).join(' · ');
  }
  return numberedRound(roundNo);
}

/** The prefix may also include the competition division on a detailed card. */
export function matchTitleText(prefix: string | undefined, group: string | null, round: string | null): string {
  const repeatedRound = !group && round && (prefix === round || prefix?.endsWith(` · ${round}`));
  return [prefix, group, repeatedRound ? null : round].filter(Boolean).join(' · ');
}

/** Canonical title for a single fixture; competition division and match number belong to the caller. */
export function matchTitle(input: MatchTitleInput): MatchTitle {
  const { stageName, format, groupLabel, roundNo, cycles, cycleNo } = input;
  const group = format === 'round_robin' || format === 'group_double_elim' ? groupLabel || null : null;
  let round: string | null = null;
  if (format === 'swiss') {
    round = numberedRound(roundNo);
  } else if (format === 'round_robin') {
    if (positiveInteger(cycles) && cycles > 1 && positiveInteger(cycleNo) && cycleNo <= cycles) round = `第 ${cycleNo} 循環`;
  } else if (format === 'single_elim' || format === 'double_elim' || format === 'group_double_elim') {
    round = eliminationRound(input);
  }
  return { group, round, title: matchTitleText(stageName, group, round) };
}
