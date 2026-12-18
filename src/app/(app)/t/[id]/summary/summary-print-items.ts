import { byeScoreItem, FINAL_PLACEMENT, forfeitScoreItem, type StageSummary, type SummaryItem } from '@/lib/stages/summary';
import type { StageRecord } from '@/lib/stages/types';

const pairingLabels = {
  'crossover-v1': '固定交叉配對',
  'draw-v1': '隨機抽籤配對',
  'avoid-v1': '避免同組（舊規則）',
} as const;

const byeLabels = {
  draw: '抽籤決定輪空',
  'fill-best-next': '以最佳下一名補足',
} as const;

export function summaryStageItems(
  stage: StageSummary,
  record: StageRecord,
  previous?: StageRecord,
  next?: StageRecord,
  { forPrint = false }: { forPrint?: boolean } = {},
): SummaryItem[] {
  const { config } = record;
  const { advanceCount, placementScope, tieMode, pairingRule, byeRule, groupMethod, sameUnit } = config;
  const sourceCount = previous?.config.advanceCount;
  const source = previous && sourceCount != null ? `「${previous.name}」晉級的 ${sourceCount} 隊` : '';
  const hasPlacements = config.format === 'single_elim' || config.format === 'double_elim' || config.format === 'group_double_elim';
  const placements = hasPlacements ? placementScope : undefined;
  const keysAfterRules = new Set(['晉級', '時間', '場地']);
  const advancement = stage.items.find(({ label }) => label === '晉級');
  const forfeit = forfeitScoreItem(config);
  const bye = byeScoreItem(config);

  return [
    ...stage.items.filter(({ label }) => !keysAfterRules.has(label)),
    ...(forfeit ? [forfeit] : []),
    ...(bye ? [bye] : []),
    ...(advancement && (advanceCount != null || !next) ? [{
      ...advancement,
      value: advanceCount == null
        ? forPrint ? FINAL_PLACEMENT : `「${stage.name}」是最後一個階段，成績即為最終名次`
        : next
          ? advancement.value.replace(/^(前 \d+ 名|共 \d+ 隊)晉級下一個階段(?=[。，]|$)/, (_, prefix: string) => `${prefix}晉級「${next.name}」`)
          : advancement.value,
    }] : []),
    ...(placements ? [{
      label: '名次範圍',
      value: `「${stage.name}」決定第 ${placements === 1 ? '1' : `1–${placements}`} 名`,
    }] : []),
    ...(placements && placements > 2 ? [{
      label: '同輪名次',
      value: tieMode === 'tie' ? '同輪淘汰並列' : '同一輪淘汰的隊伍加賽分出名次',
    }] : []),
    ...(groupMethod ? [{ label: '分組方式', value: groupMethod === 'seed' ? '依種子蛇形' : '隨機' }] : []),
    ...(sameUnit ? [{ label: '同單位', value: sameUnit === 'separate' ? '盡量分到不同組' : '可同組' }] : []),
    ...(pairingRule ? [{
      label: '晉級配對',
      value: `${source}${pairingLabels[pairingRule]}`,
    }] : []),
    ...(byeRule ? [{ label: '輪空處理', value: byeLabels[byeRule] }] : []),
    ...(stage.grandFinal ? [{ label: '冠軍賽', value: stage.grandFinal.label }] : []),
    ...stage.items.filter(({ label }) => label === '時間' || label === '場地'),
  ];
}
