'use client';

import { useEffect, useEffectEvent, useRef, useState, type ComponentPropsWithoutRef, type CSSProperties, type ReactNode } from 'react';
import {
  Badge,
  Button,
  Callout,
  Field,
  HelpPopover,
  IconButton,
  Input,
  SegmentedControl,
  Select,
  Switch,
} from '@/ds';
import type {
  ByeRule,
  CrossGroupRule,
  FinalRankingRule,
  GrandFinalMode,
  PairingRule,
  PlacementScope,
  StageConfig,
  StageFormat,
  TimeMode,
  TieMode,
} from '@/lib/engine';
import { configuredSwissByeScore, defaultSwissByeLoseScore } from '@/lib/engine/tiebreak-order';
import {
  FIELD_LABELS,
  LIMITS,
  STAGE_FORMATS,
} from '@/lib/stages/config';
import {
  FORMAT_LABELS,
  GRAND_FINAL_LABELS,
  groupLabel,
} from '@/lib/stages/labels';
import {
  GROUP_ADVANCE_COUNT_MAX,
  GROUP_ADVANCE_COUNT_MIN,
  hasUnequalGroupAdvanceCounts,
} from '@/lib/stages/group-advance-counts';
import {
  CROSS_GROUP_RULE_OPTIONS,
  FINAL_RANKING_RULE_OPTIONS,
} from '@/lib/stages/ranking-text';
import { stageRankingPreview } from '@/lib/stages/ranking-preview';
import type { StagePlanError, StagePlanItem } from '@/lib/stages/stage-plan';
import { ROUND_ROBIN_CYCLES_ENABLED } from '@/lib/engine/round-robin-cycles';
import { CYCLE_COUNT_OPTIONS } from './stage-cycle-field';
import { TiebreakOrderField } from './tiebreak-order/TiebreakOrderField';
import type { TiebreakRule } from '@/lib/engine/tiebreak';
import type { SetStageTiebreakRuleResult } from './tiebreak-order/tiebreak-rule-action';
import { byeChoiceErrors, planPairingUi, planStageContext } from './stage-pairing-ui';
import {
  allowedPlacementScopes,
  computeAdvancedSettings,
  convertStageFormat,
  isLegacyPairingLocked,
} from './stage-editor-model';
import styles from './StagePlanEditor.module.css';

interface StageInlineEditorProps {
  stage: StagePlanItem;
  stageIndex: number;
  stages: readonly StagePlanItem[];
  storedStage: StagePlanItem | undefined;
  rosterCount: number;
  entrantCount: number | null;
  rankingConfig: StageConfig | undefined;
  locked: boolean;
  hasScores?: boolean;
  tiebreakEditableWhileLocked?: boolean;
  onSaveTiebreakRuleWhileLocked?: (rule: TiebreakRule) => Promise<SetStageTiebreakRuleResult['status']>;
  nameDisabled?: boolean;
  deleteDisabled: boolean;
  syncedFields: readonly string[];
  stageError: StagePlanError | null;
  stageErrors?: readonly StagePlanError[];
  onEditPreviousAdvance?: () => void;
  otherErrorStages?: readonly StagePlanItem[];
  onPresentAdvancedErrors?: (fields: readonly StagePlanError['field'][]) => boolean;
  onFieldPresentationReady?: () => void;
  defaultAdvancedOpen?: boolean;
  onChangeStage: (nextStage: StagePlanItem, options?: { syncDownstream?: boolean }) => void;
  onMoveStage: (offset: -1 | 1) => void;
  onRequestDelete: () => void;
  onCollapse: () => void;
}

const SLIDER_MIN = 30;
const SLIDER_MAX = 70;
const SLIDER_STEP = 5;
const SLIDER_MARKS = [30, 35, 40, 45, 50, 55, 60, 65, 70] as const;
const SLIDER_TICK_LABELS = [30, 50, 70] as const;

function cellPlacement(r2: number, c2: number | string, r1: number, c1: number | string): CSSProperties {
  return {
    '--r2': r2,
    '--c2': c2,
    '--r1': r1,
    '--c1': c1,
  } as CSSProperties;
}

function EditorField({
  label,
  labelHelp,
  hint,
  hintAction,
  error,
  errorAction,
  htmlFor,
  className,
  children,
}: {
  label: string;
  labelHelp?: ReactNode;
  hint?: string;
  hintAction?: ReactNode;
  error?: string;
  errorAction?: ReactNode;
  htmlFor?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={`${styles.fld}${className ? ` ${className}` : ''}`}>
      <div className={styles.fldHead}>
        {labelHelp ? (
          <div className={styles.fldTitleWithHelp}>
            <label htmlFor={htmlFor} className={styles.fldLabel}>{label}</label>
            {labelHelp}
          </div>
        ) : <label htmlFor={htmlFor} className={styles.fldLabel}>{label}</label>}
        {hint && <span className={styles.lh}>{hint}</span>}
        {hintAction}
      </div>
      {children}
      {error && (errorAction ? (
        <Callout tone="danger" body={error} action={errorAction} />
      ) : (
        <span className={styles.err} role="alert">
          {error}
        </span>
      ))}
    </div>
  );
}

function EditorSegmented({
  value,
  options,
  disabled,
  onChange,
  'aria-label': ariaLabel,
}: {
  value: string;
  options: readonly { value: string; label: string }[];
  disabled?: boolean;
  onChange: (value: string) => void;
  'aria-label': string;
}) {
  return <SegmentedControl
    role={disabled ? 'group' : undefined}
    aria-label={ariaLabel}
    aria-disabled={disabled || undefined}
    disabled={disabled}
    staticIndicator={disabled}
    tone="ink"
    size="sm"
    className={disabled ? styles.lockedSegmented : styles.seg216}
    value={value}
    options={[...options]}
    onChange={onChange}
  />;
}

type DraftNumberInputProps = Omit<ComponentPropsWithoutRef<'input'>, 'value' | 'onChange' | 'min' | 'max' | 'size'> & {
  value: number | null;
  min: number;
  max: number;
  native?: boolean;
  invalid?: boolean;
  commitOutOfRange?: boolean;
  onCommit: (value: number) => void;
};

function DraftNumberInput({ value, min, max, native, invalid, disabled, commitOutOfRange, onCommit, ...props }: DraftNumberInputProps) {
  const [draft, setDraft] = useState<{ text: string; original: number | null } | null>(null);
  const pending = useRef(false);
  const current = !disabled && draft?.original === value ? draft : null;
  if (draft !== current) setDraft(current);

  function commit() {
    if (!pending.current) return;
    pending.current = false;
    setDraft(null);
    if (current === null || current.text === '' || (!commitOutOfRange && !/^[0-9]+$/.test(current.text))) return;
    const next = Number(current.text);
    if (!Number.isFinite(next) || next === value) return;
    if (!commitOutOfRange && (!Number.isSafeInteger(next) || next < min || next > max)) return;
    onCommit(next);
  }

  const inputProps: Omit<ComponentPropsWithoutRef<'input'>, 'size'> = {
    ...props,
    type: 'number',
    step: 1,
    min,
    max,
    disabled,
    value: current?.text ?? (value === null ? '' : String(value)),
    onChange: (event) => {
      pending.current = true;
      setDraft({ text: event.currentTarget.value, original: value });
    },
    onBlur: commit,
    onKeyDown: (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      commit();
    },
  };
  return native
    ? <input {...inputProps} data-stage-draft-number />
    : <Input {...inputProps} data-stage-draft-number invalid={invalid} />;
}

