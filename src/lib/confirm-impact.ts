/**
 * Pure impact-summary builders for Organizer v2 confirmation sheets (494 / E1 / CF1 / CF2).
 *
 * Uses only client-side data already available on each page; fields that depend
 * on later slices (such as adjusted/locked match counts from S12) accept an
 * optional count defaulting to 0.
 */

function lockedImpacts(lockedMatchCount?: number): string[] {
  return lockedMatchCount && lockedMatchCount > 0 ? [`已鎖定 ${lockedMatchCount.toLocaleString('zh-TW')} 場`] : [];
}

export interface ConfirmSheetSpec {
  level: 1 | 2 | 3 | 4;
  title: string;
  body?: string;
  impacts: string[];
  checkLabel?: string;
  confirmLabel: string;
  danger?: boolean;
}

export function shouldConfirmDivisionAllocation(params: {
  isNew: boolean;
  changedAllocation: boolean;
  structureLocked: boolean;
  clearableMatchCount: number;
}): boolean {
  return !params.isNew
    && params.changedAllocation
    && !params.structureLocked
    && params.clearableMatchCount > 0;
}

export function buildDivisionAllocationConfirm(params: {
  divisionName: string;
  clearableMatchCount: number;
  daysChanged?: boolean;
  windowsChanged?: boolean;
  courtsChanged?: boolean;
  lockedMatchCount?: number;
}): ConfirmSheetSpec {
  const parts: string[] = [];
  if (params.daysChanged) parts.push('比賽日');
  if (params.windowsChanged) parts.push('時段');
  if (params.courtsChanged) parts.push('場地');
  const scope = parts.length > 0 ? parts.join('、') : '比賽日與場地';

  return {
    level: 1,
    title: `修改${params.divisionName}的${scope}`,
    impacts: [
      `${params.clearableMatchCount.toLocaleString('zh-TW')} 場${params.divisionName}的賽程會清除`,
      ...lockedImpacts(params.lockedMatchCount),
      '修改後回「賽程」重新產生，或用「補進空檔」只排這一組。',
    ],
    confirmLabel: '清除並修改',
  };
}

export function buildDeleteDivisionConfirm(params: {
  divisionName: string;
  teamCount?: number;
  stageCount?: number;
  unstartedMatchCount?: number;
  lockedMatchCount?: number;
}): ConfirmSheetSpec {
  const impacts: string[] = [];
  if (params.teamCount !== undefined) {
    impacts.push(`${params.teamCount.toLocaleString('zh-TW')} 隊隊伍會刪除`);
  } else {
    impacts.push('這組的隊伍會刪除');
  }

  if (params.stageCount !== undefined && params.stageCount > 0) {
    impacts.push(`${params.stageCount.toLocaleString('zh-TW')} 個賽制階段會刪除`);
  } else if (params.stageCount === undefined) {
    impacts.push('這組的賽制階段會刪除');
  }

  if (params.unstartedMatchCount !== undefined && params.unstartedMatchCount > 0) {
    impacts.push(`${params.unstartedMatchCount.toLocaleString('zh-TW')} 場賽程會刪除`);
  }

  impacts.push(...lockedImpacts(params.lockedMatchCount));
  impacts.push('如果有進行中的比賽或已公布結果，就無法刪除');
  impacts.push('無法復原');

  return {
    level: 4,
    title: '刪除組別',
    body: `確定要刪除「${params.divisionName}」嗎？完整名稱必須逐字相同，包含前後空白。`,
    impacts,
    confirmLabel: '刪除組別',
    danger: true,
  };
}

export function buildStageStructureConfirm(params: {
  divisionName?: string;
  stageOrder: number;
  stageName: string;
  affectedStages: string;
  clearMatchCount: number;
  unaffectedStages: string;
  blockedCount: number;
  lockedMatchCount?: number;
}): ConfirmSheetSpec & { level: 2 } {
  const title = params.divisionName
    ? `修改${params.divisionName}階段 ${params.stageOrder} 的賽制`
    : `修改階段 ${params.stageOrder}「${params.stageName}」的賽制`;
  const checkLabel = `我了解會清除上述 ${params.clearMatchCount.toLocaleString('zh-TW')} 場，修改後要到「產生賽程」重新產生`;

  if (params.blockedCount > 0) {
    return {
      level: 2,
      title,
      impacts: [
        `受影響階段：${params.affectedStages}`,
        `無法清除：${params.blockedCount.toLocaleString('zh-TW')} 場已有比分或進行中`,
        ...lockedImpacts(params.lockedMatchCount),
        `不受影響：${params.unaffectedStages}`,
      ],
      checkLabel,
      confirmLabel: '清除並修改',
    };
  }

  const clearLine = params.clearMatchCount > 0
    ? `${params.clearMatchCount.toLocaleString('zh-TW')} 場未開始的賽程會清除`
    : '目前沒有賽程會清除，但目前的抽籤結果會清除';

  return {
    level: 2,
    title,
    impacts: [
      `受影響階段：${params.affectedStages}`,
      clearLine,
      ...lockedImpacts(params.lockedMatchCount),
      `不受影響：${params.unaffectedStages}`,
      '修改後需要重新產生賽程。',
    ],
    checkLabel,
    confirmLabel: '清除並修改',
  };
}

