'use client';

import { useCallback, useEffect, useState, type PointerEvent, type RefObject } from 'react';
import { Button, Callout, ChoiceCard, Icon } from '@/ds';
import {
  STAGE_PLAN_MAX_STAGE_COUNT,
  type StagePlanItem,
  type StagePlanPreviewStage,
} from '@/lib/stages/stage-plan';
import type { StageFormat } from '@/lib/engine';
import { FORMAT_LABELS } from '@/lib/stages/labels';
import {
  stageCardDetailText,
  stageCardRuleText,
  stageCardStageLabel,
  type SyncedChangeInfo,
} from './stage-editor-model';
import styles from './StagePlanEditor.module.css';

export interface FormatCardItem {
  key: string;
  format: StageFormat;
  groupCount?: number;
  label: string;
  description: string;
}

export interface PresetOptionItem {
  value: string;
  label: string;
  description: string;
  dashed?: boolean;
}

interface StageFlowDiagramProps {
  stages: readonly StagePlanItem[];
  previewStages: readonly StagePlanPreviewStage[];
  rosterCount: number;
  rosterCountUnknown?: boolean;
  totalMatches: number | null;
  selectedClientKey: string | null;
  locked: boolean;
  addDisabled: boolean;
  busy: boolean;
  syncInfo: SyncedChangeInfo | null;
  presetsOpen: boolean;
  hasExistingPlan: boolean;
  activePreset: string | null;
  readOnlyPreview?: {
    stages: readonly StagePlanItem[];
    estimatedTeamCount: number | null;
    hasTeams: boolean;
  };
  mainPresets: readonly PresetOptionItem[];
  morePresets: readonly PresetOptionItem[];
  formatCards: readonly FormatCardItem[];
  draggingFormatKey: string | null;
  activeInsertAt: number | null;
  hasSwissStage: boolean;
  flowRef: RefObject<HTMLOListElement | null>;
  onTogglePresetsOpen: (open: boolean) => void;
  onChoosePreset: (value: string) => void;
  onStartFormatDrag: (event: PointerEvent<HTMLButtonElement>, card: FormatCardItem) => void;
  onInsertFormatCard: (card: FormatCardItem) => void;
  onSelectStage: (clientKey: string) => void;
  onAddNextStage: () => void;
  onUndoSync: () => void;
  onClear?: () => void;
}

const COMPACT_ADD_THRESHOLD_PX = 124;

