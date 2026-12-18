import Link from 'next/link';

import { Callout } from '@/components/Callout';
import { divisionStagesPath } from '@/lib/divisions/routing';
import type { SwissNextRoundPrompt } from '@/lib/stages/swiss';

/** Opens the stages page on this stage, where the draw button is (#103 X3). */
export function swissNextRoundHref(tournamentId: string, prompt: SwissNextRoundPrompt): string {
  return `${divisionStagesPath(tournamentId, prompt.divisionId)}?stage=${encodeURIComponent(prompt.stageId)}#stage-plan-detail`;
}

/**
 * A pointer, not the draw itself: the draw stays on the stages page, behind the
 * same server-side check (`planSwissNextRound`).
 */
export function SwissNextRoundNotice({ tournamentId, prompts, linkClassName }: {
  tournamentId: string;
  prompts: readonly SwissNextRoundPrompt[];
  linkClassName?: string;
}) {
  return <>{prompts.map((prompt) => <Callout key={prompt.stageId} tone="info"
    title={`${prompt.stageName}：第 ${prompt.finishedRound} 輪已全部結束`}
    body={`可以抽第 ${prompt.nextRound} 輪了。抽籤在賽制頁，會依目前積分配對。`}
    action={<Link className={linkClassName} href={swissNextRoundHref(tournamentId, prompt)}>抽第 {prompt.nextRound} 輪</Link>} />)}</>;
}