export function buildApplyStagePlanConfirm(params: {
  initialStages: readonly { existingStageId: string | null; name: string }[];
  nextStages: readonly { existingStageId: string | null; name: string }[];
  stageMatchCounts?: Readonly<Record<string, number>>;
  clearsDraw: boolean;
  clearedDrawStageNames?: readonly string[];
  lockedMatchCount?: number;
}): ConfirmSheetSpec & { level: 2 } {
  const keptIds = new Set(
    params.nextStages
      .map((stage) => stage.existingStageId)
      .filter((id): id is string => id !== null),
  );
  const removedNames = params.initialStages
    .filter((stage) => stage.existingStageId !== null && !keptIds.has(stage.existingStageId))
    .map((stage) => stage.name || '未命名階段');
  const clearedMatchCount = Object.values(params.stageMatchCounts ?? {}).reduce(
    (sum, count) => sum + count,
    0,
  );

  const impacts: string[] = [];
  if (params.initialStages.length > 0) {
    impacts.push(
      removedNames.length > 0
        ? `會取代目前的 ${params.initialStages.length.toLocaleString('zh-TW')} 個階段（刪除「${removedNames.join('」、「')}」），尚未儲存的修改會一併儲存`
        : `會取代目前的 ${params.initialStages.length.toLocaleString('zh-TW')} 個階段，尚未儲存的修改會一併儲存`,
    );
  } else {
    impacts.push(`會新增 ${params.nextStages.length.toLocaleString('zh-TW')} 個階段，尚未儲存的修改會一併儲存`);
  }

  impacts.push(
    clearedMatchCount > 0
      ? `目前的 ${clearedMatchCount.toLocaleString('zh-TW')} 場賽程會清除`
      : '只儲存階段設定，不會產生賽程',
  );

  impacts.push(...lockedImpacts(params.lockedMatchCount));
  if (params.clearsDraw) {
    const drawNames = params.clearedDrawStageNames?.filter((name) => name.length > 0) ?? [];
    impacts.push(
      drawNames.length > 0
        ? `會清除目前的抽籤（${drawNames.join('、')}）`
        : '會清除目前的抽籤',
    );
  }

  return {
    level: 2,
    title: '套用階段規劃',
    body: `即將套用 ${params.nextStages.length.toLocaleString('zh-TW')} 個階段。`,
    impacts,
    confirmLabel: '套用階段規劃',
  };
}

export function buildDeleteStageConfirm(params: {
  stageName: string;
  scoredMatchCount: number;
  drawClearRequired?: boolean;
  lockedMatchCount?: number;
}): ConfirmSheetSpec {
  const impacts = [
    '這個階段的賽程和參賽名單會一併刪除',
    '後面階段的順序會自動往前補',
  ];
  impacts.push(...lockedImpacts(params.lockedMatchCount));
  if (params.drawClearRequired) {
    impacts.push('目前的抽籤結果會一併清除');
  }
  if (params.scoredMatchCount > 0) {
    impacts.push(`其中 ${params.scoredMatchCount.toLocaleString('zh-TW')} 場已有比分，刪除後成績無法復原`);
  }

  return {
    level: 1,
    title: '刪除賽制階段',
    body: `確定要刪除「${params.stageName}」嗎？`,
    impacts,
    confirmLabel: params.drawClearRequired ? '清除抽籤並刪除' : '確認刪除',
    danger: true,
  };
}

export function buildSetupRedrawConfirm(params: {
  stageName: string;
  currentVersionLabel: string;
  stale: boolean;
  staleMessage: string;
}): ConfirmSheetSpec {
  return {
    level: 1,
    title: `重新抽籤「${params.stageName}」`,
    impacts: [
      params.stale
        ? `${params.staleMessage}，會依目前的隊伍名單重新抽籤`
        : `會取代目前的抽籤（${params.currentVersionLabel}）`,
      '尚未產生賽程，不會清除任何場次',
      '按「產生賽程」時會直接使用新的抽籤',
    ],
    confirmLabel: '重新抽籤',
    danger: true,
  };
}

