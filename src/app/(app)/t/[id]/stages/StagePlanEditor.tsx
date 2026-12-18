'use client';

import { STAGE_HAS_SCORES_ERROR } from '@/lib/stages/stage-has-scores';
import { withLockedMatchImpact } from '@/lib/stages/schedule-edit-model';

import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
} from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Badge, Button, Callout, Icon, Menu, SegmentedControl } from '@/ds';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { FlowNextLink } from '@/components/FlowActionBar';
import { ProductDialog } from '@/components/ProductDialog';
import type { StageConfig } from '@/lib/engine';
import type { TiebreakRule } from '@/lib/engine/tiebreak';
import { defaultStageConfig, STAGE_NAME_MAX_LENGTH } from '@/lib/stages/config';
import { FORMAT_LABELS } from '@/lib/stages/labels';
import { canonicalJson, sameDivisionState } from '@/lib/stages/plan-autosave';
import { applyPlanPairingRules, clearFullBracketByeRules } from '@/lib/stages/plan-pairing-rules';
import { useSaveBarReveal } from '@/lib/reveal-above-save-bar';
import { publishedSettingsPolicy } from '@/lib/published-settings';
import { type StageDrawState } from '@/lib/stages/setup-draw';
import type { StageRecord } from '@/lib/stages/types';
import {
  buildStagePlanPreview,
  createStagePlanPreset,
  findLegacyTwoTeamDoubleEliminationStageIds,
  STAGE_PLAN_MAX_STAGE_COUNT,
  type StagePlanDraft,
  type StagePlanError,
  type StagePlanItem,
  type StagePlanPreset,
} from '@/lib/stages/stage-plan';
import {
  createStageTemplateDraft,
  describeRoundRobinOnly,
  describeStageTemplate,
  resolveStageTemplateLayout,
  STAGE_TEMPLATES,
  type StageTemplateId,
} from '@/lib/stages/templates';
import { nextStepForDivisionStep } from '@/lib/organizer-flow';
import type { DivisionQuickSetup } from '@/lib/tournaments/quick-setup-repository';
import type { markQuickSetupApplied } from '@/app/(app)/new/actions';
import { useOrganizerFlowContext } from '../OrganizerFlowContext';
import type {
  applyStagePlanFromDivision,
  CrossApplyPreview,
  PlanImpact,
  PlanLockReason,
  previewStagePlanFromDivision,
  saveStagePlan,
} from './plan-actions';
import type { PlanBaseline } from '@/lib/stages/plan-baseline';
import { parseStagePlanSession, stagePlanSessionKey, type StagePlanSessionDraft } from './stage-plan-session';
import { StageRedrawDialog, type StageDrawEvent, type StageRedrawData, type StageSetupDrawData } from './StageRedrawDialog';
import { StageAdjustDialog, type StageAdjustData } from './StageAdjustDialog';
import { StageDrawRow, type StageDrawRowData } from './StageExpansion';
import { StageFlowDiagram, type FormatCardItem, type PresetOptionItem } from './StageFlowDiagram';
import { StageInlineEditor } from './StageInlineEditor';
import type { SetStageTiebreakRuleResult } from './tiebreak-order/tiebreak-rule-action';
import { StageSummaryTab } from './StageSummaryTab';
import { StageTemplateConfirmDialog, type StageTemplateConfirmation } from './StageTemplateConfirmDialog';
import type { clearStagePlan, setPendingTemplate } from './template-flow-actions';
import {
  advanceLabel,
  applyStageConfigSync,
  buildCrossApplyConfirmSpec,
  buildPlanConfirmSheetFromImpact,
  cloneStages,
  decidedPlacesLabel,
  deriveFallbackBaseline,
  deriveStageDrawRowVerdict,
  draftOperationPresentation,
  makeStageSyncUndo,
  matchesStoredStageConfigs,
  normalizeAdvanceCounts,
  reverseStageSync,
  sameStagePlanAsBaseline,
  type AutosaveStatus,
  type CrossApplyDivisionOption,
  type StageEditorTab,
  type SyncedChangeInfo,
} from './stage-editor-model';
import { quickSetupRecomputeCount, recomputeQuickSetupStages } from './quick-setup-recompute';
import styles from './StagePlanEditor.module.css';

export { advanceLabel, decidedPlacesLabel };
export { isStructureLockedForStage, readStageFields } from './stage-fields-compat';

const AUTOSAVE_DEBOUNCE_MS = 500;
const UNCONFIRMED_STAGE_SAVE = '無法確認階段是否已儲存。請重試儲存或重新整理。';

const leaveDescriptions = {
  draft: '捨棄後，本機草稿會清除。',
  savedWithEdits: '已送出的修改已儲存。捨棄後，本機草稿會清除。',
  partial: '已有階段設定儲存。捨棄後，本機草稿會清除。',
  conflict: '內容已於其他分頁更新。捨棄後，本機草稿會清除。',
  invalid: '草稿有待修正的設定。捨棄後，本機草稿會清除。',
  locked: '賽制已鎖定。捨棄後，本機草稿會清除。',
  error: '無法確認這次儲存的結果。捨棄後，本機草稿會清除。',
} as const;
const PLAN_WRITE_PENDING = '請等待目前的操作完成。';
const PLAN_DRAFT_PENDING = '請先儲存或捨棄修改。';
const PLAN_CONFLICT = '請先重新整理以取得最新賽制。';
const PLAN_LOCKED = '賽制已鎖定。';

function SavingStatus() {
  return (
    <span className={styles.sv} role="status">
      <Icon name="loader-circle" size={16} />
      <span>儲存中…</span>
    </span>
  );
}

function nameIssueCount(stages: readonly StagePlanItem[]) {
  return stages.filter(({ name }) => {
    const length = name.trim().length;
    return length === 0 || length > STAGE_NAME_MAX_LENGTH;
  }).length;
}

function countPlanIssues(draft: StagePlanDraft, rosterCount: number | null, legacyIds: ReturnType<typeof findLegacyTwoTeamDoubleEliminationStageIds>) {
  const check = buildStagePlanPreview(draft, rosterCount, { legacyTwoTeamDoubleEliminationStageIds: legacyIds });
  const extra = draft.stages.at(-1)?.config.format === 'group_double_elim' ? 1 : 0;
  return check.valid && extra === 0 ? 0 : Math.max(1, check.errors.length + extra);
}

type DrawTarget = { stageId: string; version: number | null };

function baselineDrawVersion(baseline: PlanBaseline, stageId: string) {
  return baseline.currentDraws.find((draw) => draw.stageId === stageId)?.version ?? null;
}

type LeaveOutcome = keyof typeof leaveDescriptions | 'saved';
type AutosavePause = { reason: 'leave' | 'delete'; pending: boolean; staleConfirmation: boolean };

function pendingTemplateId(quickSetup: DivisionQuickSetup | undefined): StageTemplateId | null {
  return quickSetup?.appliedTeamCount === null ? quickSetup.templateId : null;
}

function groupedTemplateId(value: string): StageTemplateId | undefined {
  return STAGE_TEMPLATES.find((template) => template.id === value)?.id;
}

function isLocalOnlyStage(stage: StagePlanItem, baseline: PlanBaseline): boolean {
  return stage.existingStageId === null && baseline.stages.length === 0
    && baseline.matchCount === 0 && baseline.currentDraws.length === 0;
}

function emptyPlanImpact(baseline: PlanBaseline): PlanImpact {
  return { revision: baseline.revision, clearedMatchCount: 0, clearedDrawStageIds: [] };
}

const FORMAT_CARDS: readonly FormatCardItem[] = [
  { key: 'round-robin', format: 'round_robin', groupCount: 1, label: '循環', description: '每隊互打一次' },
  { key: 'group-round-robin', format: 'round_robin', groupCount: 2, label: '分組循環', description: '分組後組內互打' },
  { key: 'swiss', format: 'swiss', label: FORMAT_LABELS.swiss, description: '依戰績配對多輪' },
  { key: 'single-elim', format: 'single_elim', label: FORMAT_LABELS.single_elim, description: '輸一場就淘汰' },
  { key: 'double-elim', format: 'double_elim', label: FORMAT_LABELS.double_elim, description: '輸兩場才淘汰' },
  { key: 'group-double-elim', format: 'group_double_elim', label: '分組雙敗', description: '每組各打雙敗' },
];

type EditorPreset =
  | StageTemplateId
  | StagePlanPreset
  | 'single-elim-only'
  | 'round-robin-only';

function formatPresetKey(card: FormatCardItem) {
  return `format:${card.key}`;
}

const MORE_PRESETS: readonly PresetOptionItem[] = [
  { value: 'single-elim-only', label: '只有淘汰', description: '單敗淘汰，從第一輪打到決賽' },
  { value: 'qualifying-final', label: '預賽 → 決賽', description: '兩階段的常用起點' },
  { value: 'qualifying-semifinal-final', label: '預賽 → 複賽 → 決賽', description: '三階段的常用起點' },
];

type FlowDragItem = { kind: 'format'; card: FormatCardItem };
interface FlowDragState {
  item: FlowDragItem;
  startX: number;
  startY: number;
  x: number;
  y: number;
  moved: boolean;
  insertAt: number | null;
}

function drawNotice(event: StageDrawEvent, beforeSchedule: boolean): string {
  if (!beforeSchedule) return '已重新抽籤，請到「產生賽程」重新產生。';
  if (event === 'clear') return '已取消抽籤；產生賽程時會自動重新抽籤。';
  return event === 'draw'
    ? '已抽籤；產生賽程時會直接使用這份抽籤。'
    : '已重新抽籤；產生賽程時會直接使用新的抽籤。';
}

function StagePlanSession({
  tournamentId,
  divisionId,
  dirty,
  locked,
  hasScheduledMatches,
  isPublished,
  previewOnly,
  leaveHref,
  leaveOutcome,
  saveInFlight,
  onRestore,
  onCancelLeave,
  onDiscardLeave,
  storageWarning,
  setStorageWarning,
}: {
  tournamentId: string;
  divisionId: string;
  dirty: boolean;
  locked: boolean;
  hasScheduledMatches: boolean;
  isPublished?: boolean;
  previewOnly: boolean;
  leaveHref: string | null;
  leaveOutcome: LeaveOutcome;
  saveInFlight: boolean;
  onRestore: (saved: StagePlanSessionDraft) => boolean;
  onCancelLeave: () => void;
  onDiscardLeave: () => void;
  storageWarning: string | null;
  setStorageWarning: (msg: string | null) => void;
}) {
  const key = stagePlanSessionKey(tournamentId, divisionId);
  const alreadySaved = leaveOutcome === 'saved';
  const leaveDescription = saveInFlight ? '儲存中…' : alreadySaved ? null : leaveDescriptions[leaveOutcome];
  const [initiallyDirty] = useState(dirty);
  const checkedOnMountRef = useRef(false);
  const [storedDraft, setStoredDraft] = useState<StagePlanSessionDraft | null>(null);
  const [restoreBlocked, setRestoreBlocked] = useState(false);
  const restoreMessageRef = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (restoreBlocked) restoreMessageRef.current?.focus();
  }, [restoreBlocked]);

  useEffect(() => {
    if (dirty || initiallyDirty || previewOnly || checkedOnMountRef.current) return;
    checkedOnMountRef.current = true;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      try {
        const raw = window.sessionStorage.getItem(key);
        if (raw !== null) {
          const saved = parseStagePlanSession(raw, divisionId);
          if (saved === null) window.sessionStorage.removeItem(key);
          else setStoredDraft(saved);
        }
      } catch {
        setStorageWarning('無法讀取本機暫存的草稿，請勿重整以免失去未儲存的修改。');
      }
    });
    return () => { cancelled = true; };
  }, [dirty, divisionId, initiallyDirty, key, previewOnly, setStorageWarning]);

  function clearStored(): boolean {
    if (previewOnly) return true;
    try {
      window.sessionStorage.removeItem(key);
      setStorageWarning(null);
      return true;
    } catch {
      setStorageWarning('無法清除本機草稿，請稍後再試。');
      return false;
    }
  }

  return (
    <>
      {storageWarning && <p className={styles.storageWarning} role="status">{storageWarning}</p>}
      <ProductDialog compactControls
        open={storedDraft !== null}
        onClose={undefined}
        surfaceInset="well"
        title="有本機未儲存草稿"
        footer={(
          <>
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                if (clearStored()) setStoredDraft(null);
              }}
            >
              丟棄本機草稿
            </Button>
            {!restoreBlocked && (
              <Button
                type="button"
                variant="primary"
                disabled={locked}
                onClick={() => {
                  if (storedDraft === null) return;
                  if (onRestore(storedDraft)) setStoredDraft(null);
                  else setRestoreBlocked(true);
                }}
              >
                恢復草稿
              </Button>
            )}
          </>
        )}
      >
        <p ref={restoreMessageRef} tabIndex={restoreBlocked ? -1 : undefined}>{restoreBlocked
          ? '無法恢復草稿。這份草稿依據的階段規劃已在別處修改。'
          : '這個組別在本分頁有尚未儲存的階段規劃。恢復後會接續編輯並自動儲存。'}</p>
        {!restoreBlocked && locked && (
          <p>
            {isPublished
              ? '賽事已發布，完整規劃已鎖定；本機草稿無法套用。'
              : hasScheduledMatches
                ? '已有賽程或比賽進行中，完整規劃已鎖定；本機草稿無法套用。'
                : '已完成抽籤，完整規劃已鎖定；本機草稿無法套用。'}
          </p>
        )}
      </ProductDialog>
      <ProductDialog compactControls
        open={leaveHref !== null}
        pending={saveInFlight}
        onClose={onCancelLeave}
        title={alreadySaved ? '階段規劃已儲存' : '離開未儲存的階段規劃？'}
        footer={(
          <>
            <Button type="button" variant="secondary" disabled={saveInFlight} onClick={onCancelLeave}>留在此頁</Button>
            <Button
              type="button"
              variant="primary"
              disabled={saveInFlight}
              onClick={() => {
                if (alreadySaved || clearStored()) onDiscardLeave();
              }}
            >
              {alreadySaved ? '離開' : '捨棄草稿並離開'}
            </Button>
          </>
        )}
      >
        {leaveDescription !== null && <p>{leaveDescription}</p>}
      </ProductDialog>
    </>
  );
}

export interface StageDrawPanelData {
  stages: readonly StageRecord[];
  teams: readonly { id: string; name: string; org: string | null; seed: number | null }[];
  rows: readonly StageDrawRowData[];
}

export interface CrossApplyPendingState {
  sourceDivisionId: string;
  sourceDivisionName: string;
  preview: CrossApplyPreview;
  error: string | null;
  inline?: boolean;
}

export function canEditTiebreakWhileLocked({
  effectiveLocked, templateFlowBusy, replacingPlan, saveInFlight, dirty, tiebreakSaving, stageId, hasScores,
}: {
  effectiveLocked: boolean;
  templateFlowBusy: boolean;
  replacingPlan: boolean;
  saveInFlight: boolean;
  dirty: boolean;
  tiebreakSaving: boolean;
  stageId: string | null | undefined;
  hasScores: boolean | undefined;
}): boolean {
  return effectiveLocked && !templateFlowBusy && !replacingPlan && !saveInFlight && !dirty && !tiebreakSaving
    && stageId != null && hasScores === false;
}