function CustomSegmented({
  ariaLabel,
  presetOptions,
  value,
  isCustomActive,
  disabled,
  readOnlyCustom,
  customInputId,
  customInputLabel,
  customValue,
  customUnit,
  customMin,
  customMax,
  onSelectPreset,
  onOpenCustom,
  onChangeCustom,
}: {
  ariaLabel: string;
  presetOptions: readonly { value: string; label: string }[];
  value: string;
  isCustomActive: boolean;
  disabled: boolean;
  readOnlyCustom?: boolean;
  customInputId: string;
  customInputLabel: string;
  customValue: number | null;
  customUnit: string;
  customMin: number;
  customMax: number;
  onSelectPreset: (val: string) => void;
  onOpenCustom: () => void;
  onChangeCustom: (value: number) => void;
}) {
  if (!isCustomActive) {
    return (
      <EditorSegmented
        aria-label={ariaLabel}
        value={value}
        disabled={disabled}
        options={[...presetOptions, { value: 'custom', label: '自訂' }]}
        onChange={(val) => {
          if (disabled) return;
          if (val === 'custom') onOpenCustom();
          else onSelectPreset(val);
        }}
      />
    );
  }

  const gridClass = presetOptions.length === 4 ? styles.segCustom4 : styles.segCustom3;

  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      aria-disabled={disabled || undefined}
      className={`${styles.segCustom} ${gridClass}${disabled ? ` ${styles.segCustomDisabled}` : ''}`}
    >
      {presetOptions.map((opt) => (
        <button
          key={opt.value}
          type="button"
          disabled={disabled}
          aria-pressed={false}
          className={styles.segCustomBtn}
          onClick={() => {
            if (!disabled) onSelectPreset(opt.value);
          }}
        >
          {opt.label}
        </button>
      ))}
      {readOnlyCustom ? (
        <span className={`${styles.cin} ${styles.cinRo}`} aria-label={customInputLabel}>
          <span className={styles.cinVal}>{customValue}</span>
          <small>{customUnit}</small>
        </span>
      ) : (
        <label className={styles.cin}>
          <DraftNumberInput
            native
            id={customInputId}
            min={customMin}
            max={customMax}
            disabled={disabled}
            aria-label={customInputLabel}
            value={customValue}
            onCommit={onChangeCustom}
          />
          <small>{customUnit}</small>
        </label>
      )}
    </div>
  );
}

function MinutesIntensitySlider({
  id,
  value,
  disabled,
  invalid,
  label,
  onChange,
}: {
  id: string;
  value: number;
  disabled: boolean;
  invalid?: boolean;
  label: string;
  onChange: (nextMinutes: number) => void;
}) {
  const clamped = Math.min(SLIDER_MAX, Math.max(SLIDER_MIN, value));
  const percent = ((clamped - SLIDER_MIN) / (SLIDER_MAX - SLIDER_MIN)) * 100;

  return (
    <div className={styles.sldc}>
      <div className={styles.sld}>
        <div className={styles.trk}>
          <span className={styles.fill} style={{ width: `${percent}%` }} />
          {SLIDER_MARKS.map((mark) => {
            const left = ((mark - SLIDER_MIN) / (SLIDER_MAX - SLIDER_MIN)) * 100;
            const passed = clamped >= mark;
            const minor = mark % 10 !== 0;
            return (
              <span
                key={mark}
                className={`${styles.tk} ${passed ? styles.tkOn : ''} ${minor ? styles.tkMn : ''}`}
                style={{ left: `${left}%` }}
              />
            );
          })}
          <span className={styles.th} style={{ left: `${percent}%` }} />
          <input
            type="range"
            className={styles.sldRange}
            aria-label={label}
            min={SLIDER_MIN}
            max={SLIDER_MAX}
            step={SLIDER_STEP}
            value={clamped}
            disabled={disabled}
            onChange={(event) => onChange(Number(event.target.value))}
          />
        </div>
        <div className={styles.tkl}>
          {SLIDER_TICK_LABELS.map((mark) => {
            const left = ((mark - SLIDER_MIN) / (SLIDER_MAX - SLIDER_MIN)) * 100;
            return (
              <span key={mark} style={{ left: `${left}%` }}>
                {mark}
              </span>
            );
          })}
        </div>
      </div>
      <div className={`${styles.unitInputWrap} ${styles.narrowInputWrap}`}>
        <DraftNumberInput
          id={id}
          min={LIMITS.minutes.min}
          max={LIMITS.minutes.max}
          value={Number.isFinite(value) ? value : null}
          disabled={disabled}
          invalid={invalid}
          aria-label={`${label}（分鐘）`}
          onCommit={onChange}
        />
        <span className={styles.unitSuffix}>分鐘</span>
      </div>
    </div>
  );
}

interface GridFieldEntry {
  key: string;
  node: ReactNode;
}