export function StageFlowDiagram(props: StageFlowDiagramProps) {
  const {
    stages,
    previewStages,
    rosterCount,
    rosterCountUnknown,
    totalMatches,
    selectedClientKey,
    locked,
    addDisabled,
    busy,
    syncInfo,
    presetsOpen,
    hasExistingPlan,
    activePreset,
    readOnlyPreview,
    mainPresets,
    morePresets,
    formatCards,
    draggingFormatKey,
    activeInsertAt,
    hasSwissStage,
    flowRef,
  } = props;

  const atStageLimit = stages.length >= STAGE_PLAN_MAX_STAGE_COUNT;
  const canAdd = !locked && !addDisabled && !busy && !atStageLimit;
  const syncedKeySet = new Set(syncInfo?.stageKeys ?? []);
  const [compactAdd, setCompactAdd] = useState(false);
  const displayedStages = readOnlyPreview?.stages ?? stages;

  const measureCompactAdd = useCallback(() => {
    const list = flowRef.current;
    if (!list || stages.length === 0) return;
    const listRect = list.getBoundingClientRect();
    if (listRect.width <= 0) return;
    const cards = list.querySelectorAll<HTMLElement>('[data-stage-card="true"]');
    const lastCard = cards[cards.length - 1];
    if (!lastCard) return;
    const lastRect = lastCard.getBoundingClientRect();
    const usedOnRow = lastRect.right - listRect.left;
    const remaining = listRect.width - usedOnRow;
    const nextCompact = remaining < COMPACT_ADD_THRESHOLD_PX;
    setCompactAdd((prev) => (prev === nextCompact ? prev : nextCompact));
  }, [flowRef, stages.length]);

  useEffect(() => {
    const list = flowRef.current;
    if (!list || stages.length === 0) return;
    const frameId = window.requestAnimationFrame(measureCompactAdd);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measureCompactAdd);
    observer?.observe(list);
    return () => {
      window.cancelAnimationFrame(frameId);
      observer?.disconnect();
    };
  }, [flowRef, stages.length, canAdd, totalMatches, rosterCount, measureCompactAdd]);

  const palette = (
    <div className={styles.paletteGrid} role="group" aria-label="新增階段賽制">
      {formatCards.map((card) => (
        <button
          key={card.key}
          type="button"
          className={styles.formatCard}
          disabled={locked || addDisabled || busy}
          aria-label={`將「${card.label}」加到流程最後`}
          data-dragging={draggingFormatKey === card.key ? 'true' : undefined}
          onPointerDown={hasExistingPlan ? undefined : (event) => props.onStartFormatDrag(event, card)}
          onClick={() => props.onInsertFormatCard(card)}
        >
          <Icon name={locked ? 'lock' : 'grip-vertical'} size={16} color="var(--text-muted)" />
          <span className={styles.formatCardCopy}>
            <strong>{card.label}</strong>
            <small>{card.description}</small>
          </span>
        </button>
      ))}
    </div>
  );

  const emptyFlow = (
    <ol ref={flowRef} className={styles.flowEmptyList} aria-label="由左到右的階段規劃">
      <li className={styles.emptyFlow} data-active={activeInsertAt !== null ? 'true' : undefined}>
        <Icon name="arrow-down" size={18} />
        <strong>把上方的賽制拖到這裡，新增第一個階段</strong>
        <span>也可以直接點一下賽制卡片，會自動加到最後</span>
      </li>
    </ol>
  );

  function renderPreset(preset: PresetOptionItem) {
    const selected = activePreset === preset.value;
    return (
      <ChoiceCard
        key={preset.value}
        type="button"
        className={styles.presetTile}
        selected={selected}
        tone="ink"
        dashed={preset.dashed && !selected}
        style={{
          display: 'grid',
          padding: selected
            ? 'calc(var(--space-4) - 3 * var(--border-w)) calc(var(--space-4) - var(--border-w))'
            : 'calc(var(--space-4) - 2 * var(--border-w)) var(--space-4)',
          borderColor: selected ? 'var(--n-900)' : 'var(--border-strong)',
          opacity: locked || addDisabled || busy ? 0.55 : undefined,
        }}
        disabled={locked || addDisabled || busy}
        onClick={() => props.onChoosePreset(preset.value)}
      >
        <strong>{preset.label}</strong>
        <span className={styles.presetDescription} title={preset.description}>{preset.description}</span>
        {selected && <span className={styles.presetCheck}><Icon name="check" size={14} /></span>}
      </ChoiceCard>
    );
  }

  return (
    <div className={styles.flowWrap}>
      {presetsOpen && (
        <div className={styles.presetPanel} data-expanded={hasExistingPlan} aria-label={hasExistingPlan ? '更換範本' : '從範本開始'}>
          {hasExistingPlan && (
            <div className={styles.presetPanelHeader}>
              <strong>更換範本</strong>
              <span>點選後會取代目前流程</span>
              <span className={styles.sp} />
              <Button type="button" variant="ghost" size="sm" iconRight="chevron-up" onClick={() => props.onTogglePresetsOpen(false)}>
                收起
              </Button>
            </div>
          )}
          <div className={styles.presetList}>
            {mainPresets.map(renderPreset)}
          </div>
          {readOnlyPreview === undefined && (
            <>
              <details className={styles.morePresets}>
                <summary>更多起點</summary>
                <div className={styles.presetList}>{morePresets.map(renderPreset)}</div>
              </details>
              {palette}
            </>
          )}
        </div>
      )}

      {presetsOpen && displayedStages.length > 0 && <hr className={styles.presetDivider} aria-hidden="true" />}

      {displayedStages.length === 0 && emptyFlow}

      {readOnlyPreview !== undefined && (
        <p className={styles.templatePreviewHint}>
          {readOnlyPreview.hasTeams ? '尚未儲存。' : '尚未儲存。加入隊伍後依隊數分組。'}
        </p>
      )}

      {displayedStages.length > 0 && (
        <div className={`${styles.flw}${props.onClear === undefined ? '' : ` ${styles.templateFlow}`}`}>
          <ol ref={flowRef} className={styles.flowr} aria-label="賽制階段流程">
            {displayedStages.map((stage, index) => {
              const isSelected = stage.clientKey === selectedClientKey;
              const isTargetSynced = syncedKeySet.has(stage.clientKey);
              const nextStage = index + 1 < stages.length ? stages[index + 1] : null;
              const isSourceSynced = syncInfo !== null && (
                syncInfo.sourceStageKey === stage.clientKey
                || (syncInfo.sourceStageKey === undefined && nextStage !== null && syncedKeySet.has(nextStage.clientKey))
              );
              const previewStage = previewStages[index];
              const fallbackEntrantCount = index === 0 && !rosterCountUnknown ? rosterCount : null;
              const line1 = readOnlyPreview === undefined
                ? stageCardStageLabel(index, previewStage?.entrantCount ?? fallbackEntrantCount, rosterCountUnknown)
                : `階段 ${index + 1}${index === 0 && readOnlyPreview.estimatedTeamCount !== null
                    ? ` · 估計 ${readOnlyPreview.estimatedTeamCount} 隊` : ''}`;
              const line2 = stage.name || '未命名階段';
              const line3 = readOnlyPreview === undefined ? stageCardDetailText(stage.config, previewStage)
                : index === 0
                  ? `${stage.config.format === 'group_double_elim' ? '分組雙敗' : '分組循環'} · 依隊數分組`
                  : FORMAT_LABELS[stage.config.format];
              const line4 = stageCardRuleText(stage, index === displayedStages.length - 1, previewStage);
              const lines = (
                <>
                  <span className={`${styles.scL1}${isTargetSynced ? ` ${styles.syl}` : ''}`} title={line1}>{line1}</span>
                  <span className={styles.scL2} title={line2}>{line2}</span>
                  <span className={styles.scL3} title={line3}>{line3}</span>
                  <span className={`${styles.scL4}${isSourceSynced ? ` ${styles.syl}` : ''}`} title={line4}>{line4}</span>
                </>
              );

              return (
                <li key={stage.clientKey} className={styles.flowStep}>
                  <span className={styles.flowCardSlot} data-stage-card="true">
                    {readOnlyPreview !== undefined ? (
                      <span className={`${styles.sc} ${styles.previewStageCard}`}>{lines}</span>
                    ) : <button
                      type="button"
                      className={`${styles.sc}${isSelected ? ` ${styles.scOn}` : ''}`}
                      aria-expanded={isSelected}
                      aria-label={`階段 ${index + 1} ${line2}，${line3}`}
                      onClick={() => props.onSelectStage(stage.clientKey)}
                    >
                      {lines}
                    </button>}
                  </span>
                  {index < displayedStages.length - 1 && (
                    <span className={styles.sa} aria-hidden="true" data-flow-arrow="true">
                      <Icon name="arrow-right" size={16} />
                    </span>
                  )}
                </li>
              );
            })}
            {canAdd && readOnlyPreview === undefined && (
              <li>
                {compactAdd ? (
                  <button
                    type="button"
                    className={styles.addi}
                    aria-label="加下一階段"
                    onClick={props.onAddNextStage}
                  >
                    <Icon name="plus" size={16} aria-hidden="true" />
                  </button>
                ) : (
                  <button
                    type="button"
                    className={styles.addst}
                    onClick={props.onAddNextStage}
                  >
                    <Icon name="plus" size={14} aria-hidden="true" />
                    加下一階段
                  </button>
                )}
              </li>
            )}
          </ol>

          <div className={styles.flowTotal}>
            <span className={`${styles.mcnt}${readOnlyPreview === undefined ? '' : ` ${styles.previewTotal}`}`} aria-live="polite">
              <b className={styles.disp}>{readOnlyPreview !== undefined || totalMatches === null ? '—' : totalMatches.toLocaleString('zh-TW')}</b> 場
              {hasSwissStage && <span className={styles.mcntNote}>（瑞士制只試算第 1 輪）</span>}
            </span>
            {props.onClear !== undefined && (
              <Button className={styles.clearPlanButton} type="button" variant="ghost" size="sm" iconLeft="rotate-ccw"
                disabled={locked || busy} onClick={props.onClear}>
                清空
              </Button>
            )}
          </div>
        </div>
      )}

      {syncInfo !== null && (
        <Callout
          tone="info"
          icon="refresh-cw"
          title={syncInfo.message}
          action={<Button type="button" variant="secondary" size="sm" iconLeft="undo-2" iconSize={14}
            style={{ background: 'var(--surface)' }} onClick={props.onUndoSync}>復原</Button>}
        />
      )}

    </div>
  );
}
