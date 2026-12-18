import { tiebreakRuleAllowed, type StageConfig, type GrandFinalMode, type PlacementScope, type TimeMode } from '@/lib/engine';
import { STAGE_FORMATS, defaultStageConfig, keepUnsetLegacySwissRule } from '@/lib/stages/config';
import type { StagePlanItem } from '@/lib/stages/stage-plan';
import { readPairingFields } from './stage-pairing-ui';

function numberValue(raw: string): number {
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function isStructureLockedForStage(
  stageIndex: number,
  planLocked: boolean,
  lockedStageDetails: readonly { graphLocked: boolean }[] | undefined,
): boolean {
  const currentStageLocked = lockedStageDetails?.[stageIndex]?.graphLocked ?? true;
  const laterStageLocked = planLocked
    && (lockedStageDetails?.slice(stageIndex).some((detail) => detail.graphLocked) ?? false);

  return currentStageLocked || laterStageLocked;
}

export function readStageFields(
  stage: StagePlanItem,
  formData: FormData,
  isLastStage: boolean,
  context?: import('@/lib/stages/config').StageContext,
): StagePlanItem {
  const requestedFormat = String(formData.get('format') ?? stage.config.format);
  const format = STAGE_FORMATS.find((value) => value === requestedFormat) ?? stage.config.format;
  const pointsToWin = numberValue(String(formData.get('pointsToWin') ?? stage.config.pointsToWin));
  const timeMode = String(formData.get('timeMode') ?? stage.config.time.mode) as TimeMode;
  const bufferMinutes = numberValue(String(formData.get('bufferMinutes') ?? stage.config.time.bufferMinutes));
  const time: StageConfig['time'] = timeMode === 'ends'
    ? {
        mode: timeMode,
        endsLimit: numberValue(String(formData.get('endsLimit') ?? 5)),
        minutesPerEnd: numberValue(String(formData.get('minutesPerEnd') ?? 8)),
        bufferMinutes,
      }
    : {
        mode: timeMode,
        minutes: numberValue(String(formData.get('minutes') ?? 45)),
        bufferMinutes,
      };
  if (timeMode === 'timed' && formData.has('extraEnds')) {
    time.extraEnds = numberValue(String(formData.get('extraEnds'))) as 0 | 1 | 2;
  }
  const config: StageConfig = {
    ...defaultStageConfig(format),
    pointsToWin,
    advanceCount: isLastStage
      ? null
      : numberValue(String(formData.get('advanceCount') ?? stage.config.advanceCount ?? 2)),
    time,
  };

  if (
    !isLastStage
    && (format === 'round_robin' || format === 'group_double_elim')
    && formData.has('groupAdvanceCounts')
  ) {
    config.groupAdvanceCounts = formData.getAll('groupAdvanceCounts').map((value) => numberValue(String(value)));
  }

  if (format === 'round_robin') {
    if (timeMode !== 'open' && formData.has('allowDraws')) config.allowDraws = formData.get('allowDraws') === 'true';
    config.groupCount = numberValue(String(formData.get('groupCount') ?? 1));
    if (formData.has('groupMethod')) {
      config.groupMethod = String(formData.get('groupMethod')) as StageConfig['groupMethod'];
    } else if (stage.existingStageId !== null && stage.config.format === 'round_robin') {
      if (stage.config.groupMethod === undefined) delete config.groupMethod;
      else config.groupMethod = stage.config.groupMethod;
    }
    if (formData.has('sameUnit')) {
      config.sameUnit = String(formData.get('sameUnit')) as StageConfig['sameUnit'];
    } else if (stage.existingStageId !== null && stage.config.format === 'round_robin') {
      if (stage.config.sameUnit === undefined) delete config.sameUnit;
      else config.sameUnit = stage.config.sameUnit;
    }
  } else if (format === 'swiss') {
    config.roundCount = numberValue(String(formData.get('roundCount') ?? 3));
  } else if (format === 'double_elim') {
    config.grandFinal = String(formData.get('grandFinal') ?? 'none') as GrandFinalMode;
    config.placementScope = numberValue(String(formData.get('placementScope') ?? 2)) as PlacementScope;
    if (formData.get('placementRule') === 'legacy') delete config.placementRule;
    else config.placementRule = 'band';
  } else if (format === 'single_elim') {
    config.placementScope = numberValue(String(formData.get('placementScope') ?? 2)) as PlacementScope;
  } else if (format === 'group_double_elim') {
    config.groupCount = numberValue(String(formData.get('groupCount') ?? stage.config.groupCount ?? 2));
    config.groupMethod = String(
      formData.get('groupMethod') ?? stage.config.groupMethod ?? 'random',
    ) as StageConfig['groupMethod'];
    config.sameUnit = String(
      formData.get('sameUnit') ?? stage.config.sameUnit ?? 'separate',
    ) as StageConfig['sameUnit'];
    config.placementRule = 'band';
    config.placementScope = numberValue(
      String(formData.get('placementScope') ?? stage.config.placementScope ?? 2),
    ) as PlacementScope;
    config.tieMode = String(
      formData.get('tieMode') ?? stage.config.tieMode ?? 'playoff',
    ) as StageConfig['tieMode'];
  }

  if (format === 'single_elim' || format === 'double_elim') {
    const tie = String(formData.get('tieMode') ?? 'playoff') === 'tie' ? 'tie' : 'playoff';
    if (tie === 'playoff' && stage.config.format === format && stage.config.tieMode === undefined) {
      delete config.tieMode;
    } else {
      config.tieMode = tie;
    }
  }

  const ranking = <K extends 'tiebreakRule' | 'crossGroupRule' | 'finalRankingRule'>(key: K) => {
    if (formData.has(key)) {
      config[key] = String(formData.get(key)) as StageConfig[K];
    } else if (stage.existingStageId !== null) {
      if (key === 'tiebreakRule' && stage.config.format !== format) {
        if (tiebreakRuleAllowed(format, stage.config.tiebreakRule)) config.tiebreakRule = stage.config.tiebreakRule;
        return;
      }
      if (stage.config[key] === undefined) delete config[key];
      else config[key] = stage.config[key];
    }
  };
  ranking('tiebreakRule');
  ranking('crossGroupRule');
  ranking('finalRankingRule');
  if (stage.existingStageId !== null && keepUnsetLegacySwissRule(stage.config, config) !== config) {
    delete config.tiebreakRule;
  }

  delete config.pairingRule;
  if (stage.config.pairingRule !== undefined) config.pairingRule = stage.config.pairingRule;
  if (stage.config.byeRule !== undefined) config.byeRule = stage.config.byeRule;
  const pairedConfig = readPairingFields(config, formData, stage.existingStageId !== null, context);

  return {
    ...stage,
    name: String(formData.get('name') ?? stage.name),
    config: pairedConfig,
  };
}
