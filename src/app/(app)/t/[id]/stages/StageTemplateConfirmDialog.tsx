import { ConfirmDialog } from '@/components/ConfirmDialog';
import { withLockedMatchImpact } from '@/lib/stages/schedule-edit-model';
import type { PlanImpact } from './plan-actions';
import type { PlanBaseline } from '@/lib/stages/plan-baseline';

export type StageTemplateConfirmation =
  | { kind: 'replace'; preset: string; baseline: PlanBaseline }
  | { kind: 'clear'; impact: PlanImpact; serverImpact: boolean; deletingClientKey?: string };

export function StageTemplateConfirmDialog({ confirmation, divisionName, stages, lockedMatchCount, busy, onConfirm, onClose }: {
  confirmation: StageTemplateConfirmation;
  divisionName: string;
  stages: PlanBaseline['stages'];
  lockedMatchCount?: number;
  busy: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const spacedName = `${/^[a-z0-9]/i.test(divisionName) ? ' ' : ''}${divisionName}${/[a-z0-9]$/i.test(divisionName) ? ' ' : ''}`;
  const impact = confirmation.kind === 'clear' && confirmation.serverImpact ? confirmation.impact : undefined;
  const drawNames = impact?.clearedDrawStageIds.map((id) => {
    const stage = stages.find((stage) => stage.id === id);
    return stage?.name || (stage ? `階段 ${stage.order}` : '已抽籤階段');
  }) ?? [];
  const impacts = impact === undefined ? [] : [
    ...(drawNames.length > 0 ? [`會清除目前的抽籤（${drawNames.join('、')}）`] : []),
    ...(impact.clearedMatchCount > 0 ? ['會清除目前的賽程'] : []),
    '清空後需要重新選擇賽制並抽籤。',
  ];

  return <ConfirmDialog
    variant="sheet" nativeCheckbox
    open
    level={1}
    title={confirmation.kind === 'replace' ? `更換${spacedName}的賽制範本` : `清空${spacedName}的賽制`}
    body={confirmation.kind === 'replace' ? '會取代目前的賽制設定。' : impact === undefined ? '會清除目前的賽制設定。' : undefined}
    impacts={withLockedMatchImpact(impacts, impact?.clearedMatchCount ? lockedMatchCount : 0)}
    confirmLabel={confirmation.kind === 'replace' ? '更換範本' : '清空賽制'}
    danger={confirmation.kind === 'clear'}
    busy={busy}
    onConfirm={onConfirm}
    onClose={onClose}
  />;
}
