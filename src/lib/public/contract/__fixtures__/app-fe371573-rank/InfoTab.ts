// 凍結來源 fe371573 · apps/participant/src/ui/InfoTab.tsx。
// 摘錄賽制卡列點與說明的文字運算式。
import type { PublicStageSummaryV1 } from '@contract/v1';

export function formatCardRanking(stage: PublicStageSummaryV1, format: string | undefined) {
  const hasTiebreak = format === 'round_robin' || format === 'swiss';
  return hasTiebreak && stage.tiebreakers?.length
    ? {
        bullets: stage.tiebreakers.map((text, n) => `${n + 1}. ${text}`),
        note: stage.tiebreakNote,
      }
    : null;
}