export interface StagePlanEditorProps {
  tournamentId: string;
  tournamentName?: string;
  divisionId: string;
  divisionName: string;
  rosterCount: number;
  lockedMatchCount?: number;
  expectedRevision: number;
  initialStages: StagePlanItem[];
  baseline?: PlanBaseline;
  autosaveAction?: typeof saveStagePlan;
  clearStagePlanAction?: typeof clearStagePlan;
  setPendingTemplateAction?: typeof setPendingTemplate;
  quickSetup?: DivisionQuickSetup;
  markQuickSetupAppliedAction?: typeof markQuickSetupApplied;
  previewCrossApplyAction?: typeof previewStagePlanFromDivision;
  applyCrossApplyAction?: typeof applyStagePlanFromDivision;
  crossApplyDivisions?: readonly CrossApplyDivisionOption[];
  rosterConfirmed?: boolean;
  allocatedCourtCount?: number;
  eventStarted?: boolean;
  lockedStageDetails?: readonly {
    stageId: string;
    graphLocked: boolean;
    scoredMatchCount: number;
    /** 資料庫不接受改比序。undefined 表示未知，鎖定時視為不可改。 */
    hasScores?: boolean;
  }[];
  locked: boolean;
  stageExpansions?: Readonly<Record<string, ReactNode>>;
  drawPanel?: StageDrawPanelData;
  awardSlot?: { stageId: string; node: ReactNode };
  initialSelectedStageId?: string;
  stageMatchCounts?: Readonly<Record<string, number>>;
  drawnStageIds?: readonly string[];
  hasScheduledMatches?: boolean;
  isPublished?: boolean;
  redrawData?: StageRedrawData | StageSetupDrawData;
  adjustmentData?: StageAdjustData;
  drawState?: StageDrawState;
  currentDrawStageIds?: readonly string[];
  previewOnly?: boolean;
  rosterCountUnknown?: boolean;
  onOpenCrossApply?: () => void;
  /** Specimen & test helpers */
  initialTab?: StageEditorTab;
  initialAdvancedOpen?: boolean;
  initialSyncBanner?: SyncedChangeInfo | null;
  initialAutosaveStatus?: AutosaveStatus;
  initialApplyMenuOpen?: boolean;
  initialApplyMenuView?: 'root' | 'divisions';
  initialTemplatePanelOpen?: boolean;
  initialTemplateSelection?: StageTemplateId;
  initialTemplateConfirmation?: StageTemplateConfirmation;
  initialCrossApplyConfirm?: CrossApplyPendingState | null;
  initialCrossApplyNotice?: string | null;
}

type FieldError = StagePlanError['field'];
type StageReveal = { key: string; source: string };
type StageFieldReveal = StageReveal & { fields: ReadonlySet<FieldError> };

function stageAlertField(alert: HTMLElement) {
  return alert.closest<HTMLElement>('[data-f6-field]')?.dataset.f6Field;
}
type FieldEdit = { stages: StagePlanItem[]; source: string; baseline: PlanBaseline; errors: StagePlanError[] };

function includeStagePlanFormatError(
  errors: StagePlanError[],
  lastStage: StagePlanItem | undefined,
  lastDraftStage: StagePlanItem | undefined,
): StagePlanError[] {
  if (lastStage !== undefined && lastDraftStage?.config.format === 'group_double_elim'
    && !errors.some((error) => error.clientKey === lastStage.clientKey)) {
    return [
      ...errors,
      {
        clientKey: lastStage.clientKey,
        field: 'stages',
        message: '分組雙敗無法作為最後一個階段，請在後面接上一個階段。',
      },
    ];
  }
  return errors;
}

function isPlanLockedByProps(props: StagePlanEditorProps): boolean {
  return props.locked || Boolean(props.eventStarted) || publishedSettingsPolicy('stages', props.isPublished ?? false).structureFieldsDisabled;
}

