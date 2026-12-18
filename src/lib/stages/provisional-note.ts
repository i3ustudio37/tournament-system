import { swissDrawnMatchesFinished } from './swiss';
import type { MatchRecord, StageRecord } from './types';

/** First sentence only; each standings view supplies its own closing text. */
export function provisionalNote(stage: StageRecord, matches: readonly MatchRecord[]): string {
  if (stage.format === 'swiss' && swissDrawnMatchesFinished(stage, matches)) {
    return '這個階段還有輪次沒有抽籤，下面的名次是依照已完成的輪次計算的';
  }
  return '這個階段還有比賽沒有結束，下面的名次是依照目前已完成的比賽計算的，會隨著成績輸入而改變';
}