export function buildClearDrawConfirm(params: { stageName: string }): ConfirmSheetSpec {
  return {
    level: 1,
    title: `取消「${params.stageName}」的抽籤`,
    body: '清除後隨時可以重新抽籤。',
    impacts: [
      '目前的抽籤結果會清除',
      '尚未產生賽程，不會清除任何場次',
      '直接按「產生賽程」時，會自動重新抽籤',
    ],
    confirmLabel: '取消抽籤',
    danger: true,
  };
}

export function buildAfterScheduleRedrawConfirm(params: {
  stageName: string;
  affectedLabels: readonly string[];
  affectedMatchCount: number;
  blockedMatchCount: number;
  nextVersionLabel: string;
  lockedMatchCount?: number;
}): ConfirmSheetSpec {
  const impacts: string[] = [];
  if (params.blockedMatchCount > 0) {
    impacts.push(`受影響階段有 ${params.blockedMatchCount.toLocaleString('zh-TW')} 場已有比分、進行中或已結束，無法重新抽籤`);
  } else if (params.affectedMatchCount > 0) {
    impacts.push(`會清除 ${params.affectedLabels.join('、') || '這個階段'}的賽程（共 ${params.affectedMatchCount.toLocaleString('zh-TW')} 場）`);
    impacts.push('重新產生賽程時，整個賽事的時間可能會重新排過');
  } else {
    impacts.push('目前沒有場次會清除');
    impacts.push('會產生新的抽籤版本，下次產生賽程時會直接使用');
  }

  impacts.push(...lockedImpacts(params.lockedMatchCount));
  return {
    level: 3,
    title: `重新抽籤「${params.stageName}」`,
    impacts,
    checkLabel: params.affectedMatchCount > 0
      ? `我了解這 ${params.affectedMatchCount.toLocaleString('zh-TW')} 場賽程會清除，並產生新的${params.nextVersionLabel}`
      : `我了解不會清除任何場次，並會產生新的${params.nextVersionLabel}`,
    confirmLabel: '重新抽籤',
    danger: true,
  };
}

export function buildRegenerateImpactLines(params: {
  baseImpacts: readonly string[];
  adjustedMatchCount?: number;
  lockedMatchCount?: number;
}): {
  level: 1 | 2;
  impacts: string[];
  checkLabel?: string;
} {
  const adjusted = params.adjustedMatchCount ?? 0;
  const locked = params.lockedMatchCount ?? 0;
  const extra: string[] = [];
  if (adjusted > 0) {
    extra.push(`${adjusted.toLocaleString('zh-TW')} 場已調整、沒鎖定，會被蓋掉`);
  }
  if (locked > 0) {
    extra.push(`${locked.toLocaleString('zh-TW')} 場已鎖定，不動`);
  }
  return {
    level: adjusted > 0 ? 2 : 1,
    impacts: [...extra, ...params.baseImpacts],
    ...(adjusted > 0 ? { checkLabel: `我了解 ${adjusted.toLocaleString('zh-TW')} 場已調整的會被蓋掉` } : {}),
  };
}

export function buildGenerationScopeLines(params: {
  divisionNames: readonly string[];
  storedMatchCount: number;
  rescheduledMatchCount: number;
}): string[] {
  const impacts = [
    `本次會產生${params.divisionNames.join('、')}的賽程。`,
    `本次範圍內已有 ${params.storedMatchCount.toLocaleString('zh-TW')} 場。`,
  ];
  if (params.rescheduledMatchCount > 0) {
    impacts.push(
      `其中 ${params.rescheduledMatchCount.toLocaleString('zh-TW')} 場會重新排定時間與場地。`,
      '本次重排的場次會重新編號。已列印的賽程表請重新列印。',
    );
  }
  return impacts;
}

/** Confirmation sheet when moving a division order on the schedule step (clears tournament schedule). */
export function buildReorderDivisionConfirm(params: {
  divisionName: string;
  direction: 'up' | 'down';
  matchCount?: number;
  lockedMatchCount?: number;
}): ConfirmSheetSpec {
  const action = params.direction === 'up' ? '上移' : '下移';
  const impacts: string[] = [];
  if (params.matchCount !== undefined && params.matchCount > 0) {
    impacts.push(`全部 ${params.matchCount.toLocaleString('zh-TW')} 場尚未開始的賽程都會清除`);
  } else {
    impacts.push('全部尚未開始的賽程都會清除');
  }
  impacts.push(...lockedImpacts(params.lockedMatchCount));
  impacts.push('修改順序後要重新產生賽程，會照新的組別順序排');
  impacts.push('如果有進行中的比賽或已有比分，就無法調整順序');

  return {
    level: 1,
    title: `${action}「${params.divisionName}」`,
    impacts,
    confirmLabel: '清除並調整',
  };
}
