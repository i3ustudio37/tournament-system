import type { StageConfig } from '@/lib/engine';
import { shortTiebreakPrimary, shortTiebreakSteps, tiebreakRuleOf } from '@/lib/stages/ranking-text';

type TiebreakConfig = Pick<StageConfig, 'format' | 'tiebreakRule' | 'allowDraws'>;

export function printTiebreakLine(config: TiebreakConfig, primary?: string) {
  const rule = tiebreakRuleOf(config);
  const steps = shortTiebreakSteps(rule, config.allowDraws, config.format);
  const first = primary ?? (shortTiebreakPrimary(rule, config.allowDraws) === '積分' ? '積分' : '勝');

  return {
    line: `比序：${[first, ...steps.map(step => step.short)].join(' → ')}`,
    legend: steps.filter(({ short, full }) => short !== full)
      .map(({ short, full }) => `${short}｜${full}`).join('　'),
  };
}