export function StageInlineEditor(props: StageInlineEditorProps) {
  const {
    stage,
    stageIndex,
    stages,
    storedStage,
    rosterCount,
    entrantCount,
    rankingConfig,
    locked,
    deleteDisabled,
    syncedFields,
    stageError,
    stageErrors,
    otherErrorStages,
    onPresentAdvancedErrors,
    defaultAdvancedOpen = false,
  } = props;

  const [advOpen, setAdvOpen] = useState(defaultAdvancedOpen);
  const [tiebreakSaveStatus, setTiebreakSaveStatus] = useState<SetStageTiebreakRuleResult['status']>();
  const [openHelp, setOpenHelp] = useState<'tieMode' | 'finalRankingRule' | null>(null);
  const [customPointsOpen, setCustomPointsOpen] = useState(false);
  const [customAdvanceOpen, setCustomAdvanceOpen] = useState(
    () => hasUnequalGroupAdvanceCounts(stage.config),
  );
  const [perGroupOpen, setPerGroupOpen] = useState(
    () => hasUnequalGroupAdvanceCounts(stage.config),
  );

  const config = stage.config;
  const forfeitWinScore = config.forfeitWinScore ?? config.pointsToWin;
  const format = config.format;
  const isLastStage = stageIndex === stages.length - 1;
  const grouped = format === 'round_robin' || format === 'group_double_elim';
  const groupCount = config.groupCount ?? (format === 'group_double_elim' ? 2 : 1);
  const context = planStageContext(stages, stageIndex, rosterCount);
  const pairing = planPairingUi(stage, storedStage, context, locked);
  const byeErrors = pairing.visible && pairing.needsByes ? byeChoiceErrors(format, context) : {};
  const legacyPairingLocked = isLegacyPairingLocked(stage, storedStage);
  const legacyDoubleElim =
    format === 'double_elim'
    && stage.existingStageId !== null
    && storedStage?.config.format === 'double_elim'
    && storedStage.config.placementRule === undefined;

  const advancedSummary = computeAdvancedSettings({
    stage,
    index: stageIndex,
    stages,
    rosterCount,
    storedStage,
  });

  const syncedFieldSet = new Set(syncedFields);
  const idBase = `stage-inline-${stage.clientKey}`;
  const allErrors = stageErrors ?? (stageError ? [stageError] : []);
  const errorFor = (field: string) => allErrors.find((err) => err.field === field)?.message;
  const editPreviousAdvance = props.onEditPreviousAdvance;
  const errorActionFor = (field: StagePlanError['field']) => editPreviousAdvance
    && allErrors.find((err) => err.field === field)?.errorSource === 'previousAdvanceCount'
    ? (
      <Button type="button" variant="secondary" size="sm" onClick={editPreviousAdvance}>
        修改第 {stageIndex} 階段晉級隊數
      </Button>
    )
    : undefined;
  const rankingPreview = advOpen && rankingConfig &&
    !errorFor('format') && !errorFor('placementScope') && !errorFor('placementRule') && !errorFor('groupCount')
    ? stageRankingPreview({ ...rankingConfig, finalRankingRule: advancedSummary.finalRankingRule }, entrantCount, rosterCount)
    : {};

  function updateHelp(field: 'tieMode' | 'finalRankingRule', open: boolean) {
    setOpenHelp((current) => open ? field : current === field ? null : current);
  }

  function updateConfig(patch: Partial<StageConfig>, syncDownstream = false) {
    props.onChangeStage(
      { ...stage, config: { ...config, ...patch } },
      { syncDownstream },
    );
  }

  function updateTime(patch: Partial<StageConfig['time']>) {
    props.onChangeStage({
      ...stage,
      config: { ...config, time: { ...config.time, ...patch } },
    });
  }

  // Group sizes helper hint
  const perGroupHint = (() => {
    if (!grouped || entrantCount === null || groupCount < 1) return undefined;
    const base = Math.floor(entrantCount / groupCount);
    const rem = entrantCount % groupCount;
    if (groupCount === 1) return `${entrantCount} 隊一組`;
    if (rem === 0) return `每組 ${base} 隊`;
    return `每組 ${base}–${base + 1} 隊`;
  })();

  // Advance quick selector for grouped stages with >= 2 groups
  const showAdvanceControl = !isLastStage || format === 'group_double_elim';
  const showGroupedAdvanceControl = grouped && groupCount >= 2;
  const currentAdvance = config.advanceCount ?? null;
  const maxAdvance = Math.min(LIMITS.advance.max, entrantCount ?? LIMITS.advance.max);
  const maxGroups = entrantCount === null
    ? LIMITS.groups.max : Math.min(LIMITS.groups.max, Math.floor(entrantCount / 2));
  const maxRounds = entrantCount === null
    ? LIMITS.rounds.max : Math.min(LIMITS.rounds.max, Math.max(1, entrantCount - (entrantCount % 2 === 0 ? 1 : 0)));
  const maxGroupAdvance = entrantCount === null
    ? GROUP_ADVANCE_COUNT_MAX : Math.min(GROUP_ADVANCE_COUNT_MAX, Math.ceil(entrantCount / groupCount));
  const unequalGroupAdv = hasUnequalGroupAdvanceCounts(config);
  const perGroupMode = perGroupOpen || unequalGroupAdv;
  const isEvenGroupedAdvance =
    grouped
    && groupCount >= 2
    && !unequalGroupAdv
    && currentAdvance !== null
    && currentAdvance % groupCount === 0;
  const perGroupAdvanceVal = isEvenGroupedAdvance ? currentAdvance / groupCount : null;
  const quickPerGroupPreset =
    !customAdvanceOpen && !perGroupMode && perGroupAdvanceVal !== null && [1, 2, 3, 4].includes(perGroupAdvanceVal)
      ? String(perGroupAdvanceVal)
      : 'custom';

  // Target points segmented value
  const presetPoints = [9, 11, 13] as const;
  const isPresetPoint = presetPoints.includes(config.pointsToWin as 9 | 11 | 13);
  const pointsChoice = !customPointsOpen && isPresetPoint ? String(config.pointsToWin) : 'custom';

  // Placement scope options capped at 8 (or DE legacy 2/4/8)
  const maxGroupEntrants = format === 'group_double_elim' && entrantCount !== null && groupCount > 0
    ? Math.floor(entrantCount / groupCount)
    : undefined;
  const scopeOptions = allowedPlacementScopes(format, legacyDoubleElim, maxGroupEntrants)
    .map((scope) => ({ value: String(scope), label: `前 ${scope} 名` }));
  const currentScope = String(config.placementScope ?? 2);
  const currentScopeLabel = scopeOptions.find((o) => o.value === currentScope)?.label ?? `前 ${currentScope} 名`;

  const showPlacementScope = format === 'single_elim' || format === 'double_elim' || format === 'group_double_elim';
  const showExtraEnds = config.time.mode === 'timed';

  const groupAdvanceCounts = config.groupAdvanceCounts
    ?? Array.from({ length: groupCount }, () => Math.max(1, perGroupAdvanceVal ?? 2));

  const formatOptions = STAGE_FORMATS.map((f) => ({ value: f, label: FORMAT_LABELS[f] }));
  const currentFormatLabel = FORMAT_LABELS[format];
  const currentGrandFinal = config.grandFinal ?? 'none';
  const currentGrandFinalLabel = GRAND_FINAL_LABELS[currentGrandFinal];

  // Build Left Column (結構) in §4 order
  const leftFields: GridFieldEntry[] = [
    {
      key: 'format',
      node: (
        <EditorField label="賽制" htmlFor={`${idBase}-format`} error={errorFor('format')} errorAction={errorActionFor('format')}>
          <div className={styles.select216} title={currentFormatLabel}>
            <Select
              id={`${idBase}-format`}
              value={format}
              disabled={locked}
              title={currentFormatLabel}
              options={formatOptions}
              onChange={(event) => {
                const nextFormat = event.target.value as StageFormat;
                const converted = convertStageFormat(stage, nextFormat, isLastStage, context);
                setPerGroupOpen(false);
                setCustomAdvanceOpen(false);
                props.onChangeStage(converted, { syncDownstream: true });
              }}
            />
          </div>
        </EditorField>
      ),
    },
  ];

  if (grouped) {
    leftFields.push({
      key: 'groupCount',
      node: (
        <EditorField label="分組數" htmlFor={`${idBase}-groupCount`} hint={perGroupHint} error={errorFor('groupCount')} errorAction={errorActionFor('groupCount')}>
          <div className={`${styles.unitInputWrap} ${styles.narrowInputWrap}`}>
            <DraftNumberInput
              id={`${idBase}-groupCount`}
              aria-label="分組數"
              min={format === 'group_double_elim' ? 2 : LIMITS.groups.min}
              max={maxGroups}
              disabled={locked}
              value={groupCount}
              invalid={Boolean(errorFor('groupCount'))}
              onCommit={(nextGroups) => {
                const nextConfig: StageConfig = {
                  ...config,
                  groupCount: nextGroups,
                };
                if (nextGroups < 2) {
                  delete nextConfig.groupAdvanceCounts;
                  setPerGroupOpen(false);
                } else if (nextConfig.groupAdvanceCounts !== undefined || perGroupMode) {
                  const prevPer = nextConfig.groupAdvanceCounts?.[0] ?? perGroupAdvanceVal ?? 2;
                  nextConfig.groupAdvanceCounts = Array.from(
                    { length: nextGroups },
                    (_, i) => nextConfig.groupAdvanceCounts?.[i] ?? prevPer,
                  );
                  nextConfig.advanceCount = nextConfig.groupAdvanceCounts.reduce((a, b) => a + b, 0);
                } else if (!isLastStage && perGroupAdvanceVal !== null && nextGroups >= 2) {
                  nextConfig.advanceCount = perGroupAdvanceVal * nextGroups;
                }
                props.onChangeStage({ ...stage, config: nextConfig }, { syncDownstream: true });
              }}
            />
            <span className={styles.unitSuffix}>組</span>
          </div>
        </EditorField>
      ),
    });
  }

  if (ROUND_ROBIN_CYCLES_ENABLED && format === 'round_robin') {
    leftFields.push({
      key: 'cycleCount',
      node: (
        <EditorField label="循環次數" error={errorFor('cycleCount')}>
          <EditorSegmented aria-label="循環次數" disabled={locked}
            value={String(config.cycleCount ?? 1)} options={CYCLE_COUNT_OPTIONS}
            onChange={value => {
              if (locked) return;
              const nextConfig = { ...config };
              if (value === '1') delete nextConfig.cycleCount;
              else nextConfig.cycleCount = Number(value);
              props.onChangeStage({ ...stage, config: nextConfig });
            }} />
        </EditorField>
      ),
    });
  }

  if (format === 'swiss') {
    leftFields.push({
      key: 'roundCount',
      node: (
        <EditorField label="輪數" htmlFor={`${idBase}-roundCount`} error={errorFor('roundCount')} errorAction={errorActionFor('roundCount')}>
          <div className={`${styles.unitInputWrap} ${styles.narrowInputWrap}`}>
            <DraftNumberInput
              id={`${idBase}-roundCount`}
              min={LIMITS.rounds.min}
              max={maxRounds}
              disabled={locked}
              value={config.roundCount ?? 3}
              invalid={Boolean(errorFor('roundCount'))}
              onCommit={(roundCount) => updateConfig({ roundCount })}
            />
            <span className={styles.unitSuffix}>輪</span>
          </div>
        </EditorField>
      ),
    });
  }

  if (!grouped && showPlacementScope) {
    leftFields.push({
      key: 'placementScope',
      node: (
        <EditorField
          label="名次範圍"
          htmlFor={`${idBase}-placementScope`}
          error={errorFor('placementScope')}
          errorAction={errorActionFor('placementScope')}
          className={syncedFieldSet.has('placementScope') ? styles.syncField : undefined}
        >
          <div className={styles.select104} title={currentScopeLabel}>
            <Select
              id={`${idBase}-placementScope`}
              value={currentScope}
              disabled={locked}
              title={currentScopeLabel}
              options={scopeOptions}
              onChange={(event) => updateConfig({ placementScope: Number(event.target.value) as PlacementScope })}
            />
          </div>
        </EditorField>
      ),
    });
  }

  if (showAdvanceControl) {
    if (showGroupedAdvanceControl) {
      const canSetPerGroup = !isLastStage && !locked;
      const showPerGroupBtn = quickPerGroupPreset === 'custom' && !perGroupMode && canSetPerGroup;
      const advanceHint = perGroupMode
        ? undefined
        : isLastStage
          ? '分組雙敗不得作為最後階段'
          : currentAdvance !== null
            ? `共 ${currentAdvance} 隊進階段 ${stageIndex + 2}`
            : undefined;

      leftFields.push({
        key: 'advanceCount',
        node: (
          <EditorField
            label="每組晉級"
            htmlFor={quickPerGroupPreset === 'custom' && !perGroupMode ? `${idBase}-advanceCount` : undefined}
            hint={showPerGroupBtn ? undefined : advanceHint}
            hintAction={showPerGroupBtn ? (
              <button
                type="button"
                className={styles.lk2}
                onClick={() => {
                  const seed = perGroupAdvanceVal ?? 2;
                  const counts = Array.from({ length: groupCount }, () => seed);
                  setPerGroupOpen(true);
                  setCustomAdvanceOpen(true);
                  props.onChangeStage(
                    {
                      ...stage,
                      config: {
                        ...config,
                        groupAdvanceCounts: counts,
                        advanceCount: counts.reduce((a, b) => a + b, 0),
                      },
                    },
                    { syncDownstream: true },
                  );
                }}
              >
                各組分別設定
              </button>
            ) : undefined}
            error={errorFor('advanceCount') ?? (perGroupMode ? undefined : errorFor('groupAdvanceCounts'))}
            errorAction={errorActionFor(errorFor('advanceCount') || perGroupMode ? 'advanceCount' : 'groupAdvanceCounts')}
          >
            <CustomSegmented
              ariaLabel="每組晉級"
              presetOptions={[
                { value: '1', label: '1' },
                { value: '2', label: '2' },
                { value: '3', label: '3' },
                { value: '4', label: '4' },
              ]}
              value={quickPerGroupPreset}
              isCustomActive={quickPerGroupPreset === 'custom'}
              disabled={locked}
              readOnlyCustom={perGroupMode}
              customInputId={`${idBase}-advanceCount`}
              customInputLabel="晉級總隊數"
              customValue={currentAdvance}
              customUnit="隊"
              customMin={LIMITS.advance.min}
              customMax={maxAdvance}
              onSelectPreset={(val) => {
                setCustomAdvanceOpen(false);
                setPerGroupOpen(false);
                const perGroup = Number(val);
                const nextConfig: StageConfig = {
                  ...config,
                  advanceCount: perGroup * groupCount,
                };
                delete nextConfig.groupAdvanceCounts;
                props.onChangeStage({ ...stage, config: nextConfig }, { syncDownstream: true });
              }}
              onOpenCustom={() => setCustomAdvanceOpen(true)}
              onChangeCustom={(total) => {
                const nextConfig: StageConfig = { ...config, advanceCount: total };
                delete nextConfig.groupAdvanceCounts;
                props.onChangeStage({ ...stage, config: nextConfig }, { syncDownstream: true });
              }}
            />
          </EditorField>
        ),
      });
    } else {
      leftFields.push({
        key: 'advanceCount',
        node: (
          <EditorField
            label="晉級隊數"
            htmlFor={`${idBase}-advanceCount`}
            hint={`進階段 ${stageIndex + 2}`}
            error={errorFor('advanceCount')}
            errorAction={errorActionFor('advanceCount')}
          >
            <div className={`${styles.unitInputWrap} ${styles.narrowInputWrap}`}>
              <DraftNumberInput
                id={`${idBase}-advanceCount`}
                min={LIMITS.advance.min}
                max={maxAdvance}
                disabled={locked}
                invalid={Boolean(errorFor('advanceCount'))}
                value={currentAdvance}
                onCommit={(nextVal) => {
                  props.onChangeStage(
                    { ...stage, config: { ...config, advanceCount: nextVal } },
                    { syncDownstream: true },
                  );
                }}
              />
              <span className={styles.unitSuffix}>隊</span>
            </div>
          </EditorField>
        ),
      });
    }
  }

  if (format === 'group_double_elim') {
    leftFields.push({
      key: 'placementScope',
      node: (
        <EditorField
          label="名次範圍"
          htmlFor={`${idBase}-placementScope`}
          error={errorFor('placementScope')}
          errorAction={errorActionFor('placementScope')}
          className={syncedFieldSet.has('placementScope') ? styles.syncField : undefined}
        >
          <div className={styles.select104} title={currentScopeLabel}>
            <Select
              id={`${idBase}-placementScope`}
              value={currentScope}
              disabled={locked}
              title={currentScopeLabel}
              options={scopeOptions}
              onChange={(event) => updateConfig({ placementScope: Number(event.target.value) as PlacementScope })}
            />
          </div>
        </EditorField>
      ),
    });
  }

  // Build Right Column (比賽) in §4 order
  const rightFields: GridFieldEntry[] = [
    {
      key: 'timeMode',
      node: (
        <EditorField label="比賽方式" error={errorFor('timeMode')}>
          <EditorSegmented
            aria-label="比賽方式"
            value={config.time.mode}
            disabled={locked}
            options={[
              { value: 'timed', label: '限時' },
              { value: 'ends', label: '限局數' },
              { value: 'open', label: '不限時' },
            ]}
            onChange={(val) => {
              if (locked) return;
              const nextMode = val as TimeMode;
              const nextConfig: StageConfig = {
                ...config,
                time: nextMode === 'timed'
                  ? {
                      mode: 'timed',
                      minutes: config.time.minutes ?? 45,
                      extraEnds: config.time.extraEnds ?? 1,
                      bufferMinutes: config.time.bufferMinutes,
                    }
                  : nextMode === 'ends'
                    ? {
                        mode: 'ends',
                        endsLimit: config.time.endsLimit ?? 5,
                        minutesPerEnd: config.time.minutesPerEnd ?? 8,
                        bufferMinutes: config.time.bufferMinutes,
                      }
                    : {
                        mode: 'open',
                        minutes: config.time.minutes ?? 45,
                        bufferMinutes: config.time.bufferMinutes,
                      },
              };
              if (nextMode === 'open') delete nextConfig.allowDraws;
              props.onChangeStage({ ...stage, config: nextConfig });
            }}
          />
        </EditorField>
      ),
    },
  ];

  if (config.time.mode === 'ends') {
    rightFields.push(
      {
        key: 'endsLimit',
        node: (
          <EditorField label="局數上限" htmlFor={`${idBase}-endsLimit`} error={errorFor('endsLimit')}>
            <div className={`${styles.unitInputWrap} ${styles.narrowInputWrap}`}>
              <DraftNumberInput
                id={`${idBase}-endsLimit`}
                min={LIMITS.ends.min}
                max={LIMITS.ends.max}
                disabled={locked}
                invalid={Boolean(errorFor('endsLimit'))}
                value={config.time.endsLimit ?? 5}
                onCommit={(endsLimit) => updateTime({ endsLimit })}
              />
              <span className={styles.unitSuffix}>局</span>
            </div>
          </EditorField>
        ),
      },
      {
        key: 'minutesPerEnd',
        node: (
          <EditorField label="每局估算" htmlFor={`${idBase}-minutesPerEnd`} error={errorFor('minutesPerEnd')}>
            <div className={`${styles.unitInputWrap} ${styles.narrowInputWrap}`}>
              <DraftNumberInput
                id={`${idBase}-minutesPerEnd`}
                min={LIMITS.minutesPerEnd.min}
                max={LIMITS.minutesPerEnd.max}
                disabled={locked}
                invalid={Boolean(errorFor('minutesPerEnd'))}
                value={config.time.minutesPerEnd ?? 8}
                onCommit={(minutesPerEnd) => updateTime({ minutesPerEnd })}
              />
              <span className={styles.unitSuffix}>分鐘</span>
            </div>
          </EditorField>
        ),
      },
    );
  } else {
    const minutesLabel = config.time.mode === 'timed' ? '單場時間' : '估算時間';
    rightFields.push({
      key: 'minutes',
      node: (
        <EditorField label={minutesLabel} htmlFor={`${idBase}-minutes`} error={errorFor('minutes')}>
          <MinutesIntensitySlider
            key={config.time.mode}
            id={`${idBase}-minutes`}
            label={minutesLabel}
            value={config.time.minutes ?? 45}
            disabled={locked}
            invalid={Boolean(errorFor('minutes'))}
            onChange={(minutes) => updateTime({ minutes })}
          />
        </EditorField>
      ),
    });
  }

  if (showExtraEnds) {
    rightFields.push({
      key: 'extraEnds',
      node: (
        <EditorField label="時間到再打" error={errorFor('extraEnds')}>
          <EditorSegmented
            aria-label="時間到再打"
            value={config.time.extraEnds === undefined ? '' : String(config.time.extraEnds)}
            disabled={locked}
            options={[
              { value: '0', label: '0 局' },
              { value: '1', label: '1 局' },
              { value: '2', label: '2 局' },
            ]}
            onChange={(val) => {
              if (!locked) updateTime({ extraEnds: Number(val) as 0 | 1 | 2 });
            }}
          />
        </EditorField>
      ),
    });
  }

  rightFields.push({
    key: 'pointsToWin',
    node: (
      <EditorField
        label="目標分數"
        htmlFor={pointsChoice === 'custom' ? `${idBase}-pointsToWin` : undefined}
        error={errorFor('pointsToWin')}
      >
        <CustomSegmented
          ariaLabel="目標分數"
          presetOptions={[
            { value: '9', label: '9' },
            { value: '11', label: '11' },
            { value: '13', label: '13' },
          ]}
          value={pointsChoice}
          isCustomActive={pointsChoice === 'custom'}
          disabled={locked}
          customInputId={`${idBase}-pointsToWin`}
          customInputLabel="自訂目標分數"
          customValue={config.pointsToWin}
          customUnit="分"
          customMin={LIMITS.points.min}
          customMax={LIMITS.points.max}
          onSelectPreset={(val) => {
            setCustomPointsOpen(false);
            updateConfig({ pointsToWin: Number(val) });
          }}
          onOpenCustom={() => setCustomPointsOpen(true)}
          onChangeCustom={(pointsToWin) => updateConfig({ pointsToWin })}
        />
      </EditorField>
    ),
  });

  // Build Advanced Settings Left & Right Columns (§4)
  const advLeftFields: GridFieldEntry[] = [];
  if (advancedSummary.visibleFields.groupMethod) {
    advLeftFields.push({
      key: 'groupMethod',
      node: (
        <EditorField label="分組方式" error={errorFor('groupMethod')}>
          <EditorSegmented
            aria-label="分組方式"
            value={config.groupMethod ?? 'random'}
            disabled={locked}
            options={[
              { value: 'random', label: '隨機' },
              { value: 'seed', label: '依種子蛇形' },
            ]}
            onChange={(val) => !locked && updateConfig({ groupMethod: val as 'random' | 'seed' })}
          />
        </EditorField>
      ),
    });
  }
  if (advancedSummary.visibleFields.sameUnit) {
    advLeftFields.push({
      key: 'sameUnit',
      node: (
        <EditorField label="同單位" error={errorFor('sameUnit')}>
          <EditorSegmented
            aria-label="同單位"
            value={config.sameUnit ?? 'separate'}
            disabled={locked}
            options={[
              { value: 'separate', label: '盡量不同組' },
              { value: 'allow', label: '允許同組' },
            ]}
            onChange={(val) => !locked && updateConfig({ sameUnit: val as 'separate' | 'allow' })}
          />
        </EditorField>
      ),
    });
  }
  if (advancedSummary.visibleFields.crossGroupRule) {
    advLeftFields.push({
      key: 'crossGroupRule',
      node: (
        <EditorField label="跨組比較" error={errorFor('crossGroupRule')}>
          <EditorSegmented
            aria-label="跨組比較"
            value={config.crossGroupRule ?? advancedSummary.defaults.crossGroupRule}
            disabled={locked}
            options={CROSS_GROUP_RULE_OPTIONS.map((opt) => ({
              value: opt.value,
              label: opt.label.replace('（舊規則）', ''),
            }))}
            onChange={(val) => !locked && updateConfig({ crossGroupRule: val as CrossGroupRule })}
          />
        </EditorField>
      ),
    });
  }
  if (advancedSummary.visibleFields.tieMode) {
    advLeftFields.push({
      key: 'tieMode',
      node: (
        <EditorField
          label="同輪淘汰的名次"
          labelHelp={
            <HelpPopover label="同輪淘汰的名次說明" open={openHelp === 'tieMode'} onOpenChange={(open) => updateHelp('tieMode', open)}>
              <p>名次範圍內，同一輪輸掉的隊伍怎麼分名次。</p>
              <p>加賽分出名次：再打名次戰分出先後。例：4 強輸的 2 隊打季軍賽，分出第 3、4 名。</p>
              <p>並列：不再比，並列同名次，後面名次跳號。例：4 強輸的 2 隊並列第 3，下一名是第 5。</p>
              <p>名次範圍外的隊伍不加賽，看「最終名次」。</p>
            </HelpPopover>
          }
          hint={(config.tieMode ?? 'playoff') !== 'playoff' ? '預設 加賽分出名次' : undefined}
          error={errorFor('tieMode')}
        >
          <EditorSegmented
            aria-label="同輪淘汰的名次"
            value={config.tieMode ?? 'playoff'}
            disabled={locked}
            options={[
              { value: 'playoff', label: '加賽分出名次' },
              { value: 'tie', label: '並列' },
            ]}
            onChange={(val) => !locked && updateConfig({ tieMode: val as TieMode })}
          />
          {rankingPreview.tieMode && <Field hint={rankingPreview.tieMode} role="status" />}
        </EditorField>
      ),
    });
  }
  if (advancedSummary.visibleFields.finalRankingRule) {
    advLeftFields.push({
      key: 'finalRankingRule',
      node: (
        <EditorField
          label="最終名次"
          labelHelp={
            <HelpPopover label="最終名次說明" open={openHelp === 'finalRankingRule'} onOpenChange={(open) => updateHelp('finalRankingRule', open)}>
              <p>名次範圍外的隊伍要不要排名次。</p>
              <p>分段並列：依在哪一輪、哪個階段被淘汰並列。例：8 強輸的 4 隊並列第 5，16 強輸的 8 隊並列第 9，預賽沒晉級的排在後面。</p>
              <p>只公布名次範圍：只公布名次範圍內的名次，其他隊伍沒有名次。</p>
            </HelpPopover>
          }
          error={errorFor('finalRankingRule')}
        >
          <EditorSegmented
            aria-label="最終名次"
            value={advancedSummary.finalRankingRule}
            disabled={locked}
            options={FINAL_RANKING_RULE_OPTIONS.map((opt) => ({
              value: opt.value,
              label: opt.label.replace('（舊規則）', ''),
            }))}
            onChange={(val) => !locked && updateConfig({ finalRankingRule: val as FinalRankingRule })}
          />
          {rankingPreview.finalRankingRule && <Field hint={rankingPreview.finalRankingRule} role="status" />}
        </EditorField>
      ),
    });
  }
  if (advancedSummary.visibleFields.grandFinal) {
    advLeftFields.push({
      key: 'grandFinal',
      node: (
        <EditorField label="冠軍賽" htmlFor={`${idBase}-grandFinal`} error={errorFor('grandFinal')}>
          <div className={styles.select216} title={currentGrandFinalLabel}>
            <Select
              id={`${idBase}-grandFinal`}
              disabled={locked}
              title={currentGrandFinalLabel}
              value={currentGrandFinal}
              options={(Object.keys(GRAND_FINAL_LABELS) as GrandFinalMode[]).map((val) => ({
                value: val,
                label: GRAND_FINAL_LABELS[val],
              }))}
              onChange={(event) => updateConfig({ grandFinal: event.target.value as GrandFinalMode })}
            />
          </div>
        </EditorField>
      ),
    });
  }
  if (advancedSummary.visibleFields.pairingRule) {
    advLeftFields.push({
      key: 'pairingRule',
      node: (
        <EditorField
          label="晉級配對"
          hint={legacyPairingLocked ? '沿用舊規則' : undefined}
          error={errorFor('pairingRule')}
          className={syncedFieldSet.has('pairingRule') ? styles.syncField : undefined}
        >
          {legacyPairingLocked ? (
            <div className={styles.wideInputWrap}>
              <Input value="沿用舊規則" disabled readOnly aria-label="晉級配對" />
            </div>
          ) : (
            <EditorSegmented
              aria-label="晉級配對"
              value={pairing.pairingRule}
              disabled={locked || !pairing.pairingEditable}
              options={[
                { value: 'crossover-v1', label: '固定交叉' },
                { value: 'draw-v1', label: '隨機抽籤' },
              ]}
              onChange={(val) => {
                if (locked || !pairing.pairingEditable) return;
                if (val === 'crossover-v1' && pairing.crossoverDisabled) return;
                updateConfig({ pairingRule: val as PairingRule });
              }}
            />
          )}
        </EditorField>
      ),
    });
  }
  if (advancedSummary.visibleFields.byeRule) {
    advLeftFields.push({
      key: 'byeRule',
      node: (
        <EditorField
          label="輪空處理"
          hint={legacyPairingLocked ? '沿用舊規則' : undefined}
          error={errorFor('byeRule')}
          className={syncedFieldSet.has('byeRule') ? styles.syncField : undefined}
        >
          {legacyPairingLocked ? (
            <div className={styles.wideInputWrap}>
              <Input value="沿用舊規則" disabled readOnly aria-label="輪空處理" />
            </div>
          ) : (
            <EditorSegmented
              aria-label="輪空處理"
              value={pairing.byeRule ?? ''}
              disabled={locked || !pairing.byeEditable}
              options={[
                { value: 'draw', label: '隨機抽籤' },
                ...(byeErrors['fill-best-next'] ? [] : [{ value: 'fill-best-next', label: '擇優遞補' }]),
              ]}
              onChange={(val) => {
                if (locked || !pairing.byeEditable) return;
                updateConfig({ byeRule: val as ByeRule });
              }}
            />
          )}
        </EditorField>
      ),
    });
  }

  const advRightFields: GridFieldEntry[] = [
    {
      key: 'bufferMinutes',
      node: (
        <EditorField label="場間緩衝" htmlFor={`${idBase}-bufferMinutes`} error={errorFor('bufferMinutes')}>
          <div className={`${styles.unitInputWrap} ${styles.narrowInputWrap}`}>
            <DraftNumberInput
              id={`${idBase}-bufferMinutes`}
              min={LIMITS.buffer.min}
              max={LIMITS.buffer.max}
              disabled={locked}
              invalid={Boolean(errorFor('bufferMinutes'))}
              value={config.time.bufferMinutes}
              onCommit={(bufferMinutes) => updateTime({ bufferMinutes })}
            />
            <span className={styles.unitSuffix}>分鐘</span>
          </div>
        </EditorField>
      ),
    },
    {
      key: 'forfeitWinScore',
      node: (
        <EditorField label="棄權比分" htmlFor={`${idBase}-forfeitWinScore`} error={errorFor('forfeitWinScore') ?? errorFor('forfeitLoseScore')}>
          <div className={styles.forfeitScorePair}>
            <span className={styles.inputPrefix} aria-hidden="true">勝方</span>
            <DraftNumberInput
              id={`${idBase}-forfeitWinScore`}
              aria-label={FIELD_LABELS.forfeitWinScore}
              min={1}
              max={config.pointsToWin}
              disabled={locked}
              invalid={Boolean(errorFor('forfeitWinScore'))}
              value={forfeitWinScore}
              onCommit={(score) => updateConfig({ forfeitWinScore: score === config.pointsToWin ? undefined : score })}
            />
            <span className={styles.inputPrefix} aria-hidden="true">棄權方</span>
            <DraftNumberInput
              id={`${idBase}-forfeitLoseScore`}
              aria-label={FIELD_LABELS.forfeitLoseScore}
              min={0}
              max={forfeitWinScore - 1}
              disabled={locked}
              invalid={Boolean(errorFor('forfeitLoseScore'))}
              value={config.forfeitLoseScore ?? 0}
              onCommit={(score) => updateConfig({ forfeitLoseScore: score === 0 ? undefined : score })}
            />
          </div>
        </EditorField>
      ),
    },
  ];
  if (advancedSummary.visibleFields.byeScore) {
    const { for: win, against: lose } = configuredSwissByeScore(config.pointsToWin, config);
    advRightFields.push({
      key: 'byeWinScore',
      node: (
        <EditorField label="輪空比分" htmlFor={`${idBase}-byeWinScore`} error={errorFor('byeWinScore') ?? errorFor('byeLoseScore')}>
          <div className={styles.forfeitScorePair}>
            <span className={styles.inputPrefix} aria-hidden="true">得分</span>
            <DraftNumberInput
              id={`${idBase}-byeWinScore`}
              aria-label={FIELD_LABELS.byeWinScore}
              aria-invalid={Boolean(errorFor('byeWinScore')) || undefined}
              min={1}
              max={config.pointsToWin}
              disabled={locked}
              invalid={Boolean(errorFor('byeWinScore'))}
              commitOutOfRange
              value={config.byeWinScore ?? win}
              onCommit={(score) => updateConfig({ byeWinScore: score === config.pointsToWin ? undefined : score })}
            />
            <span className={styles.inputPrefix} aria-hidden="true">失分</span>
            <DraftNumberInput
              id={`${idBase}-byeLoseScore`}
              aria-label={FIELD_LABELS.byeLoseScore}
              aria-invalid={Boolean(errorFor('byeLoseScore')) || undefined}
              min={0}
              max={win - 1}
              disabled={locked}
              invalid={Boolean(errorFor('byeLoseScore'))}
              commitOutOfRange
              value={config.byeLoseScore ?? lose}
              onCommit={(score) => updateConfig({
                byeLoseScore: score === defaultSwissByeLoseScore(config.pointsToWin, win) ? undefined : score,
              })}
            />
          </div>
        </EditorField>
      ),
    });
  }
  if (advancedSummary.visibleFields.allowDraws) {
    advRightFields.push({
      key: 'allowDraws',
      node: (
        <EditorField label="允許平手" error={errorFor('allowDraws')}>
          <div className={styles.tg2}>
            <Switch
              checked={config.allowDraws ?? false}
              disabled={locked}
              tone="accent"
              aria-label="允許平手"
              onChange={(checked: boolean) => updateConfig({ allowDraws: checked })}
            />
          </div>
        </EditorField>
      ),
    });
  }

  const showPerGroupRow = grouped && groupCount >= 2 && !isLastStage && perGroupMode;
  const groupAdvanceError = errorFor('groupAdvanceCounts');
  const groupAdvanceErrorAction = errorActionFor('groupAdvanceCounts');
  const showTiebreak = advancedSummary.visibleFields.tiebreakRule;
  const showLastGroupedDoubleElimError = isLastStage && format === 'group_double_elim';
  const mainErrorFields = new Set(['name', ...leftFields.map(({ key }) => key), ...rightFields.map(({ key }) => key)]);
  const showGroupAdvanceErrorAtControl = showAdvanceControl && showGroupedAdvanceControl
    && !perGroupMode && !errorFor('advanceCount');
  if (showPerGroupRow || showGroupAdvanceErrorAtControl) {
    mainErrorFields.add('groupAdvanceCounts');
  }
  if (showLastGroupedDoubleElimError) mainErrorFields.add('stages');

  const advancedErrorFields = new Set([...advLeftFields.map(({ key }) => key), ...advRightFields.map(({ key }) => key)]);
  advancedErrorFields.add('forfeitLoseScore');
  if (advancedSummary.visibleFields.byeScore) advancedErrorFields.add('byeLoseScore');
  if (showTiebreak) advancedErrorFields.add('tiebreakRule');
  const advancedErrors = allErrors.filter(({ field }) => advancedErrorFields.has(field));
  const fallbackErrors = allErrors.filter(({ field }) => !mainErrorFields.has(field) && !advancedErrorFields.has(field));
  if (!advOpen) fallbackErrors.push(...advancedErrors);

  const advancingPresentation = useRef(false);
  const notifyFieldPresentationReady = useEffectEvent(() => props.onFieldPresentationReady?.());
  useEffect(() => {
    if (advancedErrors.length > 0 && onPresentAdvancedErrors?.(advancedErrors.map(({ field }) => field)) && !advOpen) {
      advancingPresentation.current = true;
      // eslint-disable-next-line react-hooks/set-state-in-effect -- The parent records first presentation after commit.
      setAdvOpen(true);
      return;
    }
    if (advOpen) advancingPresentation.current = false;
    if (!advancingPresentation.current) notifyFieldPresentationReady();
  }, [advOpen, advancedErrors, onPresentAdvancedErrors]);

  const perGroupRowR2 = Math.ceil(leftFields.length / 2) + 1;
  const perGroupRowR1 = leftFields.length + 1;
  const tiebreakRowR2 = Math.ceil(advLeftFields.length / 2) + 1;
  const tiebreakRowR1 = advLeftFields.length + 1;

  return (
    <div className={styles.ed3} data-f6-stage={stage.clientKey} role="region" aria-label={`編輯階段 ${stageIndex + 1}：${stage.name || '未命名階段'}`}>
      <div className={styles.edh}>
        <Badge tone="neutral" variant="soft">階段 {stageIndex + 1}</Badge>
        <div className={styles.stageNameInput}>
          <Input
            id={`${idBase}-name`}
            aria-label="階段名稱"
            value={stage.name}
            placeholder="例如：預賽、決賽"
            disabled={props.nameDisabled}
            maxLength={80}
            invalid={Boolean(errorFor('name'))}
            onChange={(event) => props.onChangeStage({ ...stage, name: event.target.value })}
          />
        </div>
        {errorFor('name') && <span className={styles.inlineFieldError} data-f6-field="name" role="alert">{errorFor('name')}</span>}
        <span className={styles.sp} />
        {!locked && (
          <>
            <IconButton
              icon="chevron-left"
              variant="ghost"
              size="sm"
              type="button"
              aria-label="前移"
              disabled={stageIndex === 0}
              onClick={() => props.onMoveStage(-1)}
            />
            <IconButton
              icon="chevron-right"
              variant="ghost"
              size="sm"
              type="button"
              aria-label="後移"
              disabled={stageIndex === stages.length - 1}
              onClick={() => props.onMoveStage(1)}
            />
            {!deleteDisabled && (
              <IconButton
                icon="trash-2"
                variant="ghost"
                size="sm"
                type="button"
                aria-label="刪除階段"
                className={styles.deleteIconBtn}
                onClick={props.onRequestDelete}
              />
            )}
            <span className={styles.edhDivider} aria-hidden="true" />
          </>
        )}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          iconRight="chevron-up"
          onClick={props.onCollapse}
        >
          收起
        </Button>
      </div>

      {/* Main Editor: 左結構 | 右比賽 (1440: 2 subcols each, 1024: 1 subcol each) */}
      <fieldset disabled={locked} aria-disabled={locked || undefined} className={styles.editorFieldset}>
        <div className={styles.spl} data-stage-main-grid>
          <span className={styles.sdv} aria-hidden="true" />
          {leftFields.map((entry, idx) => (
            <div
              key={entry.key}
              data-f6-field={entry.key === 'advanceCount' && showGroupAdvanceErrorAtControl
                ? 'groupAdvanceCounts'
                : entry.key}
              data-stage-advance-focus={entry.key === 'advanceCount' && !showPerGroupRow ? '' : undefined}
              className={styles.cel}
              style={cellPlacement(Math.floor(idx / 2) + 1, (idx % 2) + 1, idx + 1, 1)}
            >
              {entry.node}
            </div>
          ))}
          {rightFields.map((entry, idx) => (
            <div
              key={entry.key}
              data-f6-field={entry.key}
              className={styles.cel}
              style={cellPlacement(Math.floor(idx / 2) + 1, (idx % 2) + 4, idx + 1, 3)}
            >
              {entry.node}
            </div>
          ))}
          {showPerGroupRow && (
            <div
              className={`${styles.cel} ${styles.celGx}`}
              style={cellPlacement(perGroupRowR2, '1 / 3', perGroupRowR1, 1)}
            >
              <div className={styles.gadv} data-stage-advance-focus>
                <span className={styles.gadvTitle}>
                  各組晉級
                  <span className={styles.lh}>
                    {currentAdvance !== null ? `共 ${currentAdvance} 隊進階段 ${stageIndex + 2}` : undefined}
                  </span>
                </span>
                {groupAdvanceCounts.map((count, gIdx) => (
                  <label key={gIdx} className={styles.gadvItem}>
                    <span>{groupLabel(gIdx + 1)} 組</span>
                    <DraftNumberInput
                      native
                      min={GROUP_ADVANCE_COUNT_MIN}
                      max={maxGroupAdvance}
                      disabled={locked}
                      className={styles.gadvInput}
                      aria-label={`${groupLabel(gIdx + 1)} 組晉級隊數`}
                      value={count}
                      onCommit={(nextCount) => {
                        const nextCounts = [...groupAdvanceCounts];
                        nextCounts[gIdx] = nextCount;
                        props.onChangeStage(
                          {
                            ...stage,
                            config: {
                              ...config,
                              groupAdvanceCounts: nextCounts,
                              advanceCount: nextCounts.reduce((a, b) => a + b, 0),
                            },
                          },
                          { syncDownstream: true },
                        );
                      }}
                    />
                  </label>
                ))}
                <span className={styles.sp} />
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={locked}
                  onClick={() => {
                    setPerGroupOpen(false);
                    const nextConfig = { ...config };
                    delete nextConfig.groupAdvanceCounts;
                    props.onChangeStage({ ...stage, config: nextConfig }, { syncDownstream: true });
                  }}
                >
                  修改為每組相同
                </Button>
                {groupAdvanceError && (groupAdvanceErrorAction ? (
                  <Callout tone="danger" body={groupAdvanceError} action={groupAdvanceErrorAction}
                    data-f6-field="groupAdvanceCounts" style={{ flexBasis: '100%' }} />
                ) : (
                  <span className={styles.err} role="alert" data-f6-field="groupAdvanceCounts" style={{ flexBasis: '100%' }}>
                    {groupAdvanceError}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>

        {showLastGroupedDoubleElimError && (
          <p className={styles.inlineFieldError} data-f6-field="stages" role="alert">
            分組雙敗淘汰無法作為最後一個階段，請在後面加上決賽階段。
          </p>
        )}
        {fallbackErrors.map(({ field, message }) => {
          const action = errorActionFor(field);
          return action ? (
            <Callout key={field} tone="danger" body={message} action={action} data-f6-field={field} />
          ) : (
            <p key={field} className={styles.inlineFieldError} data-f6-field={field} role="alert">{message}</p>
          );
        })}
        {otherErrorStages?.map(({ clientKey, name }) => (
          <p key={clientKey} className={styles.inlineFieldError} role="alert">
            {`${name.trim() === '' ? '未命名階段' : name}有待修正的設定`}
          </p>
        ))}
      </fieldset>

      {/* Collapsible 進階設定 */}
      <section className={styles.advs} aria-label="進階設定">
        <div className={styles.advh}>
          <h5>進階設定</h5>
          <Badge
            size="sm"
            variant="soft"
            tone={advancedSummary.nonDefaultCount > 0 ? 'warning' : 'neutral'}
          >
            {advancedSummary.nonDefaultCount > 0
              ? `${advancedSummary.nonDefaultCount} 項不是預設`
              : '都是預設'}
          </Badge>
          <span className={styles.sp} />
          <Button
            type="button"
            variant="secondary"
            size="sm"
            aria-expanded={advOpen}
            iconRight={advOpen ? 'chevron-up' : 'chevron-down'}
            onClick={() => {
              setAdvOpen((open) => !open);
              setOpenHelp(null);
            }}
          >
            {advOpen ? '收起' : '展開'}
          </Button>
        </div>

        {!advOpen ? (
          <p className={styles.advsum}>
            {advancedSummary.summaryParts.map((part, idx) => (
              <span key={idx}>
                {idx > 0 && ' · '}
                {part.nonDefault ? <b>{part.text}</b> : part.text}
              </span>
            ))}
          </p>
        ) : (
          <div className={styles.editorFieldset}>
            <div className={`${styles.spl} ${styles.advSpl}`} data-stage-adv-grid>
              <span className={styles.sdv} aria-hidden="true" />
              {advLeftFields.map((entry, idx) => (
                <div
                  key={entry.key}
                  data-f6-field={entry.key}
                  className={styles.cel}
                  style={cellPlacement(Math.floor(idx / 2) + 1, (idx % 2) + 1, idx + 1, 1)}
                >
                  {entry.node}
                </div>
              ))}
              {showTiebreak && (
                <div
                  className={`${styles.cel} ${styles.celGx}`}
                  data-f6-field="tiebreakRule"
                  style={cellPlacement(tiebreakRowR2, '1 / 3', tiebreakRowR1, 1)}
                >
                  <TiebreakOrderField
                    key={format}
                    id={`${idBase}-tiebreakRule`}
                    kind={format === 'swiss' ? 'swiss-v3' : 'rr-v1'}
                    stageOrder={stageIndex + 1}
                    value={config.tiebreakRule ?? (stage.existingStageId === null ? advancedSummary.defaults.tiebreakRule : undefined)}
                    allowDraws={config.allowDraws}
                    disabled={locked && (!props.tiebreakEditableWhileLocked || tiebreakSaveStatus === 'has_scores')}
                    hasScores={props.hasScores || tiebreakSaveStatus === 'has_scores'}
                    error={locked && (tiebreakSaveStatus === 'unavailable' || tiebreakSaveStatus === 'invalid')
                      ? '無法儲存階段設定，請稍後再試。'
                      : errorFor('tiebreakRule')}
                    onChange={(tiebreakRule) => {
                      if (!locked) {
                        updateConfig({ tiebreakRule });
                      } else if (props.tiebreakEditableWhileLocked && props.onSaveTiebreakRuleWhileLocked) {
                        setTiebreakSaveStatus(undefined);
                        void props.onSaveTiebreakRuleWhileLocked(tiebreakRule).then(setTiebreakSaveStatus);
                      }
                    }}
                  />
                </div>
              )}
              {advRightFields.map((entry, idx) => (
                <div
                  key={entry.key}
                  data-f6-field={entry.key === 'forfeitWinScore' && !errorFor('forfeitWinScore') && errorFor('forfeitLoseScore')
                    ? 'forfeitLoseScore'
                    : entry.key === 'byeWinScore' && !errorFor('byeWinScore') && errorFor('byeLoseScore') ? 'byeLoseScore' : entry.key}
                  className={styles.cel}
                  style={cellPlacement(Math.floor(idx / 2) + 1, (idx % 2) + 4, idx + 1, 3)}
                >
                  {entry.node}
                </div>
              ))}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