export function StagePlanEditor(props: StagePlanEditorProps) {
  const router = useRouter();
  const saveAction = props.autosaveAction;
  const markAppliedAction = props.markQuickSetupAppliedAction;
  const appliedTeamCount = props.quickSetup?.appliedTeamCount;
  const sessionKey = stagePlanSessionKey(props.tournamentId, props.divisionId);

  const [activeTab, setActiveTab] = useState<StageEditorTab>(props.initialTab ?? 'setup');
  const [stages, setStages] = useState<StagePlanItem[]>(() =>
    isPlanLockedByProps(props) ? cloneStages(props.initialStages) : normalizeAdvanceCounts(cloneStages(props.initialStages)),
  );
  const [baseline, setBaseline] = useState<PlanBaseline>(() =>
    props.baseline ?? deriveFallbackBaseline({
      expectedRevision: props.expectedRevision,
      initialStages: props.initialStages,
      stageMatchCounts: props.stageMatchCounts,
      currentDrawStageIds: props.currentDrawStageIds,
      rosterCount: props.rosterCount,
    }),
  );
  const [revision, setRevision] = useState(() => (props.baseline?.revision ?? props.expectedRevision));
  const [dirty, setDirty] = useState(false);
  const [leaveHref, setLeaveHref] = useState<string | null>(null);
  const [leaveOutcome, setLeaveOutcome] = useState<LeaveOutcome>('draft');
  const [saveInFlight, setSaveInFlight] = useState(false);
  const [tiebreakSaving, setTiebreakSaving] = useState(false);
  const [autosaveDebouncing, setAutosaveDebouncing] = useState(false);
  const [activePreset, setActivePreset] = useState<string | null>(props.initialTemplateSelection ?? null);
  const [presetsOpen, setPresetsOpen] = useState(props.initialTemplatePanelOpen ?? false);
  const [templateConfirmation, setTemplateConfirmation] = useState<StageTemplateConfirmation | null>(props.initialTemplateConfirmation ?? null);
  const [templateFlowBusy, setTemplateFlowBusy] = useState(false);
  const [templateError, setTemplateError] = useState<string | null>(null);
  const [pendingTemplateFailed, setPendingTemplateFailed] = useState(false);
  const [templateConflict, setTemplateConflict] = useState(false);
  const [lastServerTemplate, setLastServerTemplate] = useState(() => pendingTemplateId(props.quickSetup));
  const [pendingTemplate, setPendingTemplate] = useState(lastServerTemplate);
  const [initialAutoApply] = useState(() => {
    const id = pendingTemplateId(props.quickSetup);
    const renderedBaseline = props.baseline;
    if (id === null || !renderedBaseline || !saveAction || props.previewOnly
      || props.initialStages.length !== 0 || renderedBaseline.stages.length !== 0
      || props.rosterCount <= 0 || props.rosterCountUnknown) return null;
    const blockedReason = props.locked || props.isPublished || props.eventStarted
      ? '無法套用範本，賽制已鎖定。'
      : renderedBaseline.matchCount !== 0 || renderedBaseline.currentDraws.length !== 0
        ? '無法套用範本，組別已有抽籤或賽程。'
        : renderedBaseline.rosterCount !== props.rosterCount || !markAppliedAction ? '無法套用範本，請重新整理。' : null;
    return {
      id,
      baseline: renderedBaseline,
      draft: createStageTemplateDraft(id, props.divisionId, renderedBaseline.revision, props.rosterCount),
      blockedReason,
    };
  });
  const [applyMenuOpen, setApplyMenuOpen] = useState(props.initialApplyMenuOpen ?? false);
  const [applyMenuView, setApplyMenuView] = useState<'root' | 'divisions'>(
    props.initialApplyMenuView ?? 'root',
  );
  const [crossApplyOperation, setCrossApplyOperation] = useState<'preview' | 'apply' | null>(null);
  const crossApplyBusy = crossApplyOperation !== null;
  const [drawWrite, setDrawWrite] = useState<{ target: DrawTarget; waitingForProps: boolean } | null>(null);
  const [crossApplyConfirm, setCrossApplyConfirm] = useState<CrossApplyPendingState | null>(
    props.initialCrossApplyConfirm ?? null,
  );
  const [crossApplyNotice, setCrossApplyNotice] = useState<string | null>(
    props.initialCrossApplyNotice ?? null,
  );
  const [cancelGeneration, setCancelGeneration] = useState(0);
  const [deletingClientKey, setDeletingClientKey] = useState<string | null>(null);
  const deletingLastStage = deletingClientKey !== null && stages.length === 1;
  const confirmingLastStageClear = templateConfirmation?.kind === 'clear' && templateConfirmation.deletingClientKey !== undefined;
  const clearingLastStage = templateFlowBusy && (deletingLastStage || confirmingLastStageClear);
  const productConfirmationOpen = leaveHref !== null || deletingLastStage;
  const [productConfirmationSettled, setProductConfirmationSettled] = useState(true);
  if (productConfirmationOpen && productConfirmationSettled) setProductConfirmationSettled(false);

  useEffect(() => {
    if (productConfirmationOpen || productConfirmationSettled) return;
    // ProductDialog restores its inert siblings in a passive cleanup.
    // Mount the confirmation sheet after that cleanup to capture their restored state.
    let cancelled = false;
    queueMicrotask(() => { if (!cancelled) setProductConfirmationSettled(true); });
    return () => { cancelled = true; };
  }, [productConfirmationOpen, productConfirmationSettled]);
  const [drag, setDrag] = useState<FlowDragState | null>(null);
  const [storageWarning, setStorageWarning] = useState<string | null>(null);
  const [structureNotice, setStructureNotice] = useState<string | null>(null);
  const [syncInfo, setSyncInfo] = useState<SyncedChangeInfo | null>(() => {
    const initial = props.initialSyncBanner;
    return initial?.previousStages === undefined ? initial ?? null
      : { ...initial, undo: makeStageSyncUndo(initial.previousStages, stages) };
  });
  const [lockFromAction, setLockFromAction] = useState<PlanLockReason | 'locked' | null>(null);
  const [pendingConfirmImpact, setPendingConfirmImpact] = useState<PlanImpact | null>(null);
  const [quickSetupError, setQuickSetupError] = useState<string | null>(null);
  const [acknowledgedCount, setAcknowledgedCount] = useState<{ previous: number | null | undefined; current: number } | null>(null);
  const [dismissingRecompute, setDismissingRecompute] = useState(false);

  const [selectedKey, setSelectedKey] = useState<string | null>(() => {
    if (props.initialSelectedStageId === undefined) return null;
    return stages.find(
      (stage) => stage.existingStageId === props.initialSelectedStageId || stage.clientKey === props.initialSelectedStageId,
    )?.clientKey ?? stages[0]?.clientKey ?? null;
  });

  const [autosaveStatus, setAutosaveStatus] = useState<AutosaveStatus>(() =>
    props.initialAutosaveStatus ?? { kind: 'saved', savedAt: null, clearedDrawCount: 0 },
  );

  const autoSelectError = useRef<'no-errors' | 'waiting' | 'handled'>('no-errors');
  const presentedAdvancedErrors = useRef(new Map<string, Set<StagePlanError['field']>>());
  const pendingFieldErrors = useRef(new Map<string, Set<FieldError>>());
  const fieldEdit = useRef<FieldEdit | null>(null);
  const armedStageReveal = useRef<StageReveal | null>(null);
  const suppressClick = useRef(false);
  const flowRef = useRef<HTMLOListElement>(null);
  const applyMenuWrapRef = useRef<HTMLDivElement>(null);
  const advanceFocusKey = useRef<string | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlightRef = useRef(false);
  const saveConflictRef = useRef(autosaveStatus.kind === 'conflict');
  const lockRef = useRef(isPlanLockedByProps(props));
  const crossApplyRef = useRef<'preview' | 'apply' | null>(null);
  const drawTargetRef = useRef<DrawTarget | null>(null);
  const crossApplyConfirmRef = useRef(crossApplyConfirm);
  const draftChangeRef = useRef(0);
  const queuedSaveRef = useRef(false);
  const dirtyRef = useRef(dirty);
  const autosavePauseRef = useRef<AutosavePause | null>(null);
  const uncertainFirstSaveRef = useRef(false);
  const baselineRef = useRef(baseline);
  const latestStagesRef = useRef(stages);
  const quickSetupDraftRef = useRef<StagePlanItem[] | null>(null);
  const saveBaselineOverrideRef = useRef<PlanBaseline | null>(null);
  const autoApplyAttemptedRef = useRef(false);
  const templateFlowInFlightRef = useRef(false);

  const flowContext = useOrganizerFlowContext();
  const currentFlowDivision = flowContext?.snapshot.divisions.find((d) => d.id === props.divisionId);
  const effectiveRosterConfirmed = props.rosterConfirmed ?? currentFlowDivision?.rosterConfirmed;
  const nextStageTarget = flowContext
    ? nextStepForDivisionStep('stages', props.tournamentId, flowContext.snapshot.divisions, props.divisionId)
    : null;

  const policy = publishedSettingsPolicy('stages', props.isPublished ?? false);
  const propsLocked = isPlanLockedByProps(props);
  const effectiveLocked = propsLocked || lockFromAction !== null;
  const lockedSettingsDraft = effectiveLocked && dirty && !matchesStoredStageConfigs(stages, baseline);
  const drawBusy = drawWrite !== null && (!drawWrite.waitingForProps
    || baselineDrawVersion(baseline, drawWrite.target.stageId) === drawWrite.target.version);
  if (drawWrite !== null && !drawBusy) setDrawWrite(null);
  const planWriteBusy = drawBusy || crossApplyBusy || templateFlowBusy || saveInFlight || dismissingRecompute;
  const replacingPlan = drawBusy || crossApplyOperation === 'apply';
  const operationConflict = templateConflict || autosaveStatus.kind === 'conflict';
  const draftBlockReason = operationConflict ? PLAN_CONFLICT
    : planWriteBusy ? PLAN_WRITE_PENDING
      : dirty || pendingConfirmImpact !== null || templateConfirmation !== null ? PLAN_DRAFT_PENDING : undefined;
  const operationBlockReason = effectiveLocked ? PLAN_LOCKED : draftBlockReason;

  const effectiveRosterCount = props.rosterCount;
  const planRosterCount = props.rosterCountUnknown ? null : effectiveRosterCount;
  const templateRosterCount = props.rosterCountUnknown || effectiveRosterCount <= 0
    ? null
    : effectiveRosterCount;
  const serverTemplate = pendingTemplateId(props.quickSetup);
  if (lastServerTemplate !== serverTemplate) {
    setLastServerTemplate(serverTemplate);
    setPendingTemplate(serverTemplate);
    setPendingTemplateFailed(false);
    if (serverTemplate !== pendingTemplate && stages.length === 0) setActivePreset(null);
  }
  const previewTemplate = stages.length === 0 && baseline.stages.length === 0 ? pendingTemplate : null;
  const previewDraft = useMemo(() => previewTemplate === null ? null : createStageTemplateDraft(
    previewTemplate, props.divisionId, revision, props.quickSetup?.estimatedTeamCount ?? null,
  ), [previewTemplate, props.divisionId, props.quickSetup?.estimatedTeamCount, revision]);
  const hasPlan = stages.length > 0 || baseline.stages.length > 0 || previewTemplate !== null;
  const hasCrossApply = Boolean(props.crossApplyDivisions?.length || props.onOpenCrossApply);
  const recomputeFromCount = quickSetupRecomputeCount(props.quickSetup, stages, effectiveRosterCount, effectiveLocked);
  const showRecompute = recomputeFromCount !== null
    && !(acknowledgedCount?.previous === recomputeFromCount && acknowledgedCount.current === effectiveRosterCount);
  const recomputeLayout = showRecompute && !props.rosterCountUnknown ? resolveStageTemplateLayout(effectiveRosterCount) : null;
  const quickSetupBusy = drawBusy || crossApplyBusy || dismissingRecompute || templateFlowBusy || autosaveStatus.kind === 'saving';
  const templateControlsDisabled = quickSetupBusy || templateConflict || autosaveStatus.kind === 'conflict' || pendingConfirmImpact !== null;

  const storedBaselineStages = useMemo<StagePlanItem[]>(
    () => baseline.stages.map((s) => ({
      clientKey: s.id,
      existingStageId: s.id,
      name: s.name,
      config: s.config,
    })),
    [baseline.stages],
  );

  const draft = useMemo<StagePlanDraft>(
    () => applyPlanPairingRules(
      { divisionId: props.divisionId, expectedRevision: revision, stages },
      baseline.stages,
      planRosterCount,
    ),
    [baseline.stages, planRosterCount, props.divisionId, revision, stages],
  );

  useLayoutEffect(() => {
    baselineRef.current = baseline;
    latestStagesRef.current = stages;
    if (!drawBusy) drawTargetRef.current = null;
  }, [baseline, drawBusy, stages]);

  useEffect(() => {
    if (!applyMenuOpen) return;
    applyMenuWrapRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')?.focus();
    function handlePointerDown(event: globalThis.PointerEvent) {
      if (applyMenuWrapRef.current && !applyMenuWrapRef.current.contains(event.target as Node)) {
        setApplyMenuOpen(false);
        setApplyMenuView('root');
      }
    }
    document.addEventListener('pointerdown', handlePointerDown);
    return () => document.removeEventListener('pointerdown', handlePointerDown);
  }, [applyMenuOpen, applyMenuView]);

  const legacyTwoTeamDoubleEliminationStageIds = useMemo(
    () => findLegacyTwoTeamDoubleEliminationStageIds(storedBaselineStages, effectiveRosterCount),
    [effectiveRosterCount, storedBaselineStages],
  );

  const preview = useMemo(
    () => buildStagePlanPreview(
      draft,
      props.rosterCountUnknown ? null : effectiveRosterCount,
      { legacyTwoTeamDoubleEliminationStageIds },
    ),
    [draft, effectiveRosterCount, legacyTwoTeamDoubleEliminationStageIds, props.rosterCountUnknown],
  );

  const lastStage = stages.at(-1);
  const clientErrors = useMemo(
    () => includeStagePlanFormatError(preview.errors, lastStage, draft.stages.at(-1)),
    [draft.stages, lastStage, preview.errors],
  );

  const stageErrorsByKey = useMemo(() => {
    const errorsByKey = new Map<string, StagePlanError[]>();
    const stageKeys = new Set(stages.map((stage) => stage.clientKey));
    for (const error of clientErrors) {
      if (error.clientKey === null || !stageKeys.has(error.clientKey)) continue;
      const errors = errorsByKey.get(error.clientKey) ?? [];
      errors.push(error);
      errorsByKey.set(error.clientKey, errors);
    }
    return errorsByKey;
  }, [clientErrors, stages]);

  const planValid = preview.valid && clientErrors.length === 0;
  const hasPlanOperation = hasCrossApply || props.redrawData !== undefined;
  const draftPresentation = draftOperationPresentation({
    hasPlanOperation,
    hasDraftBlock: draftBlockReason !== undefined,
    locked: effectiveLocked,
    dirty,
    conflict: operationConflict,
    otherOperation: drawBusy || crossApplyBusy || crossApplyConfirm !== null || templateFlowBusy
      || dismissingRecompute || pendingConfirmImpact !== null || templateConfirmation !== null
      || deletingClientKey !== null || leaveHref !== null,
    planValid,
    debouncing: autosaveDebouncing,
    requestInFlight: saveInFlight,
    status: autosaveStatus.kind,
  });
  const showSavingAboveEditor = hasPlanOperation && draftPresentation.showSaving;
  const stageMatchEstimates = preview.stages.map((s, index) => {
    if (s.matchCount !== null) return s.matchCount;
    const item = stages[index];
    if (!dirty && item?.existingStageId && props.stageMatchCounts?.[item.existingStageId] !== undefined) {
      return props.stageMatchCounts[item.existingStageId];
    }
    return null;
  });
  const totalMatches = stageMatchEstimates.every((n) => n !== null)
    ? stageMatchEstimates.reduce((sum, n) => sum + n, 0)
    : null;

  const stagesForLabels = useMemo<StageRecord[]>(
    () => stages.flatMap((stage, index) =>
      stage.existingStageId === null
        ? []
        : [{
            id: stage.existingStageId,
            divisionId: props.divisionId,
            stageOrder: index + 1,
            name: stage.name,
            format: stage.config.format,
            config: stage.config,
            status: 'draft' as const,
          }],
    ),
    [props.divisionId, stages],
  );

  // Sync external server updates during render when props advance and not dirty
  const nextPropsFp = canonicalJson([
    props.expectedRevision,
    props.initialStages,
    props.baseline,
    props.locked,
    props.isPublished,
    props.eventStarted,
    planRosterCount,
    serverTemplate,
  ]);
  const fieldErrorSource = JSON.stringify([nextPropsFp, effectiveRosterCount, planRosterCount, props.divisionId]);
  const [lastSyncedPropsFp, setLastSyncedPropsFp] = useState(nextPropsFp);
  const [lastPropsLocked, setLastPropsLocked] = useState(propsLocked);
  if (lastPropsLocked !== propsLocked) {
    setLastPropsLocked(propsLocked);
    if (!propsLocked) setLockFromAction(null);
  }
  if (nextPropsFp !== lastSyncedPropsFp) {
    setLastSyncedPropsFp(nextPropsFp);
    const nextBaseline = props.baseline ?? deriveFallbackBaseline({
      expectedRevision: props.expectedRevision,
      initialStages: props.initialStages,
      stageMatchCounts: props.stageMatchCounts,
      currentDrawStageIds: props.currentDrawStageIds,
      rosterCount: props.rosterCount,
    });
    if (nextBaseline.revision >= baseline.revision && !sameDivisionState(nextBaseline, baseline)) {
      setSyncInfo(null);
      if (!crossApplyBusy) setCrossApplyConfirm(null);
    }
    if (nextBaseline.revision >= baseline.revision && !clearingLastStage
      && (!dirty || (templateConflict && !effectiveLocked))) {
      setStages(effectiveLocked ? cloneStages(props.initialStages) : normalizeAdvanceCounts(cloneStages(props.initialStages)));
      setBaseline(nextBaseline);
      setRevision(nextBaseline.revision);
      setDirty(false);
      if (nextBaseline.stages.length === 0 && nextBaseline.stages.length !== baseline.stages.length) setPresetsOpen(false);
      if (baseline.stages.some((stage, index) => stage.id !== nextBaseline.stages[index]?.id
        || stage.name !== nextBaseline.stages[index]?.name
        || canonicalJson(stage.config) !== canonicalJson(nextBaseline.stages[index]?.config))
        || baseline.stages.length !== nextBaseline.stages.length) {
        setActivePreset(null);
      }
    }
  }

  const setPlanDirty = useCallback((value: boolean) => {
    dirtyRef.current = value;
    setDirty(value);
  }, []);

  useEffect(() => {
    dirtyRef.current = dirty;
  }, [dirty]);

  useLayoutEffect(() => {
    crossApplyConfirmRef.current = crossApplyConfirm;
  }, [crossApplyConfirm]);

  const cancelAutosaveTimer = useCallback(() => {
    if (debounceRef.current !== null) {
      clearTimeout(debounceRef.current);
      debounceRef.current = null;
      setAutosaveDebouncing(false);
    }
  }, []);

  const markPlanConflict = useCallback((serverRevision: number) => {
    saveConflictRef.current = true;
    cancelAutosaveTimer();
    queuedSaveRef.current = false;
    setAutosaveStatus({ kind: 'conflict', serverRevision });
  }, [cancelAutosaveTimer]);

  const stopLockedWrites = useCallback(() => {
    cancelAutosaveTimer();
    queuedSaveRef.current = false;
    if (autosavePauseRef.current?.reason === 'leave') {
      autosavePauseRef.current.pending = false;
    } else {
      autosavePauseRef.current = null;
    }
    crossApplyConfirmRef.current = null;
    setDeletingClientKey(null);
    setPendingConfirmImpact(null);
    setTemplateConfirmation(null);
    setCrossApplyConfirm(null);
    setSyncInfo(null);
  }, [cancelAutosaveTimer]);

  const markLocked = useCallback((reason: PlanLockReason | 'locked') => {
    lockRef.current = true;
    setLockFromAction(reason);
    stopLockedWrites();
    setAutosaveStatus((status) => {
      if (status.kind === 'conflict') return status;
      return reason === 'locked' ? { kind: 'dirty', issueCount: 0 } : { kind: 'locked', reason };
    });
  }, [stopLockedWrites]);

  useLayoutEffect(() => {
    if (!propsLocked) {
      if (lockFromAction === null) lockRef.current = false;
      return;
    }
    if (lockRef.current) return;
    lockRef.current = true;
    stopLockedWrites();
    if (dirtyRef.current && !inFlightRef.current) {
      setAutosaveStatus((status) => status.kind === 'conflict' ? status : { kind: 'dirty', issueCount: 0 });
    }
  }, [lockFromAction, propsLocked, stopLockedWrites]);

  const canStartPlanOperation = useCallback(() => {
    if (lockRef.current || saveConflictRef.current || dirtyRef.current || inFlightRef.current || templateFlowInFlightRef.current
      || crossApplyRef.current !== null || drawTargetRef.current !== null || dismissingRecompute
      || autosavePauseRef.current || operationConflict || pendingConfirmImpact || templateConfirmation) return false;
    if (props.previewOnly) return true;
    try {
      const raw = window.sessionStorage.getItem(sessionKey);
      return raw === null || parseStagePlanSession(raw, props.divisionId) === null;
    } catch {
      return true;
    }
  }, [dismissingRecompute, operationConflict, pendingConfirmImpact, props.divisionId, props.previewOnly, sessionKey, templateConfirmation]);

  function beginDraw() {
    const stageId = props.redrawData?.stageId;
    if (stageId === undefined || !canStartPlanOperation()) return false;
    const target = { stageId, version: baselineDrawVersion(baselineRef.current, stageId) };
    drawTargetRef.current = target;
    setDrawWrite({ target, waitingForProps: false });
    setCrossApplyConfirm(null);
    crossApplyConfirmRef.current = null;
    return true;
  }

  function finishDraw(succeeded: boolean) {
    const target = drawTargetRef.current;
    if (succeeded && target !== null && props.baseline !== undefined
      && baselineDrawVersion(baselineRef.current, target.stageId) === target.version) {
      // The server action revalidates the page. Keep the editor reserved until its
      // baseline includes the new draw, even when the action resolves first.
      setDrawWrite({ target, waitingForProps: true });
      router.refresh();
      return;
    }
    drawTargetRef.current = null;
    setDrawWrite(null);
  }

  const drawGuard = {
    // A defined reason disables draw actions. The shared saving status supplies the message.
    disabledReason: draftPresentation.showSaving && operationBlockReason !== undefined ? '' : operationBlockReason,
    canOpen: canStartPlanOperation,
    begin: beginDraw,
    finish: finishDraw,
  };

  const pauseAutosave = useCallback((reason: AutosavePause['reason']) => {
    if (autosavePauseRef.current !== null) return false;
    autosavePauseRef.current = {
      reason, pending: debounceRef.current !== null || queuedSaveRef.current, staleConfirmation: false,
    };
    cancelAutosaveTimer();
    queuedSaveRef.current = false;
    return true;
  }, [cancelAutosaveTimer]);

  // Unsaved leave guard
  useEffect(() => {
    if (props.previewOnly) return;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!dirtyRef.current && !inFlightRef.current) return;
      event.preventDefault();
      event.returnValue = '';
    };
    const interceptLink = (event: MouseEvent) => {
      if (!dirtyRef.current && !inFlightRef.current) return;
      const target = (event.target as HTMLElement | null)?.closest('a[href]');
      if (!(target instanceof HTMLAnchorElement)) return;
      if (target.target === '_blank' || target.hasAttribute('download')) return;
      const destination = new URL(target.href, window.location.href);
      if (destination.origin !== window.location.origin) return;
      if (destination.pathname === window.location.pathname && destination.search === window.location.search) return;
      event.preventDefault();
      event.stopPropagation();
      if (!pauseAutosave('leave')) return;
      setLeaveOutcome('draft');
      setLeaveHref(`${destination.pathname}${destination.search}${destination.hash}`);
    };
    window.addEventListener('beforeunload', beforeUnload);
    document.addEventListener('click', interceptLink, true);
    return () => {
      window.removeEventListener('beforeunload', beforeUnload);
      document.removeEventListener('click', interceptLink, true);
    };
  }, [pauseAutosave, props.previewOnly]);

  const clearSessionBackup = useCallback(() => {
    if (props.previewOnly) return;
    try {
      window.sessionStorage.removeItem(stagePlanSessionKey(props.tournamentId, props.divisionId));
      setStorageWarning(null);
    } catch {
      // ignore
    }
  }, [props.divisionId, props.previewOnly, props.tournamentId]);

  const recordQuickSetupCount = useCallback(async () => {
    setQuickSetupError(null);
    try {
      if (!props.previewOnly || markAppliedAction) {
        const result = await markAppliedAction?.({ tournamentId: props.tournamentId, divisionId: props.divisionId });
        if (result?.status !== 'applied') throw new Error();
      }
      setAcknowledgedCount({ previous: appliedTeamCount, current: effectiveRosterCount });
      return true;
    } catch {
      setQuickSetupError('無法記錄目前隊數，請稍後再試。');
      return false;
    }
  }, [appliedTeamCount, effectiveRosterCount, markAppliedAction, props.divisionId, props.previewOnly, props.tournamentId]);

  useEffect(() => {
    if (initialAutoApply === null || autoApplyAttemptedRef.current || !saveAction) return;
    autoApplyAttemptedRef.current = true;
    const { id, baseline: renderedBaseline, draft, blockedReason } = initialAutoApply;
    // Schedule after hydration. The saved plan and revision always come from the first server render.
    void (async () => {
      if (blockedReason !== null) {
        setTemplateError(blockedReason);
        return;
      }
      if (baselineRef.current !== renderedBaseline || inFlightRef.current) return;
      try {
        const raw = window.sessionStorage.getItem(sessionKey);
        if (raw !== null && parseStagePlanSession(raw, props.divisionId) !== null) {
          setTemplateError('無法套用範本，本分頁有尚未儲存的草稿。');
          return;
        }
      } catch {
        // A blocked session store cannot supply a draft to restore.
      }
      const preview = buildStagePlanPreview(draft, renderedBaseline.rosterCount);
      if (!preview.valid) {
        setPendingTemplateFailed(true);
        setTemplateError('無法套用範本，目前隊數不足。請選擇其他賽制。');
        return;
      }
      templateFlowInFlightRef.current = true;
      setTemplateFlowBusy(true);
      try {
        const result = await saveAction({
          tournamentId: props.tournamentId,
          divisionId: props.divisionId,
          draft,
          baseline: renderedBaseline,
        });
        if (result.status !== 'saved') {
          switch (result.status) {
            case 'conflict': setTemplateError('無法套用範本，賽制已有其他修改，請重新整理。'); break;
            case 'locked':
              markLocked(result.reason);
              setTemplateError('無法套用範本，賽制已鎖定。');
              break;
            case 'needs_confirmation': setTemplateError('無法套用範本，組別已有抽籤或賽程。'); break;
            case 'invalid':
              setPendingTemplateFailed(true);
              setTemplateError('無法套用範本，目前隊數不足。請選擇其他賽制。');
              break;
            default: setTemplateError('無法套用範本，請重新整理。');
          }
          return;
        }

        const marked = await recordQuickSetupCount();
        const savedStages = result.baseline.stages.map((stage) => ({
          clientKey: stage.id, existingStageId: stage.id, name: stage.name, config: stage.config,
        }));
        baselineRef.current = result.baseline;
        setBaseline(result.baseline);
        setRevision(result.baseline.revision);
        setStages(savedStages);
        setSelectedKey(savedStages[0]?.clientKey ?? null);
        setActivePreset(id);
        setPresetsOpen(false);
        setPendingTemplate(null);
        setAutosaveStatus({ kind: 'saved', savedAt: Date.now(), clearedDrawCount: 0 });
        if (marked) router.refresh();
      } catch {
        setTemplateError('無法套用範本，請重新整理。');
      } finally {
        templateFlowInFlightRef.current = false;
        setTemplateFlowBusy(false);
      }
    })();
  }, [initialAutoApply, markLocked, props.divisionId, props.tournamentId, recordQuickSetupCount, router, saveAction, sessionKey]);

  const runSave = useCallback(async (confirmImpact?: PlanImpact) => {
    if ((props.previewOnly && !saveAction) || !saveAction) return;
    if (saveConflictRef.current || templateFlowInFlightRef.current || Boolean(autosavePauseRef.current)) return;
    if (drawTargetRef.current !== null || crossApplyRef.current === 'apply') return;
    if (inFlightRef.current) {
      if (!lockRef.current) queuedSaveRef.current = true;
      return;
    }

    const currentStages = latestStagesRef.current;
    const currentBaseline = saveBaselineOverrideRef.current ?? baselineRef.current;
    const savingLocked = lockRef.current;
    if (savingLocked && (confirmImpact !== undefined || !matchesStoredStageConfigs(currentStages, currentBaseline))) return;
    const input = { divisionId: props.divisionId, expectedRevision: currentBaseline.revision, stages: currentStages };
    const currentDraft = savingLocked ? input : applyPlanPairingRules(input, currentBaseline.stages, planRosterCount);
    const shouldMarkApplied = currentStages === quickSetupDraftRef.current;

    // Validate before sending
    const legacyIds = findLegacyTwoTeamDoubleEliminationStageIds(
      currentBaseline.stages.map((s) => ({ clientKey: s.id, existingStageId: s.id, name: s.name, config: s.config })),
      currentBaseline.rosterCount,
    );
    const issueCount = savingLocked ? nameIssueCount(currentStages) : countPlanIssues(currentDraft, planRosterCount, legacyIds);

    if (issueCount > 0) {
      setAutosaveStatus({ kind: 'dirty', issueCount });
      return;
    }

    if (sameStagePlanAsBaseline(currentDraft, currentBaseline) && confirmImpact === undefined) {
      saveBaselineOverrideRef.current = null;
      setPlanDirty(false);
      clearSessionBackup();
      setAutosaveStatus({ kind: 'saved', savedAt: Date.now(), clearedDrawCount: 0 });
      return;
    }

    const firstSave = currentBaseline.stages.length === 0 && currentStages.some((stage) => stage.existingStageId === null);
    function showUncertainFirstSave() {
      if (!firstSave) return;
      uncertainFirstSaveRef.current = true;
      if (autosavePauseRef.current?.reason === 'delete') {
        autosavePauseRef.current = null;
        setDeletingClientKey(null);
        setTemplateError(UNCONFIRMED_STAGE_SAVE);
      }
    }

    inFlightRef.current = true;
    setSaveInFlight(true);
    setAutosaveStatus({ kind: 'saving' });
    const sentFingerprint = canonicalJson(currentStages);

    try {
      const result = await saveAction({
        tournamentId: props.tournamentId,
        divisionId: props.divisionId,
        draft: currentDraft,
        baseline: currentBaseline,
        ...(confirmImpact === undefined ? {} : { confirm: confirmImpact }),
      });

      let markedApplied = false;
      if (result.status === 'saved' && shouldMarkApplied) {
        markedApplied = await recordQuickSetupCount();
        if (quickSetupDraftRef.current === currentStages) quickSetupDraftRef.current = null;
      }
      const paused = autosavePauseRef.current;
      const hasNewerEdits = canonicalJson(latestStagesRef.current) !== sentFingerprint
        || (paused === null && queuedSaveRef.current);
      const success = result.status === 'saved' || result.status === 'unchanged';

      if (paused !== null) {
        paused.pending &&= hasNewerEdits && (success || result.status === 'invalid');
        paused.staleConfirmation = result.status === 'needs_confirmation' && hasNewerEdits;
        if (paused.reason === 'leave') {
          const status = result.status;
          if (status === 'saved' || status === 'unchanged') {
            const withEdits = status === 'saved' ? 'savedWithEdits' : 'draft';
            setLeaveOutcome(hasNewerEdits ? withEdits : 'saved');
          } else {
            setLeaveOutcome(status === 'needs_confirmation' ? 'draft' : status);
          }
        }
        if (paused.reason === 'delete' && (result.status === 'locked' || result.status === 'conflict')) {
          autosavePauseRef.current = null;
          setDeletingClientKey(null);
        }
      }

      switch (result.status) {
        case 'saved': {
          const pairingChanged = currentBaseline.stages.some((stored) => {
            const saved = result.baseline.stages.find((stage) => stage.id === stored.id);
            return saved !== undefined && (
              saved.config.pairingRule !== stored.config.pairingRule
              || saved.config.byeRule !== stored.config.byeRule
            );
          });
          saveBaselineOverrideRef.current = null;
          if (uncertainFirstSaveRef.current) {
            uncertainFirstSaveRef.current = false;
            setTemplateError((message) => message === UNCONFIRMED_STAGE_SAVE ? null : message);
          }
          baselineRef.current = result.baseline;
          setBaseline(result.baseline);
          setRevision(result.baseline.revision);
          setPendingConfirmImpact(null);
          if (!hasNewerEdits) {
            setStages((prev) => prev.map((stage, idx) => ({
              ...stage,
              existingStageId: result.baseline.stages[idx]?.id ?? stage.existingStageId,
            })));
            setPlanDirty(false);
            clearSessionBackup();
            setAutosaveStatus({
              kind: 'saved',
              savedAt: Date.now(),
              clearedDrawCount: result.clearedDrawStageIds.length,
            });
          } else if (paused !== null || lockRef.current) {
            setAutosaveStatus((current) => current.kind === 'dirty' ? current : { kind: 'dirty', issueCount: 0 });
          }
          if (!props.previewOnly && (
            pairingChanged
            || (!hasNewerEdits && (markedApplied || result.clearedMatchCount > 0 || result.clearedDrawStageIds.length > 0))
          )) {
            router.refresh();
          }
          break;
        }
        case 'unchanged': {
          saveBaselineOverrideRef.current = null;
          const nextBaseline = { ...currentBaseline, revision: result.revision };
          baselineRef.current = nextBaseline;
          setBaseline(nextBaseline);
          setRevision(result.revision);
          setPendingConfirmImpact(null);
          if (!hasNewerEdits) {
            setPlanDirty(false);
            clearSessionBackup();
            setAutosaveStatus({ kind: 'saved', savedAt: Date.now(), clearedDrawCount: 0 });
          } else if (paused !== null || lockRef.current) {
            setAutosaveStatus((current) => current.kind === 'dirty' ? current : { kind: 'dirty', issueCount: 0 });
          }
          break;
        }
        case 'partial': {
          saveBaselineOverrideRef.current = null;
          baselineRef.current = result.baseline;
          setBaseline(result.baseline);
          setRevision(result.baseline.revision);
          setPlanDirty(true);
          setAutosaveStatus({
            kind: 'error',
            message: '無法儲存部分階段設定，請稍後再試。',
            isPartial: true,
            failedStageId: result.failedStageId,
          });
          break;
        }
        case 'needs_confirmation': {
          if (lockRef.current) {
            setAutosaveStatus({ kind: 'dirty', issueCount: 0 });
            break;
          }
          setPendingConfirmImpact(result.impact);
          setAutosaveStatus({ kind: 'needs_confirmation', impact: result.impact });
          break;
        }
        case 'conflict': {
          setPendingConfirmImpact(null);
          markPlanConflict(result.revision);
          break;
        }
        case 'invalid': {
          setAutosaveStatus({ kind: 'dirty', issueCount: result.issueCount });
          break;
        }
        case 'locked': {
          markLocked(result.reason);
          break;
        }
        case 'error': {
          if (result.code === 'has_scores') {
            setAutosaveStatus({ kind: 'error', message: STAGE_HAS_SCORES_ERROR });
            break;
          }
          showUncertainFirstSave();
          setAutosaveStatus({
            kind: 'error',
            message: result.code === 'not_found'
              ? '無法儲存：找不到這個組別。'
              : '無法儲存階段設定，請稍後再試。',
          });
          break;
        }
      }
    } catch {
      const paused = autosavePauseRef.current;
      if (paused !== null) {
        paused.pending = false;
        if (paused.reason === 'leave') setLeaveOutcome('error');
      }
      showUncertainFirstSave();
      setAutosaveStatus({ kind: 'error', message: '無法儲存階段設定，請稍後再試。' });
    } finally {
      inFlightRef.current = false;
      setSaveInFlight(false);
      if (autosavePauseRef.current === null && queuedSaveRef.current) {
        queuedSaveRef.current = false;
        void runSave();
      }
    }
  }, [clearSessionBackup, markLocked, markPlanConflict, planRosterCount, props.divisionId, props.previewOnly, props.tournamentId, recordQuickSetupCount, router, saveAction, setPlanDirty]);

  const scheduleAutosave = useCallback((nextStages: StagePlanItem[]) => {
    cancelAutosaveTimer();
    if (saveConflictRef.current) return;

    if (props.previewOnly && !saveAction) {
      setPlanDirty(false);
      setAutosaveStatus({ kind: 'saved', savedAt: Date.now(), clearedDrawCount: 0 });
      return;
    }

    const currentBaseline = baselineRef.current;
    const storedForDraft = currentBaseline.stages.map((s) => ({
      clientKey: s.id,
      existingStageId: s.id,
      name: s.name,
      config: s.config,
    }));
    const nextDraft = applyPlanPairingRules(
      { divisionId: props.divisionId, expectedRevision: currentBaseline.revision, stages: nextStages },
      currentBaseline.stages,
      planRosterCount,
    );
    const legacyIds = findLegacyTwoTeamDoubleEliminationStageIds(storedForDraft, effectiveRosterCount);
    const issueCount = lockRef.current ? nameIssueCount(nextStages) : countPlanIssues(nextDraft, planRosterCount, legacyIds);

    if (issueCount > 0) {
      setAutosaveStatus({ kind: 'dirty', issueCount });
      return;
    }

    setAutosaveStatus({ kind: 'dirty', issueCount: 0 });
    if (autosavePauseRef.current !== null) {
      autosavePauseRef.current.pending = true;
      return;
    }
    if (saveAction) setAutosaveDebouncing(true);
    debounceRef.current = setTimeout(() => {
      debounceRef.current = null;
      setAutosaveDebouncing(false);
      void runSave();
    }, AUTOSAVE_DEBOUNCE_MS);
  }, [cancelAutosaveTimer, effectiveRosterCount, planRosterCount, props.divisionId, props.previewOnly, runSave, saveAction, setPlanDirty]);

  function resumeAutosave(reason: AutosavePause['reason']) {
    const paused = autosavePauseRef.current;
    if (paused?.reason !== reason) return;
    autosavePauseRef.current = null;
    if (paused.staleConfirmation) setPendingConfirmImpact(null);
    if (paused.pending && dirtyRef.current && (!lockRef.current
      || matchesStoredStageConfigs(latestStagesRef.current, baselineRef.current))) scheduleAutosave(latestStagesRef.current);
  }

  useEffect(() => {
    return () => {
      if (debounceRef.current !== null) clearTimeout(debounceRef.current);
    };
  }, []);

  const applyCrossApplySaved = useCallback((nextBaseline: PlanBaseline, clearedDrawCount: number, refresh = true) => {
    cancelAutosaveTimer();
    quickSetupDraftRef.current = null;
    saveBaselineOverrideRef.current = null;
    baselineRef.current = nextBaseline;
    setBaseline(nextBaseline);
    setRevision(nextBaseline.revision);
    const nextStages = normalizeAdvanceCounts(cloneStages(
      nextBaseline.stages.map((s) => ({
        clientKey: s.id,
        existingStageId: s.id,
        name: s.name,
        config: s.config,
      })),
    ));
    latestStagesRef.current = nextStages;
    setStages(nextStages);
    setSelectedKey(null);
    setActivePreset(null);
    setSyncInfo(null);
    setPresetsOpen(false);
    setCrossApplyConfirm(null);
    setCrossApplyNotice(null);
    setPlanDirty(false);
    clearSessionBackup();
    setAutosaveStatus({ kind: 'saved', savedAt: Date.now(), clearedDrawCount });
    if (refresh && !props.previewOnly) {
      router.refresh();
    }
  }, [cancelAutosaveTimer, clearSessionBackup, props.previewOnly, router, setPlanDirty]);

  const executeCrossApply = useCallback(async (
    sourceDivisionId: string,
    sourceDivisionName: string,
    confirmImpact?: PlanImpact,
  ) => {
    const applyFn = props.applyCrossApplyAction;
    if (!applyFn || !canStartPlanOperation()) return;
    const confirmation = crossApplyConfirmRef.current;
    if (confirmImpact !== undefined && (confirmation?.sourceDivisionId !== sourceDivisionId
      || confirmation.preview.impact !== confirmImpact)) return;
    crossApplyRef.current = 'apply';
    setCrossApplyOperation('apply');
    setCrossApplyNotice(null);
    try {
      const result = await applyFn({
        tournamentId: props.tournamentId,
        divisionId: props.divisionId,
        sourceDivisionId,
        baseline: baselineRef.current,
        ...(confirmImpact === undefined ? {} : { confirm: confirmImpact }),
      });
      switch (result.status) {
        case 'saved': {
          applyCrossApplySaved(result.baseline, result.clearedDrawStageIds.length);
          break;
        }
        case 'unchanged': {
          const nextBaseline = { ...baselineRef.current, revision: result.revision };
          baselineRef.current = nextBaseline;
          setBaseline(nextBaseline);
          setActivePreset(null);
          setRevision(result.revision);
          setCrossApplyConfirm(null);
          setPlanDirty(false);
          clearSessionBackup();
          setAutosaveStatus({ kind: 'saved', savedAt: Date.now(), clearedDrawCount: 0 });
          break;
        }
        case 'needs_confirmation': {
          const previewFn = props.previewCrossApplyAction;
          if (previewFn) {
            const refreshed = await previewFn({
              tournamentId: props.tournamentId,
              divisionId: props.divisionId,
              sourceDivisionId,
              baseline: baselineRef.current,
            });
            if (refreshed.status === 'preview') {
              setCrossApplyConfirm({
                sourceDivisionId,
                sourceDivisionName,
                preview: refreshed.preview,
                error: '目標組別內容已有變動，請確認最新影響後再套用。',
              });
              break;
            }
            if (refreshed.status === 'conflict') {
              setCrossApplyConfirm(null);
              markPlanConflict(refreshed.revision);
              break;
            }
            if (refreshed.status === 'locked') {
              setCrossApplyConfirm(null);
              markLocked(refreshed.reason);
              setCrossApplyNotice(
                refreshed.reason === 'published'
                  ? '無法套用其他組別的賽制：賽事已發布。'
                  : '無法套用其他組別的賽制：已有比賽開始或有比分。',
              );
              break;
            }
          }
          setCrossApplyConfirm((prev) =>
            prev
              ? {
                  ...prev,
                  preview: { ...prev.preview, impact: result.impact },
                  error: '目標組別內容已有變動，請確認最新影響後再套用。',
                }
              : null,
          );
          break;
        }
        case 'conflict': {
          setCrossApplyConfirm(null);
          markPlanConflict(result.revision);
          break;
        }
        case 'invalid': {
          const msg = `無法套用其他組別的賽制：有 ${result.issueCount} 項設定不符合${props.divisionName}目前條件。`;
          setCrossApplyConfirm((prev) => (prev ? { ...prev, error: msg } : null));
          if (confirmImpact === undefined) setCrossApplyNotice(msg);
          break;
        }
        case 'locked': {
          setCrossApplyConfirm(null);
          markLocked(result.reason);
          setCrossApplyNotice(
            result.reason === 'published'
              ? '無法套用其他組別的賽制：賽事已發布。'
              : '無法套用其他組別的賽制：已有比賽開始或有比分。',
          );
          break;
        }
        case 'partial': {
          baselineRef.current = result.baseline;
          setBaseline(result.baseline);
          setRevision(result.baseline.revision);
          setCrossApplyConfirm(null);
          setCrossApplyNotice('無法套用部分階段設定，請稍後再試。');
          break;
        }
        case 'error': {
          const msg = result.code === 'has_scores'
            ? STAGE_HAS_SCORES_ERROR
            : result.code === 'not_found'
              ? '無法套用：找不到來源或目標組別。'
              : '無法套用其他組別的賽制，請稍後再試。';
          setCrossApplyConfirm((prev) => (prev ? { ...prev, error: msg } : null));
          if (confirmImpact === undefined) setCrossApplyNotice(msg);
          break;
        }
      }
    } catch {
      const msg = '無法套用其他組別的賽制，請稍後再試。';
      setCrossApplyConfirm((prev) => (prev ? { ...prev, error: msg } : null));
      if (confirmImpact === undefined) setCrossApplyNotice(msg);
    } finally {
      crossApplyRef.current = null;
      setCrossApplyOperation(null);
    }
  }, [
    applyCrossApplySaved,
    canStartPlanOperation,
    clearSessionBackup,
    markLocked,
    markPlanConflict,
    props.applyCrossApplyAction,
    props.divisionId,
    props.divisionName,
    props.previewCrossApplyAction,
    props.tournamentId,
    setPlanDirty,
  ]);

  const startCrossApply = useCallback(async (divisionOption: CrossApplyDivisionOption) => {
    if (!divisionOption.hasStages || policy.addDisabled || !canStartPlanOperation()) return;
    setCrossApplyNotice(null);
    const currentBaseline = baselineRef.current;
    const isEmptyTarget =
      stages.length === 0
      && currentBaseline.stages.length === 0
      && currentBaseline.matchCount === 0
      && currentBaseline.currentDraws.length === 0;

    if (isEmptyTarget && props.applyCrossApplyAction) {
      await executeCrossApply(divisionOption.id, divisionOption.name, undefined);
      return;
    }

    const previewFn = props.previewCrossApplyAction;
    if (!previewFn) return;
    const draftChange = draftChangeRef.current;
    crossApplyRef.current = 'preview';
    setCrossApplyOperation('preview');
    try {
      const res = await previewFn({
        tournamentId: props.tournamentId,
        divisionId: props.divisionId,
        sourceDivisionId: divisionOption.id,
        baseline: currentBaseline,
      });
      if (draftChange !== draftChangeRef.current || dirtyRef.current || lockRef.current
        || !sameDivisionState(currentBaseline, baselineRef.current)) return;
      switch (res.status) {
        case 'preview':
          setCrossApplyConfirm({
            sourceDivisionId: divisionOption.id,
            sourceDivisionName: divisionOption.name,
            preview: res.preview,
            error: null,
          });
          break;
        case 'conflict':
          markPlanConflict(res.revision);
          break;
        case 'locked':
          markLocked(res.reason);
          setCrossApplyNotice(
            res.reason === 'published'
              ? '無法套用其他組別的賽制：賽事已發布。'
              : '無法套用其他組別的賽制：已有比賽開始或有比分。',
          );
          break;
        case 'invalid':
          setCrossApplyNotice(`無法套用其他組別的賽制：有 ${res.issueCount} 項設定不符合目前條件。`);
          break;
        case 'error':
          setCrossApplyNotice(
            res.code === 'not_found'
              ? '無法套用：找不到來源或目標組別。'
              : '無法預覽其他組別的賽制，請稍後再試。',
          );
          break;
      }
    } catch {
      setCrossApplyNotice('無法預覽其他組別的賽制，請稍後再試。');
    } finally {
      crossApplyRef.current = null;
      setCrossApplyOperation(null);
    }
  }, [
    canStartPlanOperation,
    executeCrossApply,
    markLocked,
    markPlanConflict,
    policy.addDisabled,
    props.applyCrossApplyAction,
    props.divisionId,
    props.previewCrossApplyAction,
    props.tournamentId,
    stages.length,
  ]);

  const handleCancelStructuralConfirm = useCallback((serverBaseline?: PlanBaseline) => {
    cancelAutosaveTimer();
    queuedSaveRef.current = false;
    const currentBaseline = serverBaseline ?? baselineRef.current;
    if (serverBaseline !== undefined && !sameDivisionState(serverBaseline, baselineRef.current)) {
      saveConflictRef.current = false;
    }
    baselineRef.current = currentBaseline;
    setBaseline(currentBaseline);
    const restored = cloneStages(
      currentBaseline.stages.map((s) => ({
        clientKey: s.id,
        existingStageId: s.id,
        name: s.name,
        config: s.config,
      })),
    );
    const restoredStages = lockRef.current ? restored : normalizeAdvanceCounts(restored);
    latestStagesRef.current = restoredStages;
    quickSetupDraftRef.current = null;
    saveBaselineOverrideRef.current = null;
    setStages(restoredStages);
    setRevision(currentBaseline.revision);
    setSelectedKey((prev) =>
      restoredStages.some((s) => s.clientKey === prev) ? prev : (restoredStages[0]?.clientKey ?? null),
    );
    setSyncInfo(null);
    setActivePreset(null);
    setPendingConfirmImpact(null);
    setPlanDirty(false);
    clearSessionBackup();
    setCancelGeneration((gen) => gen + 1);
    if (!saveConflictRef.current) setAutosaveStatus({ kind: 'saved', savedAt: null, clearedDrawCount: 0 });
  }, [cancelAutosaveTimer, clearSessionBackup, setPlanDirty]);

  function undoStages(candidate: SyncedChangeInfo, current: StagePlanItem[]) {
    if (!candidate.undo) return null;
    const reverted = reverseStageSync(candidate.undo, current);
    if (reverted === null) return null;
    const sourceIndex = current.findIndex((stage) => stage.clientKey === candidate.sourceStageKey);
    const normalized = applyStageConfigSync({
      prevStages: current,
      rawNextStages: reverted,
      editedIndex: sourceIndex,
      divisionId: props.divisionId,
      revision,
      rosterCount: planRosterCount,
      storedStages: storedBaselineStages,
    }).stages;
    return canonicalJson(normalized) === canonicalJson(reverted) ? reverted : null;
  }

  function commitStages(
    nextStagesRaw: StagePlanItem[],
    options?: {
      editedIndex?: number;
      trackSync?: boolean;
      preset?: string;
      clearSync?: boolean;
      quickSetup?: 'recompute';
      confirmationBaseline?: PlanBaseline;
    },
  ) {
    if (templateFlowInFlightRef.current || drawBusy || drawTargetRef.current !== null
      || crossApplyRef.current === 'apply') return;
    const editBaseline = saveBaselineOverrideRef.current ?? baselineRef.current;
    if (lockRef.current && (!matchesStoredStageConfigs(latestStagesRef.current, editBaseline)
      || !matchesStoredStageConfigs(nextStagesRaw, editBaseline))) return;
    draftChangeRef.current += 1;
    crossApplyConfirmRef.current = null;
    setCrossApplyConfirm(null);
    const editedIndex = options?.editedIndex ?? -1;
    let finalStages: StagePlanItem[];
    if (lockRef.current) {
      finalStages = nextStagesRaw;
    } else if (options?.quickSetup === 'recompute') {
      finalStages = nextStagesRaw;
      setSyncInfo(null);
    } else if (options?.trackSync && editedIndex >= 0) {
      const synced = applyStageConfigSync({
        prevStages: stages,
        rawNextStages: nextStagesRaw,
        editedIndex,
        divisionId: props.divisionId,
        revision,
        rosterCount: planRosterCount,
        storedStages: storedBaselineStages,
      });
      finalStages = synced.stages;
      if (synced.syncInfo !== null) setSyncInfo(synced.syncInfo);
      else if (syncInfo !== null && undoStages(syncInfo, finalStages) === null) setSyncInfo(null);
    } else {
      finalStages = applyStageConfigSync({
        prevStages: stages,
        rawNextStages: nextStagesRaw,
        editedIndex: nextStagesRaw.length,
        divisionId: props.divisionId,
        revision,
        rosterCount: planRosterCount,
        storedStages: storedBaselineStages,
      }).stages;
      if (options?.clearSync || (syncInfo !== null && undoStages(syncInfo, finalStages) === null)) setSyncInfo(null);
    }

    if (!props.previewOnly) {
      try {
        window.sessionStorage.setItem(
          stagePlanSessionKey(props.tournamentId, props.divisionId),
          JSON.stringify({
            draft: { divisionId: props.divisionId, expectedRevision: revision, stages: finalStages },
            baseline: options?.confirmationBaseline ?? baselineRef.current,
          }),
        );
      } catch {
        setStorageWarning('無法將草稿寫入本機暫存，請不要重新整理頁面。');
      }
    }

    if (editedIndex >= 0) rememberNewFieldErrors(finalStages);
    latestStagesRef.current = finalStages;
    quickSetupDraftRef.current = options?.quickSetup === undefined ? null : finalStages;
    saveBaselineOverrideRef.current = options?.confirmationBaseline ?? null;
    setStages(finalStages);
    setPlanDirty(true);
    setActivePreset(options?.preset ?? null);
    scheduleAutosave(finalStages);
  }

  function applyPreset(rawValue: string, confirmationBaseline?: PlanBaseline) {
    const preset = rawValue as EditorPreset;
    const format = FORMAT_CARDS.find((card) => formatPresetKey(card) === rawValue);
    const next: StagePlanItem[] = format !== undefined ? [makeFormatStage(format, '階段 1')]
      : preset === 'single-elim-only' || preset === 'round-robin-only'
      ? [{
          clientKey: crypto.randomUUID(),
          existingStageId: null,
          name: preset === 'single-elim-only' ? '淘汰賽' : '循環賽',
          config: defaultStageConfig(preset === 'single-elim-only' ? 'single_elim' : 'round_robin'),
        }]
      : preset === 'groups-round-robin-final' || preset === 'groups-double-elim-final'
        ? createStageTemplateDraft(
            preset,
            props.divisionId,
            revision,
            templateRosterCount,
          ).stages.map((stage) => ({ ...stage, clientKey: crypto.randomUUID() }))
        : createStagePlanPreset(
            preset,
            props.divisionId,
            revision,
            effectiveRosterCount,
          ).stages.map((stage) => ({ ...stage, clientKey: crypto.randomUUID() }));

    commitStages(next, { preset: rawValue, clearSync: true, confirmationBaseline });
    setSelectedKey(next[0]?.clientKey ?? null);
    if (next.length > 0) setPresetsOpen(false);
  }

  const renderedPlan = props.baseline ?? baseline;
  const needsClientTemplateConfirmation = (stages.length > 0 || baseline.stages.length > 0)
    && activePreset === null && renderedPlan.matchCount === 0 && renderedPlan.currentDraws.length === 0
    && baseline.matchCount === 0 && baseline.currentDraws.length === 0;

  function reloadTemplateState(message: string, conflict: boolean) {
    setTemplateError(message);
    setTemplateConflict(conflict);
    if (conflict) setActivePreset(null);
    if (!props.previewOnly) router.refresh();
  }

  async function writePending(templateId: StageTemplateId | null) {
    if (templateFlowInFlightRef.current || inFlightRef.current || dirtyRef.current
      || crossApplyRef.current !== null || drawBusy) return false;
    templateFlowInFlightRef.current = true;
    setTemplateFlowBusy(true);
    setTemplateError(null);
    try {
      const result = props.setPendingTemplateAction
        ? await props.setPendingTemplateAction({ tournamentId: props.tournamentId, divisionId: props.divisionId, templateId })
        : props.previewOnly ? { status: 'saved' as const, templateId } : null;
      if (result === null) {
        setTemplateError('無法儲存範本，請稍後再試。');
      } else if (result.status === 'saved') {
        setPendingTemplate(result.templateId);
        setPendingTemplateFailed(false);
        setActivePreset(result.templateId);
        setPresetsOpen(false);
        return true;
      } else if (result.status === 'conflict' || result.status === 'has_stages') {
        reloadTemplateState(result.message, result.status === 'conflict');
      } else {
        if (result.status === 'locked') markLocked(result.reason);
        setTemplateError(result.message);
      }
    } catch {
      setTemplateError('無法儲存範本，請稍後再試。');
    } finally {
      templateFlowInFlightRef.current = false;
      setTemplateFlowBusy(false);
    }
    return false;
  }

  function finishLastStageDelete() {
    const pending = autosavePauseRef.current?.reason === 'delete' && autosavePauseRef.current.pending;
    autosavePauseRef.current = null;
    setDeletingClientKey(null);
    setTemplateConfirmation(null);
    return pending;
  }

  async function clearPlan(impact?: PlanImpact, deletingKey?: string) {
    if (lockRef.current || templateFlowInFlightRef.current || inFlightRef.current
      || crossApplyRef.current !== null || drawTargetRef.current !== null) return;
    const fromDelete = deletingKey !== undefined;
    const currentBaseline = baselineRef.current;
    if (fromDelete) {
      const [target] = latestStagesRef.current;
      if (latestStagesRef.current.length !== 1 || target?.clientKey !== deletingKey
        || effectiveLocked || templateConflict || autosaveStatus.kind === 'conflict') {
        finishLastStageDelete();
        return;
      }
      if (impact === undefined) {
        if (isLocalOnlyStage(target, currentBaseline)) {
          finishLastStageDelete();
          if (uncertainFirstSaveRef.current) {
            setTemplateError(UNCONFIRMED_STAGE_SAVE);
            return;
          }
          setPendingConfirmImpact(null);
          applyCrossApplySaved(currentBaseline, 0, false);
          return;
        }
        impact = emptyPlanImpact(currentBaseline);
      }
    }

    templateFlowInFlightRef.current = true;
    setTemplateFlowBusy(true);
    setTemplateError(null);
    cancelAutosaveTimer();

    function showClearFailure(message: string, status?: 'conflict' | 'locked' | 'invalid' | 'error') {
      if (fromDelete) {
        const hadPendingSave = finishLastStageDelete();
        setTemplateError(message);
        if (status === 'conflict') setTemplateConflict(true);
        else if (status !== 'locked' && hadPendingSave && dirtyRef.current) {
          setAutosaveStatus({ kind: 'error', message });
        }
      } else if (status === 'conflict') {
        setTemplateConfirmation(null);
        reloadTemplateState(message, true);
      } else {
        setTemplateConfirmation(null);
        setTemplateError(message);
        if (dirty && status !== 'locked') scheduleAutosave(latestStagesRef.current);
      }
    }

    try {
      const result = props.clearStagePlanAction
        ? await props.clearStagePlanAction({
            tournamentId: props.tournamentId, divisionId: props.divisionId,
            ...(impact === undefined ? {} : { confirm: impact }),
          })
        : props.previewOnly ? { status: 'cleared' as const, revision: revision + 1, clearedDrawStageIds: [] } : null;

      if (result?.status === 'needs_confirmation') {
        if (fromDelete) setDeletingClientKey(null);
        setTemplateConfirmation({
          kind: 'clear', impact: result.impact, serverImpact: true, deletingClientKey: deletingKey,
        });
      } else if (result?.status === 'cleared') {
        if (fromDelete) {
          finishLastStageDelete();
          setPendingConfirmImpact(null);
        } else {
          setTemplateConfirmation(null);
        }
        setPendingTemplate(null);
        setAcknowledgedCount(null);
        applyCrossApplySaved({ ...baselineRef.current, revision: result.revision, stages: [], matchCount: 0, currentDraws: [] }, result.clearedDrawStageIds.length);
      } else {
        if (result?.status === 'locked') markLocked(result.reason);
        showClearFailure(result?.message ?? '無法清空賽制，請稍後再試。', result?.status);
      }
    } catch {
      showClearFailure('無法清空賽制，請稍後再試。');
    } finally {
      templateFlowInFlightRef.current = false;
      setTemplateFlowBusy(false);
    }
  }

  function requestClear() {
    if (!hasPlan || effectiveLocked || templateControlsDisabled || templateFlowInFlightRef.current) return;
    if (previewTemplate !== null) {
      void writePending(null);
    } else if (needsClientTemplateConfirmation) {
      setTemplateConfirmation({ kind: 'clear', impact: emptyPlanImpact(baseline), serverImpact: false });
    } else {
      void clearPlan();
    }
  }

  useEffect(() => {
    if (presetsOpen || activePreset === null) return;
    // Keep keyboard focus on the editor after the chosen tile unmounts.
    if (document.activeElement === document.body) {
      const next = flowRef.current?.querySelector<HTMLButtonElement>('[data-stage-card] button')
        ?? applyMenuWrapRef.current?.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]');
      next?.focus({ preventScroll: true });
    }
  }, [activePreset, presetsOpen]);

  function choosePreset(value: string) {
    if (effectiveLocked || policy.addDisabled || templateControlsDisabled || templateFlowInFlightRef.current) return;
    if (value === activePreset && (previewTemplate === null || effectiveRosterCount === 0)) {
      if (hasPlan) setPresetsOpen(false);
      return;
    }
    if (effectiveRosterCount === 0 && !props.rosterCountUnknown) {
      const templateId = groupedTemplateId(value);
      if (templateId !== undefined && baseline.stages.length === 0) {
        void writePending(templateId);
      } else {
        setTemplateError('尚無隊伍。');
      }
      return;
    }
    if (previewTemplate !== null && pendingTemplateFailed) {
      if (!canStartPlanOperation()) return;
      void (async () => {
        if (await writePending(null) && value !== 'custom' && !lockRef.current) applyPreset(value);
      })();
      return;
    }
    if (previewTemplate !== null && groupedTemplateId(value) === undefined) return;
    if (needsClientTemplateConfirmation) {
      setTemplateConfirmation({ kind: 'replace', preset: value, baseline });
    } else if (value === 'custom' && baseline.stages.length > 0) {
      void clearPlan();
    } else {
      setTemplateError(null);
      applyPreset(value);
    }
  }

  function recomputeForCurrentRoster() {
    if (!showRecompute || quickSetupBusy || dirty) return;
    const stored = storedBaselineStages.map((stage, index) => ({
      ...stage,
      clientKey: stages[index]?.clientKey ?? stage.clientKey,
    }));
    const recomputed = recomputeQuickSetupStages(stored, effectiveRosterCount);
    if (recomputed === null) return;
    const next = clearFullBracketByeRules(recomputed, baseline.stages, planRosterCount);
    const check = buildStagePlanPreview(
      { divisionId: props.divisionId, expectedRevision: revision, stages: next },
      effectiveRosterCount,
      { legacyTwoTeamDoubleEliminationStageIds },
    );
    if (!check.valid) {
      setQuickSetupError(`無法重新計算賽制。${check.errors[0]?.message ?? ''}`);
      return;
    }
    setQuickSetupError(null);
    commitStages(next, { quickSetup: 'recompute' });
  }

  async function dismissRecompute() {
    if (!showRecompute || quickSetupBusy || dirty) return;
    setDismissingRecompute(true);
    try {
      if (await recordQuickSetupCount() && !props.previewOnly) router.refresh();
    } finally {
      setDismissingRecompute(false);
    }
  }

  function makeFormatStage(card: FormatCardItem, name: string): StagePlanItem {
    const config: StageConfig = defaultStageConfig(card.format);
    if (card.groupCount !== undefined) config.groupCount = card.groupCount;
    return { clientKey: crypto.randomUUID(), existingStageId: null, name, config };
  }

  function insertFormatCard(card: FormatCardItem, index = stages.length) {
    if (effectiveLocked || policy.addDisabled || templateFlowInFlightRef.current || stages.length >= STAGE_PLAN_MAX_STAGE_COUNT) return;
    const stage = makeFormatStage(card, stages.length === 0 ? '階段 1' : '新階段');
    const next = [...stages];
    next.splice(index, 0, stage);
    commitStages(next, { clearSync: true });
    if (stages.length === 0) setPresetsOpen(false);
    setSelectedKey(stage.clientKey);
  }

  function addNextStage() {
    if (effectiveLocked || policy.addDisabled || templateFlowInFlightRef.current || stages.length >= STAGE_PLAN_MAX_STAGE_COUNT) return;
    const clientKey = crypto.randomUUID();
    const config = defaultStageConfig('single_elim');
    const next = [
      ...stages,
      {
        clientKey,
        existingStageId: null,
        name: stages.length === 1 ? '決賽' : `階段 ${stages.length + 1}`,
        config,
      },
    ];
    commitStages(next, { clearSync: true });
    setSelectedKey(clientKey);
  }

  function moveStage(index: number, offset: -1 | 1) {
    if (effectiveLocked || policy.reorderDisabled) return;
    const target = index + offset;
    if (target < 0 || target >= stages.length) return;
    const next = [...stages];
    const [item] = next.splice(index, 1);
    next.splice(target, 0, item);
    commitStages(next, { clearSync: true });
  }

  function requestDeleteStage(stage: StagePlanItem) {
    if (stages.length === 1) {
      if (isLocalOnlyStage(stage, baselineRef.current) && uncertainFirstSaveRef.current && !inFlightRef.current) {
        setTemplateError(UNCONFIRMED_STAGE_SAVE);
        return;
      }
      if (!pauseAutosave('delete')) return;
    }
    setDeletingClientKey(stage.clientKey);
  }

  function cancelDeleteStage() {
    setDeletingClientKey(null);
    resumeAutosave('delete');
  }

  function removeStage(clientKey: string) {
    if (effectiveLocked || policy.deleteDisabled) return;
    const next = stages.filter((stage) => stage.clientKey !== clientKey);
    commitStages(next, { clearSync: true });
    if (selectedKey === clientKey) setSelectedKey(next[0]?.clientKey ?? null);
  }

  // Format card drag support when stages === 0
  function dropSlotFromPoint(x: number, y: number): number | null {
    const list = flowRef.current;
    if (!list) return null;
    const box = list.getBoundingClientRect();
    if (y < box.top - 56 || y > box.bottom + 56 || x < box.left - 32 || x > box.right + 32) return null;
    return stages.length;
  }

  function startFormatDrag(event: PointerEvent<HTMLButtonElement>, item: FlowDragItem) {
    if (event.button !== 0 || effectiveLocked || policy.addDisabled || templateFlowInFlightRef.current) return;
    setDrag({ item, startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY, moved: false, insertAt: null });
  }

  function moveDrag(event: PointerEvent<HTMLElement>) {
    if (!drag) return;
    const moved = drag.moved || Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) > 6;
    setDrag({
      ...drag,
      x: event.clientX,
      y: event.clientY,
      moved,
      insertAt: moved ? dropSlotFromPoint(event.clientX, event.clientY) : null,
    });
  }

  function endDrag() {
    if (!drag) return;
    if (drag.moved) {
      suppressClick.current = true;
      if (drag.insertAt !== null) insertFormatCard(drag.item.card, drag.insertAt);
    }
    setDrag(null);
  }

  const mainPresets: readonly PresetOptionItem[] = [
    ...STAGE_TEMPLATES.map((template) => ({
      value: template.id,
      label: template.label,
      description: describeStageTemplate(template.id, templateRosterCount),
    })),
    {
      value: 'round-robin-only',
      label: '單一循環',
      description: describeRoundRobinOnly(templateRosterCount),
    },
    {
      value: 'custom',
      label: '自己排階段',
      description: '從空白開始，一個階段一個階段加',
      dashed: true,
    },
  ];

  const selectedIndex = stages.findIndex((s) => s.clientKey === selectedKey);
  const selectedStage = selectedIndex >= 0 ? stages[selectedIndex] : null;
  const selectedStageKey = selectedStage?.clientKey;
  const inlineEditorLocked = effectiveLocked || templateFlowBusy || replacingPlan;
  const selectedStageId = selectedStage?.existingStageId;
  const selectedStageHasScores = props.lockedStageDetails?.find(({ stageId }) => stageId === selectedStageId)?.hasScores;
  const tiebreakEditableWhileLocked = canEditTiebreakWhileLocked({
    effectiveLocked, templateFlowBusy, replacingPlan, saveInFlight, dirty, tiebreakSaving,
    stageId: selectedStageId, hasScores: selectedStageHasScores,
  });

  async function saveTiebreakWhileLocked(rule: TiebreakRule): Promise<SetStageTiebreakRuleResult['status']> {
    if (!tiebreakEditableWhileLocked || selectedStageId == null || dirtyRef.current || inFlightRef.current) {
      return 'unavailable';
    }
    setTiebreakSaving(true);
    try {
      const { setStageTiebreakRule } = await import('./tiebreak-order/tiebreak-rule-action');
      const result = await setStageTiebreakRule({
        tournamentId: props.tournamentId,
        divisionId: props.divisionId,
        stageId: selectedStageId,
        expectedRevision: baselineRef.current.revision,
        rule,
      });
      if (result.status === 'saved') {
        baselineRef.current = result.baseline;
        setBaseline(result.baseline);
        setRevision(result.baseline.revision);
        const savedStage = result.baseline.stages.find(({ id }) => id === selectedStageId);
        const nextStages = latestStagesRef.current.map((stage) => stage.existingStageId === selectedStageId && savedStage
          ? { ...stage, config: { ...stage.config, tiebreakRule: savedStage.config.tiebreakRule } }
          : stage);
        latestStagesRef.current = nextStages;
        setStages(nextStages);
        setPlanDirty(false);
        router.refresh();
      } else if (result.status === 'saved_stale') {
        const currentBaseline = baselineRef.current;
        const nextBaseline = {
          ...currentBaseline,
          revision: result.revision,
          stages: currentBaseline.stages.map((stage) => stage.id === selectedStageId
            ? { ...stage, config: { ...stage.config, tiebreakRule: rule } }
            : stage),
        };
        baselineRef.current = nextBaseline;
        setBaseline(nextBaseline);
        setRevision(result.revision);
        const nextStages = latestStagesRef.current.map((stage) => stage.existingStageId === selectedStageId
          ? { ...stage, config: { ...stage.config, tiebreakRule: rule } }
          : stage);
        latestStagesRef.current = nextStages;
        setStages(nextStages);
        setPlanDirty(false);
        router.refresh();
      } else if (result.status === 'conflict') {
        markPlanConflict(result.revision);
      }
      return result.status;
    } catch {
      return 'unavailable';
    } finally {
      setTiebreakSaving(false);
    }
  }

  useLayoutEffect(() => {
    if (advanceFocusKey.current === null || advanceFocusKey.current !== selectedStageKey) return;
    advanceFocusKey.current = null;
    if (inlineEditorLocked) return;

    const workspace = flowRef.current?.closest('[data-f6-workspace]');
    const editor = workspace?.querySelector<HTMLElement>('[data-f6-stage]');
    if (!editor || editor.dataset.f6Stage !== selectedStageKey) return;
    editor.querySelector('[data-stage-advance-focus]')
      ?.querySelector<HTMLElement>('input:not(:disabled), button[aria-pressed="true"]:not(:disabled)')
      ?.focus();
  }, [inlineEditorLocked, selectedStageKey]);

  const errorStages = stages.filter((stage) => stageErrorsByKey.has(stage.clientKey));
  const firstErrorStage = errorStages[0];
  const deferErrorPresentation = activeTab !== 'setup' || !productConfirmationSettled
    || productConfirmationOpen || pendingConfirmImpact !== null || templateConfirmation !== null
    || deletingClientKey !== null;

  function rememberNewFieldErrors(finalStages: StagePlanItem[]) {
    const paired = applyPlanPairingRules(
      { divisionId: props.divisionId, expectedRevision: revision, stages: finalStages },
      baseline.stages,
      planRosterCount,
    );
    const check = buildStagePlanPreview(paired, planRosterCount, { legacyTwoTeamDoubleEliminationStageIds });
    const errors = includeStagePlanFormatError(check.errors, finalStages.at(-1), paired.stages.at(-1))
      .filter(({ clientKey, field }) => clientKey !== null
        && !stageErrorsByKey.get(clientKey)?.some((error) => error.field === field));
    fieldEdit.current = { stages: finalStages, source: fieldErrorSource, baseline, errors };
  }

  function resolveStageFieldReveal(request: StageFieldReveal) {
    if (request.source !== fieldErrorSource || selectedStage?.clientKey !== request.key
      || deferErrorPresentation || autosavePauseRef.current?.reason === 'leave') return null;

    const workspace = flowRef.current?.closest<HTMLElement>('[data-f6-workspace]');
    const editor = workspace?.querySelector<HTMLElement>('[data-f6-stage]');
    if (!workspace || editor?.dataset.f6Stage !== request.key) return null;

    const current = stageErrorsByKey.get(request.key);
    const targets = [...editor.querySelectorAll<HTMLElement>('[role="alert"]')].filter((alert) => {
      const field = stageAlertField(alert);
      return current?.some((error) => error.field === field && request.fields.has(error.field));
    });
    return { workspace, targets };
  }

  const requestReveal = useSaveBarReveal(resolveStageFieldReveal);

  function onFieldPresentationReady(key: string) {
    if (!armedStageReveal.current && !fieldEdit.current) return;

    // The child reports before the parent's passive effect reconciles the committed draft.
    queueMicrotask(() => {
      const request = armedStageReveal.current;
      if (request?.key !== key || request.source !== fieldErrorSource || deferErrorPresentation
        || autosavePauseRef.current?.reason === 'leave' || !flowRef.current) return;

      armedStageReveal.current = null;
      const fields = pendingFieldErrors.current.get(key);
      if (!fields?.size) return;

      const presentation = resolveStageFieldReveal({ ...request, fields });
      if (!presentation?.targets.length) return;
      const shownFields = new Set(presentation.targets.map(stageAlertField));
      const presented = new Set([...fields].filter((field) => shownFields.has(field)));
      for (const field of presented) fields.delete(field);
      if (fields.size === 0) pendingFieldErrors.current.delete(key);
      requestReveal({ ...request, fields: presented }, true);
    });
  }

  const reconcilePendingFieldErrors = useEffectEvent(() => {
    for (const [key, fields] of pendingFieldErrors.current) {
      const errors = stageErrorsByKey.get(key);
      for (const field of fields) {
        if (!errors?.some((error) => error.field === field)) fields.delete(field);
      }
      if (fields.size === 0) pendingFieldErrors.current.delete(key);
    }
    const armed = armedStageReveal.current;
    if (armed && (armed.source !== fieldErrorSource || armed.key !== selectedStage?.clientKey
      || deferErrorPresentation || !pendingFieldErrors.current.has(armed.key))) {
      armedStageReveal.current = null;
    }

    const edit = fieldEdit.current;
    fieldEdit.current = null;
    const editedKeys = new Set<string>();
    if (edit?.stages === stages && edit.source === fieldErrorSource && edit.baseline === baseline) {
      for (const { clientKey, field } of edit.errors) {
        if (clientKey === null || !stageErrorsByKey.get(clientKey)?.some((error) => error.field === field)) continue;
        const fields = pendingFieldErrors.current.get(clientKey) ?? new Set<FieldError>();
        fields.add(field);
        pendingFieldErrors.current.set(clientKey, fields);
        editedKeys.add(clientKey);
      }
    }
    if (selectedStage && editedKeys.has(selectedStage.clientKey) && !deferErrorPresentation
      && autosavePauseRef.current?.reason !== 'leave') {
      armedStageReveal.current = { key: selectedStage.clientKey, source: fieldErrorSource };
    }

    return firstErrorStage && editedKeys.has(firstErrorStage.clientKey)
      ? { key: firstErrorStage.clientKey, source: fieldErrorSource }
      : null;
  });

  useEffect(() => {
    const autoSelectedReveal = reconcilePendingFieldErrors();
    // Only a committed disappearance resets a field's first presentation.
    for (const [key, fields] of presentedAdvancedErrors.current) {
      const errors = stageErrorsByKey.get(key);
      for (const field of fields) {
        if (!errors?.some((error) => error.field === field)) fields.delete(field);
      }
      if (fields.size === 0) presentedAdvancedErrors.current.delete(key);
    }

    if (firstErrorStage === undefined) {
      autoSelectError.current = 'no-errors';
    } else if (selectedStage !== null) {
      autoSelectError.current = 'handled';
    } else {
      if (autoSelectError.current === 'no-errors') autoSelectError.current = 'waiting';
      // F1c keeps autosave paused after confirming navigation, until unmount.
      if (autoSelectError.current === 'waiting' && !deferErrorPresentation && autosavePauseRef.current?.reason !== 'leave') {
        autoSelectError.current = 'handled';
        if (autoSelectedReveal) armedStageReveal.current = autoSelectedReveal;
        setSelectedKey(firstErrorStage.clientKey);
      }
    }
  }, [deferErrorPresentation, firstErrorStage, selectedStage, stageErrorsByKey]);

  function selectStageManually(key: string | null) {
    if (firstErrorStage !== undefined) autoSelectError.current = 'handled';
    setSelectedKey(key);
  }

  function editPreviousAdvance() {
    const source = stages[selectedIndex - 1];
    if (source === undefined || inlineEditorLocked) return;
    advanceFocusKey.current = source.clientKey;
    selectStageManually(source.clientKey);
  }

  function presentAdvancedErrors(key: string, fields: readonly StagePlanError['field'][]) {
    if (deferErrorPresentation || autosavePauseRef.current?.reason === 'leave') return false;
    const presented = presentedAdvancedErrors.current.get(key) ?? new Set<StagePlanError['field']>();
    const sizeBefore = presented.size;
    for (const field of fields) presented.add(field);
    presentedAdvancedErrors.current.set(key, presented);
    return presented.size > sizeBefore;
  }

  const deletingStage = stages.find((s) => s.clientKey === deletingClientKey) ?? null;
  const deletingLocalStage = deletingLastStage && deletingStage !== null && isLocalOnlyStage(deletingStage, baseline);
  const deletePending = deletingLastStage && (saveInFlight || templateFlowBusy);

  // For StageExpansion / draw details below card 1
  const detailIndex = selectedIndex >= 0 ? selectedIndex : (stages.length > 0 ? 0 : -1);
  const detailStage = detailIndex >= 0 ? stages[detailIndex] : null;
  const detailExpansion = detailStage?.existingStageId
    ? props.stageExpansions?.[detailStage.existingStageId]
    : undefined;
  const hasDetailCard = detailStage !== null && (
    detailExpansion !== undefined
    || (detailStage.existingStageId !== null
      && (detailStage.existingStageId === props.redrawData?.stageId
        || detailStage.existingStageId === props.adjustmentData?.stageId))
  );

  // Determine 475–481 badge & lock state
  const isComplete = stages.length > 0 && planValid;
  const lockTitle = lockFromAction === 'locked' ? '賽制已鎖定' : props.isPublished || lockFromAction === 'published'
    ? '賽事已發布，完整規劃已鎖定'
    : props.eventStarted || lockFromAction === 'event_started'
      ? '已有比賽開始或紀錄比分，完整規劃已鎖定'
      : props.hasScheduledMatches === false
        ? '已完成抽籤，完整規劃已鎖定'
        : '已有賽程，完整規劃已鎖定';
  const lockBody = lockedSettingsDraft ? '請先捨棄尚未儲存的修改，再修改階段名稱。' : '目前只可修改階段名稱，以及尚無比分階段的比序。';

  // Bottom bar state & Next button lock
  const canProceedNext = !dirty
    && autosaveStatus.kind === 'saved'
    && stages.length > 0
    && planValid && !templateFlowBusy && !templateConflict;
  const nextShortLabel = nextStageTarget?.label ?? '產生賽程';
  const nextHref = nextStageTarget?.href ?? `/t/${props.tournamentId}?step=generate`;

  const confirmSpec = pendingConfirmImpact !== null
    ? buildPlanConfirmSheetFromImpact(props.divisionName, pendingConfirmImpact, baseline.stages)
    : null;

  const crossApplySpec = crossApplyConfirm !== null
    ? buildCrossApplyConfirmSpec({
        sourceDivisionName: crossApplyConfirm.sourceDivisionName,
        targetDivisionName: props.divisionName,
        targetRosterCount: effectiveRosterCount,
        preview: crossApplyConfirm.preview,
        baselineStages: baseline.stages,
      })
    : null;

  return (
    <section
      id="stage-plan-editor"
      data-f6-workspace
      className={styles.root}
      aria-label={`${props.divisionName}賽制編輯`}
      onPointerMove={drag ? moveDrag : undefined}
      onPointerUp={drag ? endDrag : undefined}
      onPointerCancel={() => setDrag(null)}
    >
      <StagePlanSession
        tournamentId={props.tournamentId}
        divisionId={props.divisionId}
        dirty={dirty}
        locked={effectiveLocked || templateFlowBusy || replacingPlan}
        hasScheduledMatches={props.locked && props.hasScheduledMatches === false ? false : true}
        isPublished={props.isPublished}
        previewOnly={props.previewOnly ?? false}
        leaveHref={leaveHref}
        leaveOutcome={leaveOutcome}
        saveInFlight={saveInFlight}
        storageWarning={storageWarning}
        setStorageWarning={setStorageWarning}
        onRestore={(saved) => {
          if (drawTargetRef.current !== null || crossApplyRef.current === 'apply'
            || saved.baseline === null || !sameDivisionState(saved.baseline, baselineRef.current)) return false;

          draftChangeRef.current += 1;
          crossApplyConfirmRef.current = null;
          setCrossApplyConfirm(null);
          setSyncInfo(null);
          const restoredStages = clearFullBracketByeRules(
            normalizeAdvanceCounts(cloneStages(saved.draft.stages)), saved.baseline.stages, planRosterCount,
          );
          quickSetupDraftRef.current = null;
          saveBaselineOverrideRef.current = null;
          baselineRef.current = saved.baseline;
          latestStagesRef.current = restoredStages;
          setBaseline(saved.baseline);
          setStages(restoredStages);
          setSelectedKey((key) => {
            if (key === null || restoredStages.some((stage) => stage.clientKey === key)) return key;
            const id = stages.find((stage) => stage.clientKey === key)?.existingStageId;
            return id ? restoredStages.find((stage) => stage.existingStageId === id)?.clientKey ?? null : null;
          });
          setRevision(saved.draft.expectedRevision);
          setPlanDirty(true);
          setActivePreset(null);
          scheduleAutosave(restoredStages);
          return true;
        }}
        onCancelLeave={() => {
          setLeaveHref(null);
          resumeAutosave('leave');
        }}
        onDiscardLeave={() => {
          if (leaveHref === null) return;
          if (autoSelectError.current === 'waiting') autoSelectError.current = 'handled';
          setPlanDirty(false);
          setPendingConfirmImpact(null);
          router.push(leaveHref);
          setLeaveHref(null);
        }}
      />

      {/* Page Header (.ph) */}
      <header className={styles.ph}>
        <h2>{props.divisionName}</h2>
        <span className={styles.n}>
          {props.rosterCountUnknown ? '隊數未定' : `${effectiveRosterCount.toLocaleString('zh-TW')} 隊`}
        </span>
        {previewTemplate === null && <SegmentedControl
          role="tablist"
          aria-label="設定與摘要切換"
          tone="ink"
          size="sm"
          value={activeTab}
          options={[
            { value: 'setup', label: '設定' },
            { value: 'summary', label: '摘要' },
          ]}
          onChange={(val: string) => setActiveTab(val as StageEditorTab)}
        />}
        <span className={styles.sp} />
        {isComplete ? (
          <Badge tone="success" variant="soft" size="md">
            <Icon name="check" size={14} />
            完成
          </Badge>
        ) : (
          <Badge tone="neutral" variant="soft" size="md">
            未完成{previewTemplate !== null && effectiveRosterCount === 0 ? ' · 尚無隊伍' : stages.length === 0 ? ' · 尚無階段' : ''}
          </Badge>
        )}
      </header>

      {effectiveLocked && (
        <aside className={styles.lockedNotice} aria-label="階段規劃已鎖定">
          <Icon name="lock" size={18} />
          <div>
            <strong>{lockTitle}</strong>
            <p>{lockBody}</p>
            {lockedSettingsDraft && (
              <Button type="button" variant="secondary" size="sm" disabled={planWriteBusy} onClick={() => {
                if (!inFlightRef.current) {
                  const latest = props.baseline;
                  handleCancelStructuralConfirm(latest && latest.revision >= baselineRef.current.revision ? latest : undefined);
                }
              }}>
                捨棄修改
              </Button>
            )}
            {!lockedSettingsDraft && dirty && !saveInFlight && !operationConflict
              && (autosaveStatus.kind === 'locked' || autosaveStatus.kind === 'dirty') && (
              <Button type="button" variant="secondary" size="sm" onClick={() => { void runSave(); }}>儲存名稱</Button>
            )}
          </div>
        </aside>
      )}

      {autosaveStatus.kind === 'conflict' && (
        <Callout
          tone="warning"
          title="內容已有其他修改"
          body="其他分頁或裝置已更新這個組別的賽制規劃。重新整理後即可取得最新內容。"
          action={(
            <Button
              type="button"
              variant="secondary"
              size="sm"
              iconLeft="refresh-cw"
              onClick={() => {
                clearSessionBackup();
                setPlanDirty(false);
                if (typeof window !== 'undefined') window.location.reload();
              }}
            >
              重新整理
            </Button>
          )}
        />
      )}

      {structureNotice !== null && (
        <Callout tone="info" body={structureNotice} />
      )}

      {showSavingAboveEditor && <SavingStatus />}
      {draftPresentation.showWarning && (
        <Callout tone="warning" body={draftBlockReason} action={draftPresentation.showDiscard && (
          <Button type="button" variant="secondary" size="sm" disabled={planWriteBusy}
            onClick={() => { if (!inFlightRef.current) handleCancelStructuralConfirm(); }}>
            捨棄修改
          </Button>
        )} />
      )}
      {crossApplyNotice !== null && (
        <Callout tone="danger" body={crossApplyNotice} />
      )}

      {quickSetupError !== null && <Callout tone="danger" body={quickSetupError} />}
      {templateError !== null && (
        <Callout tone={templateConflict ? 'warning' : 'danger'} body={templateError} action={templateConflict && (
          <Button type="button" variant="secondary" size="sm" iconLeft="refresh-cw" onClick={() => window.location.reload()}>
            重新整理
          </Button>
        )} />
      )}

      {activeTab === 'summary' && previewTemplate === null ? (
        <StageSummaryTab
          divisionId={props.divisionId}
          divisionName={props.divisionName}
          tournamentName={props.tournamentName}
          rosterCount={props.rosterCount}
          stages={stages}
        />
      ) : (
        <>
          <section className={`${styles.card} ${styles.cardOverflowVisible}`} aria-labelledby="stage-plan-heading">
            <div className={styles.ch}>
              <span className={styles.num}>1</span>
              <h3 id="stage-plan-heading">設定賽制</h3>
              <span className={styles.sp} />
              {(hasPlan || hasCrossApply) && (
                <div ref={applyMenuWrapRef} className={styles.mw}>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    iconRight="chevron-down"
                    disabled={quickSetupBusy || draftPresentation.showSaving}
                    aria-haspopup="menu"
                    aria-expanded={applyMenuOpen}
                    onKeyDown={(event) => {
                      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
                      event.preventDefault();
                      setApplyMenuOpen(true);
                    }}
                    onClick={() => {
                      setApplyMenuOpen((prev) => {
                        if (prev) setApplyMenuView('root');
                        return !prev;
                      });
                    }}
                  >
                    套用賽制
                  </Button>
                  {applyMenuOpen && applyMenuView === 'divisions' && props.crossApplyDivisions ? (
                    <div
                      role="menu"
                      aria-label="套用賽制選單"
                      className={styles.menuDivShell}
                      onKeyDown={(event) => {
                        if (event.key === 'Escape') {
                          event.preventDefault();
                          setApplyMenuOpen(false);
                          setApplyMenuView('root');
                          return;
                        }
                        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
                        const items = Array.from(
                          event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not([disabled])'),
                        );
                        if (items.length === 0) return;
                        const idx = items.indexOf(document.activeElement as HTMLButtonElement);
                        let nextIdx = 0;
                        if (event.key === 'ArrowDown') nextIdx = idx >= 0 ? (idx + 1) % items.length : 0;
                        else if (event.key === 'ArrowUp') nextIdx = idx >= 0 ? (idx - 1 + items.length) % items.length : items.length - 1;
                        else if (event.key === 'End') nextIdx = items.length - 1;
                        event.preventDefault();
                        items[nextIdx].focus();
                      }}
                    >
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        role="menuitem"
                        className={styles.menuBackBtn}
                        onClick={() => setApplyMenuView('root')}
                      >
                        <Icon name="chevron-left" size={16} />
                        <span>套用其他組別的賽制</span>
                      </Button>
                      <hr role="separator" className={styles.menuDivider} />
                      <div className={styles.menuDivScroll} data-cross-apply-list="true">
                        {props.crossApplyDivisions.map((divOption) => (
                          <Button
                            key={divOption.id}
                            variant="ghost"
                            size="sm"
                            type="button"
                            role="menuitem"
                            disabled={!divOption.hasStages || policy.addDisabled || operationBlockReason !== undefined}
                            className={styles.menuDivItem}
                            onClick={() => {
                              setApplyMenuOpen(false);
                              setApplyMenuView('root');
                              void startCrossApply(divOption);
                            }}
                          >
                            <span className={styles.menuDivName}>{divOption.name}</span>
                            <span className={styles.menuDivSummary}>{divOption.stageSummary}</span>
                          </Button>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <Menu
                      open={applyMenuOpen}
                      width={220}
                      className={styles.menuPopover}
                      aria-label="套用賽制選單"
                      onClose={() => {
                        setApplyMenuOpen(false);
                        setApplyMenuView('root');
                        applyMenuWrapRef.current?.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')?.focus();
                      }}
                      items={[
                        ...(hasPlan ? [{
                          id: 'from-template',
                          label: '更換範本',
                          icon: 'layout-grid',
                          disabled: effectiveLocked || policy.addDisabled,
                          onSelect: () => {
                            setPresetsOpen(true);
                            setApplyMenuOpen(false);
                            setApplyMenuView('root');
                            applyMenuWrapRef.current?.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')?.focus();
                          },
                        }] : []),
                        ...(previewTemplate !== null ? [] : props.crossApplyDivisions && props.crossApplyDivisions.length > 0
                          ? [{
                              id: 'cross-division',
                              label: '套用其他組別的賽制',
                              icon: 'copy',
                              disabled: policy.addDisabled || operationBlockReason !== undefined,
                              onSelect: () => {
                                if (!canStartPlanOperation()) return;
                                setApplyMenuView('divisions');
                              },
                            }]
                          : props.onOpenCrossApply
                            ? [{
                                id: 'cross-division',
                                label: '套用其他組別的賽制',
                                icon: 'copy',
                                disabled: policy.addDisabled || operationBlockReason !== undefined,
                                onSelect: () => {
                                  if (!canStartPlanOperation()) return;
                                  setApplyMenuOpen(false);
                                  setApplyMenuView('root');
                                  props.onOpenCrossApply?.();
                                },
                              }]
                            : []),
                      ]}
                    />
                  )}
                </div>
              )}
            </div>
            <div className={styles.cb}>
              {showRecompute && (
                <Callout
                  tone="info"
                  icon="refresh-cw"
                  style={{ padding: 'var(--space-3) var(--space-4)', alignItems: 'center' }}
                  body={(
                    <div className={styles.syncCalloutBody}>
                      <span>{recomputeLayout === null
                        ? `目前 ${effectiveRosterCount} 隊，套用時為 ${recomputeFromCount} 隊。`
                        : `目前 ${effectiveRosterCount} 隊（套用時 ${recomputeFromCount} 隊），可改為分 ${recomputeLayout.groupCount} 組、${recomputeLayout.knockoutSize} 強。`}</span>
                      <div className={styles.quickSetupActions}>
                        <Button type="button" variant="secondary" size="sm" disabled={quickSetupBusy || dirty} onClick={recomputeForCurrentRoster}>
                          依目前隊數重新計算
                        </Button>
                        <Button type="button" variant="ghost" size="sm" disabled={quickSetupBusy || dirty} onClick={dismissRecompute}>
                          不用調整
                        </Button>
                      </div>
                    </div>
                  )}
                />
              )}
              <StageFlowDiagram
                stages={stages}
                previewStages={preview.stages}
                rosterCount={effectiveRosterCount}
                rosterCountUnknown={props.rosterCountUnknown}
                totalMatches={totalMatches}
                selectedClientKey={selectedStage?.clientKey ?? null}
                locked={inlineEditorLocked}
                addDisabled={policy.addDisabled}
                busy={templateControlsDisabled}
                syncInfo={syncInfo}
                presetsOpen={presetsOpen || !hasPlan}
                hasExistingPlan={hasPlan}
                activePreset={activePreset}
                readOnlyPreview={previewDraft === null || (pendingTemplateFailed && presetsOpen) ? undefined : {
                  stages: previewDraft.stages,
                  estimatedTeamCount: props.quickSetup?.estimatedTeamCount ?? null,
                  hasTeams: effectiveRosterCount > 0,
                }}
                onClear={hasPlan ? requestClear : undefined}
                mainPresets={previewTemplate === null || pendingTemplateFailed ? mainPresets : mainPresets.slice(0, STAGE_TEMPLATES.length)}
                morePresets={MORE_PRESETS}
                formatCards={FORMAT_CARDS}
                draggingFormatKey={drag?.moved ? drag.item.card.key : null}
                activeInsertAt={drag?.moved ? drag.insertAt : null}
                hasSwissStage={preview.stages.some((s) => s.config.format === 'swiss')}
                flowRef={flowRef}
                onTogglePresetsOpen={setPresetsOpen}
                onChoosePreset={choosePreset}
                onStartFormatDrag={(e, card) => startFormatDrag(e, { kind: 'format', card })}
                onInsertFormatCard={(card) => {
                  if (suppressClick.current) {
                    suppressClick.current = false;
                    return;
                  }
                  if (stages.length > 0 || pendingTemplateFailed) choosePreset(formatPresetKey(card));
                  else insertFormatCard(card);
                }}
                onSelectStage={(clientKey) => {
                  const key = selectedKey === clientKey ? null : clientKey;
                  armedStageReveal.current = key !== null && pendingFieldErrors.current.has(key)
                    ? { key, source: fieldErrorSource }
                    : null;
                  selectStageManually(key);
                }}
                onAddNextStage={addNextStage}
                onUndoSync={() => {
                  if (syncInfo === null) return;
                  const restored = undoStages(syncInfo, latestStagesRef.current);
                  setSyncInfo(null);
                  if (restored !== null) commitStages(restored, { clearSync: true });
                }}
              />
            </div>

            {selectedStage !== null && (
              <StageInlineEditor
                key={`${selectedStage.clientKey}-${cancelGeneration}`}
                stage={selectedStage}
                stageIndex={selectedIndex}
                stages={stages}
                storedStage={storedBaselineStages.find(
                  (s) => s.existingStageId !== null && s.existingStageId === selectedStage.existingStageId,
                )}
                rosterCount={effectiveRosterCount}
                entrantCount={preview.stages[selectedIndex]?.entrantCount ?? null}
                rankingConfig={preview.stages[selectedIndex]?.config}
                locked={effectiveLocked || templateFlowBusy || replacingPlan}
                hasScores={selectedStageHasScores}
                tiebreakEditableWhileLocked={tiebreakEditableWhileLocked}
                onSaveTiebreakRuleWhileLocked={saveTiebreakWhileLocked}
                nameDisabled={lockedSettingsDraft || templateFlowBusy || replacingPlan || (effectiveLocked && saveInFlight) || tiebreakSaving}
                deleteDisabled={policy.deleteDisabled}
                syncedFields={syncInfo?.fieldsByStage[selectedStage.clientKey] ?? []}
                stageError={stageErrorsByKey.get(selectedStage.clientKey)?.[0] ?? null}
                stageErrors={stageErrorsByKey.get(selectedStage.clientKey)}
                onEditPreviousAdvance={selectedIndex > 0 && !inlineEditorLocked ? editPreviousAdvance : undefined}
                otherErrorStages={errorStages.filter((stage) => stage.clientKey !== selectedStage.clientKey)}
                onPresentAdvancedErrors={(fields) => presentAdvancedErrors(selectedStage.clientKey, fields)}
                onFieldPresentationReady={() => onFieldPresentationReady(selectedStage.clientKey)}
                defaultAdvancedOpen={props.initialAdvancedOpen ?? false}
                onChangeStage={(nextStage, opts) => {
                  const nextStages = latestStagesRef.current.map((s) => (s.clientKey === selectedStage.clientKey ? nextStage : s));
                  commitStages(nextStages, {
                    editedIndex: selectedIndex,
                    trackSync: opts?.syncDownstream ?? false,
                  });
                }}
                onMoveStage={(offset) => moveStage(selectedIndex, offset)}
                onRequestDelete={() => requestDeleteStage(selectedStage)}
                onCollapse={() => selectStageManually(null)}
              />
            )}
          </section>

          {lastStage !== undefined
            && props.awardSlot !== undefined
            && (
              (lastStage.existingStageId !== null && props.awardSlot.stageId === lastStage.existingStageId)
              || props.awardSlot.stageId === '__specimen__'
            ) && (
              <section className={styles.card} aria-label="頒獎名額設定">
                {props.awardSlot.node}
              </section>
          )}

          {stages.length > 0 && props.drawPanel !== undefined && props.drawPanel.rows.length > 0 ? (() => {
            const panel = props.drawPanel;
            const firstRow = panel.rows[0];
            const firstVerdict = deriveStageDrawRowVerdict({
              stage: firstRow.stage,
              stageIndex: 0,
              teamCount: panel.teams.length,
              hasDraw: firstRow.draw !== undefined,
              hasEntries: firstRow.entries.some((e) => e.stageId === firstRow.stage.id),
              hasMatches: firstRow.matches.length > 0,
              beforeScheduleSetupDrawState: firstRow.drawState,
            });
            const drawActionStage = panel.stages.find(
              (s) => s.id === props.adjustmentData?.stageId || s.id === props.redrawData?.stageId,
            ) ?? panel.stages[0];
            return (
              <section id="stage-plan-detail" className={styles.card} aria-labelledby="stage-plan-detail-heading">
                <div className={styles.ch}>
                  <span className={styles.num}>2</span>
                  <h3 id="stage-plan-detail-heading">抽籤</h3>
                  {firstVerdict.status === 'drawn' ? (
                    <Badge tone="success" variant="soft" size="md">
                      <Icon name="check" size={14} />
                      已抽籤
                    </Badge>
                  ) : firstVerdict.stale ? (
                    <Badge tone="warning" variant="soft" size="md">需重新抽籤</Badge>
                  ) : null}
                  <span className={styles.sp} />
                  {drawActionStage && (
                    <div className={styles.expansionActions}>
                      {drawActionStage.id === props.adjustmentData?.stageId && (
                        <StageAdjustDialog
                          tournamentId={props.tournamentId}
                          divisionId={props.divisionId}
                          stageName={drawActionStage.name}
                          stages={stagesForLabels}
                          data={props.adjustmentData}
                          guard={drawGuard}
                          published={props.isPublished ?? false}
                          triggerLabel="手動調整"
                          onSuccess={(count) =>
                            setStructureNotice(
                              props.adjustmentData?.beforeSchedule
                                ? '已儲存手動調整；尚未產生賽程，產生時會使用這份抽籤。'
                                : `已調整籤位，並重新排定 ${count} 場。`,
                            )
                          }
                        />
                      )}
                      {drawActionStage.id === props.redrawData?.stageId && (
                        <StageRedrawDialog
                          tournamentId={props.tournamentId}
                          divisionId={props.divisionId}
                          stageName={drawActionStage.name}
                          stages={stagesForLabels}
                          data={props.redrawData}
                          guard={drawGuard}
                          published={props.isPublished ?? false}
                          onSuccess={(event) => setStructureNotice(drawNotice(event, 'beforeSchedule' in props.redrawData!))}
                        />
                      )}
                    </div>
                  )}
                </div>
                <div>
                  {panel.rows.map((row, idx) => (
                    <StageDrawRow
                      key={row.stage.id}
                      tournamentId={props.tournamentId}
                      divisionOrder={currentFlowDivision?.divisionOrder ?? null}
                      stageIndex={idx}
                      stages={panel.stages}
                      teams={panel.teams}
                      row={row}
                      rosterWarning={idx === 0 && effectiveRosterConfirmed === false && !props.hasScheduledMatches && <Callout
                        tone="warning" iconSize={16}
                        title={firstVerdict.status === 'drawn'
                          ? `${props.divisionName}名單尚未確認。之後增減隊伍需重新抽籤。`
                          : `${props.divisionName}名單尚未確認。可以先抽籤，之後增減隊伍要重新抽。`}
                        action={<Link href={`/t/${props.tournamentId}/d/${props.divisionId}/teams`} className={styles.rosterLinkBtn}>
                          去確認名單 <Icon name="chevron-right" size={14} />
                        </Link>} />}
                    />
                  ))}
                </div>
              </section>
            );
          })() : hasDetailCard && detailStage !== null && (
            <section id="stage-plan-detail" className={styles.card} aria-labelledby="stage-plan-detail-heading">
              <div className={styles.ch}>
                <span className={styles.num}>2</span>
                <h3 id="stage-plan-detail-heading">抽籤</h3>
                <span className={styles.sp} />
                {detailStage.existingStageId !== null && (
                  <div className={styles.expansionActions}>
                    {detailStage.existingStageId === props.adjustmentData?.stageId && (
                      <StageAdjustDialog
                        tournamentId={props.tournamentId}
                        divisionId={props.divisionId}
                        stageName={detailStage.name}
                        stages={stagesForLabels}
                        data={props.adjustmentData}
                        guard={drawGuard}
                        published={props.isPublished ?? false}
                        triggerLabel="手動調整"
                        onSuccess={(count) =>
                          setStructureNotice(
                            props.adjustmentData?.beforeSchedule
                              ? '已儲存手動調整；尚未產生賽程，產生時會使用這份抽籤。'
                              : `已調整籤位，並重新排定 ${count} 場。`,
                          )
                        }
                      />
                    )}
                    {detailStage.existingStageId === props.redrawData?.stageId && (
                      <StageRedrawDialog
                        tournamentId={props.tournamentId}
                        divisionId={props.divisionId}
                        stageName={detailStage.name}
                        stages={stagesForLabels}
                        data={props.redrawData}
                        guard={drawGuard}
                        published={props.isPublished ?? false}
                        onSuccess={(event) => setStructureNotice(drawNotice(event, 'beforeSchedule' in props.redrawData!))}
                      />
                    )}
                  </div>
                )}
              </div>
              <div className={styles.cb}>
                {detailExpansion ?? (
                  <p className={styles.noDraw}>
                    尚未抽籤。到「產生賽程」產生整場賽事賽程時會一併抽籤，之後可在這裡查看各組隊伍與調整籤位。
                  </p>
                )}
              </div>
            </section>
          )}
        </>
      )}

      {previewTemplate === null && (
        <footer className={styles.nb} data-f6-save-bar aria-label="儲存狀態與下一步">
          {autosaveStatus.kind === 'saved' && !templateFlowBusy && (
            <span className={`${styles.sv} ${styles.svSaved}`} role="status">
              <Icon name="check" size={16} color="var(--success)" />
              <span>
                已自動儲存
                {autosaveStatus.clearedDrawCount > 0 && ' · 已清除抽籤'}
              </span>
            </span>
          )}
          {!showSavingAboveEditor && (draftPresentation.showSaving || autosaveStatus.kind === 'saving' || templateFlowBusy) && (
            <SavingStatus />
          )}
          {autosaveStatus.kind === 'dirty' && !draftPresentation.showSaving && (
            <span className={`${styles.sv} ${styles.svPending}`} role="status">
              <span className={styles.pendingDot} aria-hidden="true" />
              <span>
                尚未儲存
                {autosaveStatus.issueCount > 0 ? `（${autosaveStatus.issueCount} 項待修正）` : ''}
              </span>
            </span>
          )}
          {autosaveStatus.kind === 'needs_confirmation' && (
            <>
              <span className={`${styles.sv} ${styles.svPending}`} role="status">
                <span className={styles.pendingDot} aria-hidden="true" />
                <span>尚未儲存</span>
              </span>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => {
                  void runSave();
                }}
              >
                儲存並確認修改
              </Button>
            </>
          )}
          {autosaveStatus.kind === 'error' && (
            <>
              <span className={`${styles.sv} ${styles.svError}`} role="alert">
                <Icon name="triangle-alert" size={16} />
                <span>{autosaveStatus.message === STAGE_HAS_SCORES_ERROR ? STAGE_HAS_SCORES_ERROR : '無法儲存'}</span>
              </span>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => {
                  void runSave();
                }}
              >
                重試
              </Button>
            </>
          )}
          {autosaveStatus.kind === 'conflict' && (
            <>
              <span className={`${styles.sv} ${styles.svError}`} role="alert">
                <Icon name="triangle-alert" size={16} />
                <span>內容已於其他分頁更新</span>
              </span>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => {
                  clearSessionBackup();
                  if (typeof window !== 'undefined') window.location.reload();
                }}
              >
                重新整理
              </Button>
            </>
          )}
          {autosaveStatus.kind === 'locked' && (
            <span className={styles.sv} role="status">
              <Icon name="lock" size={16} />
              <span>
                {autosaveStatus.reason === 'published'
                  ? '賽事已發布，只可修改階段名稱與尚無比分階段的比序'
                  : '已有比賽開始或有比分，只可修改階段名稱與尚無比分階段的比序'}
              </span>
            </span>
          )}

          <span className={styles.sp} />

          {!props.previewOnly && canProceedNext ? (
            <FlowNextLink href={nextHref} label={nextShortLabel} truncateLabel />
          ) : (
            <Button
              type="button"
              variant="primary"
              disabled={!canProceedNext || props.previewOnly}
              iconRight="arrow-right"
              className={styles.nextButton}
            >
              <span>下一步：{nextShortLabel}</span>
            </Button>
          )}
        </footer>
      )}

      {drag?.moved && (
        <div className={styles.dragGhost} style={{ left: drag.x + 12, top: drag.y + 12 }} aria-hidden="true">
          {drag.item.card.label}
        </div>
      )}

      {/* 494 Structural Change Confirmation Sheet */}
      {productConfirmationSettled && !effectiveLocked && templateConfirmation !== null && (
        <StageTemplateConfirmDialog
          confirmation={templateConfirmation}
          divisionName={props.divisionName}
          stages={baseline.stages}
          lockedMatchCount={props.lockedMatchCount}
          busy={templateFlowBusy}
          onClose={() => {
            setTemplateConfirmation(null);
            if (confirmingLastStageClear) resumeAutosave('delete');
          }}
          onConfirm={() => {
            if (templateConfirmation.kind === 'clear') {
              void clearPlan(templateConfirmation.impact, templateConfirmation.deletingClientKey);
            } else {
              setTemplateConfirmation(null);
              if (templateConfirmation.preset === 'custom') void clearPlan(emptyPlanImpact(templateConfirmation.baseline));
              else applyPreset(templateConfirmation.preset, templateConfirmation.baseline);
            }
          }}
        />
      )}
      {productConfirmationSettled && !effectiveLocked && !confirmingLastStageClear
        && confirmSpec !== null && pendingConfirmImpact !== null && (
        <ConfirmDialog
          variant="sheet"
          open
          level={confirmSpec.level}
          title={confirmSpec.title}
          body={confirmSpec.body}
          impacts={withLockedMatchImpact(confirmSpec.impacts, pendingConfirmImpact.clearedMatchCount > 0 ? props.lockedMatchCount : 0)}
          checkLabel={confirmSpec.checkLabel}
          confirmLabel={confirmSpec.confirmLabel}
          danger={confirmSpec.danger}
          busy={autosaveStatus.kind === 'saving'}
          onConfirm={() => {
            const impact = pendingConfirmImpact;
            void runSave(impact);
          }}
          onClose={() => handleCancelStructuralConfirm()}
        />
      )}

      {/* 494 Cross-Division Apply Confirmation Sheet */}
      {crossApplyConfirm !== null && crossApplySpec !== null && !effectiveLocked && (
        <ConfirmDialog
          variant="sheet" nativeCheckbox
          open
          inline={crossApplyConfirm.inline}
          resetKey={crossApplyConfirm.sourceDivisionId}
          level={crossApplySpec.level}
          title={crossApplySpec.title}
          impacts={withLockedMatchImpact(crossApplySpec.impacts,
            crossApplyConfirm.preview.impact.clearedMatchCount > 0 ? props.lockedMatchCount : 0)}
          confirmLabel={crossApplySpec.confirmLabel}
          danger={crossApplySpec.danger}
          busy={crossApplyBusy}
          confirmDisabled={operationBlockReason !== undefined}
          error={crossApplyConfirm.error}
          onConfirm={() => {
            void executeCrossApply(
              crossApplyConfirm.sourceDivisionId,
              crossApplyConfirm.sourceDivisionName,
              crossApplyConfirm.preview.impact,
            );
          }}
          onClose={() => {
            if (!crossApplyBusy) {
              crossApplyConfirmRef.current = null;
              setCrossApplyConfirm(null);
            }
          }}
        />
      )}

      {/* Stage Delete Confirmation Dialog */}
      <ProductDialog compactControls
        open={deletingStage !== null && !effectiveLocked}
        pending={deletePending}
        onClose={cancelDeleteStage}
        title={deletingLastStage
          ? deletingLocalStage ? '刪除尚未儲存的階段？' : '清空這個組別的賽制？'
          : deletingStage === null ? '刪除階段' : `刪除「${deletingStage.name || '未命名階段'}」？`}
        footer={(
          <>
            <Button type="button" variant="secondary" disabled={deletePending} onClick={cancelDeleteStage}>
              取消
            </Button>
            <Button
              type="button"
              variant="danger"
              disabled={deletePending}
              onClick={() => {
                if (deletingStage === null) return;
                if (deletingLastStage) void clearPlan(undefined, deletingStage.clientKey);
                else {
                  removeStage(deletingStage.clientKey);
                  setDeletingClientKey(null);
                }
              }}
            >
              {deletingLastStage && !deletingLocalStage ? '清空賽制' : '確認刪除'}
            </Button>
          </>
        )}
      >
        {deletingStage !== null && (
          <div className={styles.sideBody}>
            {deletingLastStage ? (
              <p>{deletePending ? '儲存中…' : deletingLocalStage ? '會清除這個組別的本機草稿。' : '會刪除唯一的階段。'}</p>
            ) : (
              <>
                <p>確定刪除「{deletingStage.name || '未命名階段'}」嗎？</p>
                <p className={styles.deleteNote}>
                  後續階段會自動往前遞補順序，並自動儲存這項修改。
                </p>
              </>
            )}
          </div>
        )}
      </ProductDialog>
    </section>
  );
}
