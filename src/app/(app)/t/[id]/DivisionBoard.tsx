'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Callout, Button, Icon } from '@/ds';
import {
  divisionAfterDelete,
  divisionsStepHref,
  nextPlaceholderDivisionName,
  type DivisionDraft,
} from '@/lib/divisions/board';
import {
  allocationRevisionFrom,
  isAllocationRevision,
  reduceAllocationRevision,
  type AllocationRevision,
  type DivisionWrite,
} from '@/lib/divisions/allocation-revision';
import {
  DivisionDraftContext, DivisionDraftRegistry, DivisionDraftStore, divisionNavigationLink,
  type DivisionEditorNavigation,
} from '@/lib/divisions/draft-scope';
import { divisionTeamsPath } from '@/lib/divisions/routing';
import type { Court, Division, EventDay } from '@/lib/divisions/types';
import { publishedSettingsPolicy } from '@/lib/published-settings';
import {
  addDivision,
  copyDivision,
  type ResourceWriteState,
} from './resource-actions';
import { DivisionEditor, type DivisionSavePhase } from './divisions/DivisionEditor';
import { DivisionRailPanel } from './divisions/DivisionRailPanel';
import styles from './divisions/DivisionWorkspace.module.css';
import feedback from '../../feedback.module.css';

const IDLE_STATUS = { divisionId: null, phase: 'idle', notice: null } as const;

interface SaveStatus {
  divisionId: string | null;
  phase: DivisionSavePhase;
  notice: string | null;
}

const INITIAL: ResourceWriteState = { error: null, savedAt: null };
const BACKEND_COPY_EXHAUSTED =
  '複本名稱已用完，請先修改幾個複本的名稱後再試。';
const UI_COPY_EXHAUSTED =
  '複本名稱已用完，請先修改幾個複本的名稱後再試。';

function mapCopyError(error: string): string {
  return error === BACKEND_COPY_EXHAUSTED ? UI_COPY_EXHAUSTED : error;
}

export interface DivisionBoardProps {
  tournamentId: string;
  revision: number;
  courts: readonly Court[];
  days: readonly EventDay[];
  divisions: readonly Division[];
  teamCounts: Readonly<Record<string, number>>;
  /** Stage formats in order, e.g.「分組循環 → 單敗淘汰」; absent when no stage exists. */
  formatSummaries: Readonly<Record<string, string>>;
  /** Unstarted matches a changed allocation would clear, per division. */
  unstartedMatchCounts: Readonly<Record<string, number>>;
  lockedMatchCounts?: Readonly<Record<string, number>>;
  isPublished: boolean;
  /** Server-resolved initial selection from `?d=<order>`. */
  selectedDivisionId?: string | null;
  /** Specimen mode renders synthetic state without calling server actions or mutating URLs. */
  specimenMode?: boolean;
  /** Optional callback for specimen state switching. */
  onSpecimenSelect?: (divisionId: string) => void;
  /** Optional initial focus target (used by specimen 469 / 473). */
  initialAutoFocusId?: string | null;
}

export type DivisionSnapshot = Pick<DivisionBoardProps,
  'revision' | 'courts' | 'days' | 'divisions' | 'teamCounts' | 'formatSummaries'
  | 'unstartedMatchCounts' | 'lockedMatchCounts' | 'isPublished'>;

export type EnqueueDivisionWrite = (
  write: DivisionWrite,
  prepare: () => {
    run: () => Promise<ResourceWriteState>;
    sent?: number;
    allocation?: DivisionDraft;
  } | null,
) => Promise<ResourceWriteState | null>;

class DivisionBoardSession {
  readonly version: DivisionDraftStore<AllocationRevision<DivisionSnapshot>>;
  private queue: Promise<unknown> = Promise.resolve();
  private refreshPage: (() => void) | null = null;

  constructor(snapshot: DivisionSnapshot) {
    this.version = new DivisionDraftStore(allocationRevisionFrom(snapshot));
  }

  enqueue<T>(write: () => Promise<T>) {
    const task = this.queue.then(write);
    this.queue = task.then(() => undefined, () => undefined);
    return task;
  }

  attachRefresh(refresh: () => void) {
    this.refreshPage = refresh;
    return () => { this.refreshPage = null; };
  }

  refresh = () => this.refreshPage?.();
}

const currentLocation = () => window.location.pathname + window.location.search;

export function DivisionBoard({
  tournamentId,
  revision,
  courts: incomingCourts,
  days: incomingDays,
  divisions: incomingDivisions,
  teamCounts: incomingTeamCounts,
  formatSummaries: incomingFormatSummaries,
  unstartedMatchCounts: incomingUnstartedMatchCounts,
  lockedMatchCounts: incomingLockedMatchCounts,
  isPublished: incomingIsPublished,
  selectedDivisionId,
  specimenMode = false,
  onSpecimenSelect,
  initialAutoFocusId = null,
}: DivisionBoardProps) {
  const router = useRouter();
  const incoming = useMemo(() => ({
    revision, courts: incomingCourts, days: incomingDays, divisions: incomingDivisions,
    teamCounts: incomingTeamCounts, formatSummaries: incomingFormatSummaries,
    unstartedMatchCounts: incomingUnstartedMatchCounts, lockedMatchCounts: incomingLockedMatchCounts,
    isPublished: incomingIsPublished,
  }), [revision, incomingCourts, incomingDays, incomingDivisions, incomingTeamCounts,
    incomingFormatSummaries, incomingUnstartedMatchCounts, incomingLockedMatchCounts, incomingIsPublished]);
  const scope = useContext(DivisionDraftContext);
  const [registry] = useState(() => scope ?? new DivisionDraftRegistry());
  const [session] = useState(() =>
    registry.boardSession(() => new DivisionBoardSession(incoming)));
  const version = useSyncExternalStore(session.version.subscribe, session.version.get, session.version.get);
  const lifecycle = useRef({ mounted: false, epoch: 0 });

  const updateVersion = useCallback((event: Parameters<typeof reduceAllocationRevision<DivisionSnapshot>>[1]) => {
    session.version.set(reduceAllocationRevision(session.version.get(), event));
  }, [session]);
  useLayoutEffect(() => {
    registry.attachBoard(session);
    const lifetime = lifecycle.current;
    lifetime.mounted = true;
    return () => {
      lifetime.mounted = false;
      lifetime.epoch++;
      registry.cancelQueued();
    };
  }, [registry, session]);
  useLayoutEffect(() => {
    updateVersion({ type: 'snapshot', snapshot: incoming });
  }, [incoming, updateVersion]);
  const getVersion = session.version.get;
  const getRevision = useCallback(() => getVersion().observed, [getVersion]);

  // Preparation, action and settlement all run in this queue slot.
  const enqueueWrite: EnqueueDivisionWrite = useCallback((write, prepare) => {
    const epoch = lifecycle.current.epoch;
    return session.enqueue(async () => {
      if (!lifecycle.current.mounted || epoch !== lifecycle.current.epoch) return null;
      const prepared = prepare();
      if (!prepared) return null;
      const { run: action, sent, allocation } = prepared;
      updateVersion({ type: 'start', request: { ...write, sent, allocation } });
      let result: ResourceWriteState;
      try {
        result = await action();
      } catch {
        result = { error: '無法儲存，請稍後再試。', savedAt: null, outcomeUnknown: true };
      }
      const added = write.kind === 'add' && Boolean(result.createdDivisionId);
      const invalidAllocation = write.kind === 'allocation' && !result.error
        && (!isAllocationRevision(result.revision) || sent === undefined || result.revision !== sent + 1);
      if (invalidAllocation) {
        result = { ...result, error: '無法儲存，請稍後再試。', savedAt: null, outcomeUnknown: true };
      }
      const legacyFailure = write.kind !== 'allocation';
      updateVersion({
        type: 'finish',
        result: !result.error || added
          ? { kind: 'success', revision: result.revision, createdDivisionId: result.createdDivisionId }
          : {
            kind: result.conflict ? 'conflict' : result.locked ? 'locked'
              : result.outcomeUnknown || legacyFailure ? 'unknown' : 'rejected',
            error: result.error,
            revision: invalidAllocation ? result.revision : undefined,
          },
      });
      return result;
    });
  }, [session, updateVersion]);

  const { courts, days, divisions, teamCounts, formatSummaries, unstartedMatchCounts, lockedMatchCounts, isPublished } =
    specimenMode ? incoming : version.snapshot;
  const policy = publishedSettingsPolicy('allocation', isPublished);
  const [specimenDivisions, setSpecimenDivisions] = useState<Division[] | null>(null);
  const [deletedIds, setDeletedIds] = useState<ReadonlySet<string>>(() => new Set());
  const sourceDivisions = specimenMode && specimenDivisions !== null ? specimenDivisions : divisions;
  const ordered = useMemo(() => sourceDivisions.filter((division) => !deletedIds.has(division.id))
    .sort((a, b) => a.divisionOrder - b.divisionOrder), [deletedIds, sourceDivisions]);

  const [selection, setSelection] = useState<{ prop: string | null | undefined; id: string | null }>({
    prop: selectedDivisionId, id: selectedDivisionId ?? ordered[0]?.id ?? null,
  });
  const propChanged = selection.prop !== selectedDivisionId;
  const localSelectedId = propChanged && selectedDivisionId !== undefined
    ? selectedDivisionId : selection.id;
  if (propChanged) setSelection({ prop: selectedDivisionId, id: localSelectedId });
  const [autoFocusId, setAutoFocusId] = useState<string | null>(initialAutoFocusId);
  type CreationSource = { source: string | null; edit: number; location: string; epoch: number };
  const pendingCreated = useRef<(CreationSource & { id: string }) | null>(null);
  const editor = useRef<DivisionEditorNavigation | null>(null);
  const edit = useRef(0);
  const destination = useRef<object | null>(null);
  const activeIdRef = useRef<string | null>(null);
  const [navigationMessage, setNavigationMessage] = useState<'waiting' | 'blocked' | null>(null);

  const registerNavigation = useCallback((api: DivisionEditorNavigation) => {
    editor.current = api;
    return () => { if (editor.current === api) editor.current = null; };
  }, []);
  const cancelDestination = useCallback(() => {
    destination.current = null;
    setNavigationMessage(null);
  }, []);
  const recordEdit = useCallback(() => {
    edit.current++;
    cancelDestination();
  }, [cancelDestination]);

  const requestNavigation = useCallback((go: () => void, kind: 'division' | 'link' | 'operation') => {
    if (destination.current) return true;
    const api = editor.current;
    const status = api?.read().status ?? 'clean';
    const inactive = kind === 'link' ? registry.inactiveDrafts() : [];
    if ((status === 'clean' && inactive.length === 0) || (status === 'submitted' && kind === 'division')) return false;
    if (status === 'blocked' || inactive.includes(null)) {
      api?.reportBlocked();
      setNavigationMessage('blocked');
      return true;
    }

    const location = currentLocation();
    const epoch = lifecycle.current.epoch;
    const source = activeIdRef.current;
    const intent = {};
    destination.current = intent;
    if (status === 'ready') api?.flush();
    const work = [...(api?.read().work ?? []), ...inactive];
    setNavigationMessage('waiting');
    void Promise.allSettled(work).then(() => {
      if (destination.current !== intent) return;
      destination.current = null;
      if (!lifecycle.current.mounted) return;
      if (epoch !== lifecycle.current.epoch || location !== currentLocation() || source !== activeIdRef.current) {
        setNavigationMessage(null);
        return;
      }
      const latest = editor.current;
      if ((latest?.read().status ?? 'clean') === 'clean'
        && (kind !== 'link' || registry.inactiveDrafts().length === 0)) {
        setNavigationMessage(null);
        go();
      } else {
        latest?.reportBlocked();
        setNavigationMessage('blocked');
      }
    });
    return true;
  }, [registry]);

  useLayoutEffect(() => {
    if (specimenMode) return;
    const cleanupUnload = scope ? null : registry.attachUnload();
    const history = () => {
      lifecycle.current.epoch++;
      registry.cancelQueued();
      editor.current?.dismissConfirmation();
      cancelDestination();
    };
    const click = (event: MouseEvent) => {
      const target = divisionNavigationLink(event);
      if (!target || target.link.hasAttribute('data-division-navigation') || !requestNavigation(() => router.push(target.href), 'link')) return;
      event.preventDefault();
      event.stopPropagation();
    };
    document.addEventListener('click', click, true);
    window.addEventListener('popstate', history);
    return () => {
      document.removeEventListener('click', click, true);
      window.removeEventListener('popstate', history);
      cleanupUnload?.();
    };
  }, [cancelDestination, registry, requestNavigation, router, scope, specimenMode]);

  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [copying, setCopying] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);

  const [saveStatus, setSaveStatus] = useState<SaveStatus>(IDLE_STATUS);
  const [editorStatus, setEditorStatus] = useState<SaveStatus>(IDLE_STATUS);

  const activeDivision =
    ordered.find((division) => division.id === localSelectedId)
    ?? ordered[0]
    ?? null;
  const activeId = activeDivision?.id ?? null;

  useLayoutEffect(() => {
    activeIdRef.current = activeId;
  }, [activeId]);

  const navigateToDivision = useCallback((division: Division | null) => {
    cancelDestination();
    setSelection({ prop: selectedDivisionId, id: division?.id ?? null });
    setCopyError(null);
    setAddError(null);
    if (specimenMode) {
      if (division) onSpecimenSelect?.(division.id);
      return;
    }
    router.push(divisionsStepHref(tournamentId, division?.divisionOrder ?? null), { scroll: false });
  }, [cancelDestination, onSpecimenSelect, router, selectedDivisionId, specimenMode, tournamentId]);

  // A completed add or copy selects only after its full snapshot is accepted.
  useEffect(() => {
    const pending = pendingCreated.current;
    const created = pending && ordered.find((division) => division.id === pending.id);
    if (created) {
      pendingCreated.current = null;
      if (pending.source === activeId && pending.edit === edit.current
        && pending.epoch === lifecycle.current.epoch && pending.location === currentLocation()
        && editor.current?.read().status !== 'blocked') {
        const selectCreated = () => {
          setAutoFocusId(created.id);
          // Keep any partial-success message visible after selecting the newly created division.
          cancelDestination();
          setSelection({ prop: selectedDivisionId, id: created.id });
          if (!specimenMode) router.push(divisionsStepHref(tournamentId, created.divisionOrder), { scroll: false });
        };
        if (!requestNavigation(selectCreated, 'operation')) selectCreated();
        return;
      }
    }
  }, [activeId, cancelDestination, ordered, requestNavigation, router, selectedDivisionId, specimenMode, tournamentId]);

  const rememberCreated = (id: string | undefined, source: CreationSource) => {
    if (id) pendingCreated.current = { id, ...source };
  };

  const sourceDraft = (): CreationSource => ({
    source: activeId, edit: edit.current, location: currentLocation(), epoch: lifecycle.current.epoch,
  });

  const handleAddDivision = async () => {
    if (policy.addDisabled || adding) return;
    setAddError(null);
    setCopyError(null);

    if (specimenMode) {
      const nextName = nextPlaceholderDivisionName(ordered.map((d) => d.name));
      const nextOrder = (ordered.at(-1)?.divisionOrder ?? 0) + 1;
      const newId = `specimen-div-${Date.now()}`;
      const created: Division = {
        id: newId,
        divisionOrder: nextOrder,
        name: nextName,
        courtNos: courts.map((c) => c.courtNo),
        dayIndexes: days.map((_, i) => i),
        dayWindows: days.map((d) => ({ eventDayId: d.id, startMinute: null, endMinute: null })),
      };
      setSpecimenDivisions([...ordered, created]);
      setSelection({ prop: selectedDivisionId, id: newId });
      setAutoFocusId(newId);
      return;
    }

    const source = sourceDraft();
    setAdding(true);
    setSaveStatus({ divisionId: activeDivision?.id ?? null, phase: 'saving', notice: null });
    const placeholderName = nextPlaceholderDivisionName(ordered.map((d) => d.name));

    const result = await enqueueWrite({ kind: 'add', divisionId: null, editorInstance: null }, () => {
      const data = new FormData();
      data.set('tournamentId', tournamentId);
      data.set('name', placeholderName);
      return { run: () => addDivision(INITIAL, data) };
    });

    setAdding(false);
    if (!result) return;

    if (result.error) {
      setAddError(result.error);
      setSaveStatus({ divisionId: activeDivision?.id ?? null, phase: 'error', notice: null });
      if (result.createdDivisionId) {
        rememberCreated(result.createdDivisionId, source);
        router.refresh();
      }
      return;
    }

    rememberCreated(result.createdDivisionId, source);
    setSaveStatus({ divisionId: result.createdDivisionId ?? null, phase: 'saved', notice: null });
    router.refresh();
  };

  const handleCopyDivision = async (divisionId: string) => {
    if (policy.addDisabled || copying) return;
    setCopyError(null);
    setAddError(null);

    if (specimenMode) {
      const source = ordered.find((d) => d.id === divisionId);
      if (!source) return;
      const nextOrder = (ordered.at(-1)?.divisionOrder ?? 0) + 1;
      const newId = `specimen-copy-${Date.now()}`;
      const copied: Division = {
        ...source,
        id: newId,
        divisionOrder: nextOrder,
        name: `${source.name} 複本`,
      };
      setSpecimenDivisions([...ordered, copied]);
      setSelection({ prop: selectedDivisionId, id: newId });
      setAutoFocusId(newId);
      return;
    }

    const source = sourceDraft();
    setCopying(true);
    setSaveStatus({ divisionId, phase: 'saving', notice: null });

    const result = await enqueueWrite({ kind: 'copy', divisionId, editorInstance: null }, () => {
      const data = new FormData();
      const sent = getRevision();
      data.set('tournamentId', tournamentId);
      data.set('sourceDivisionId', divisionId);
      data.set('revision', String(sent));
      return { sent, run: () => copyDivision(INITIAL, data) };
    });

    setCopying(false);
    if (!result) return;

    if (result.error) {
      setCopyError(mapCopyError(result.error));
      setSaveStatus({ divisionId, phase: 'error', notice: null });
      return;
    }

    rememberCreated(result.createdDivisionId, source);
    setSaveStatus({ divisionId: result.createdDivisionId ?? divisionId, phase: 'saved', notice: null });
    router.refresh();
  };

  const handleDeleted = (deleted: Division) => {
    registry.deleteDivision(deleted.id);
    if (!lifecycle.current.mounted) {
      session.refresh();
      return;
    }
    setDeletedIds((ids) => new Set(ids).add(deleted.id));
    if (activeIdRef.current === deleted.id) {
      const next = divisionAfterDelete(ordered, deleted.id);
      setSaveStatus({ divisionId: next?.id ?? null, phase: 'saved', notice: null });
      navigateToDivision(next);
    }
    router.refresh();
  };

  const onNavigateLink = (href: string, event: { preventDefault: () => void }) => {
    if (requestNavigation(() => router.push(href), 'link')) event.preventDefault();
  };

  const handleStatusChange = useCallback(
    (phase: DivisionSavePhase, notice?: string | null) => {
      setEditorStatus({
        divisionId: activeDivision?.id ?? null,
        phase,
        notice: notice ?? null,
      });
    },
    [activeDivision?.id],
  );

  const handleAutoFocused = useCallback(() => {
    setAutoFocusId(null);
  }, []);

  useLayoutEffect(() => {
    if (specimenMode) return;
    return session.attachRefresh(() => router.refresh());
  }, [router, session, specimenMode]);
  const handleRefresh = session.refresh;

  const requestAdd = () => {
    const add = () => { void handleAddDivision(); };
    if (!requestNavigation(add, 'operation')) add();
  };

  const handleSpecimenUpdate = useCallback((updated: Division) => {
    setSpecimenDivisions((prev) => {
      const base = prev ?? [...ordered];
      return base.map((entry) => (entry.id === updated.id ? updated : entry));
    });
  }, [ordered]);

  const activeEditorStatus = activeDivision && editorStatus.divisionId === activeDivision.id
    ? editorStatus : IDLE_STATUS;
  const activeBoardStatus = activeDivision && saveStatus.divisionId === activeDivision.id
    ? saveStatus : IDLE_STATUS;
  const editorHasChanges = activeEditorStatus.phase !== 'idle' && activeEditorStatus.phase !== 'saved';
  const boardHasChanges = activeBoardStatus.phase === 'saving' || activeBoardStatus.phase === 'error';
  const activeStatus = editorHasChanges || (!boardHasChanges && activeEditorStatus.phase === 'saved')
    ? activeEditorStatus : activeBoardStatus;

  const renderSaveIndicator = () => {
    if (ordered.length === 0) return null;
    if (activeStatus.phase === 'saving') {
      return (
        <>
          <Icon name="loader-circle" size={16} className={feedback.spinner} />
          <span>儲存中…</span>
        </>
      );
    }
    if (activeStatus.phase === 'pending_confirm') {
      return (
        <>
          <span className={styles.pendingDot} aria-hidden="true" />
          <span>有修改尚未儲存</span>
        </>
      );
    }
    if (activeStatus.phase === 'error') {
      return (
        <>
          <Icon name="circle-alert" size={16} className={styles.saveIconError} />
          <span>尚未儲存，請查看錯誤提示</span>
        </>
      );
    }
    if (activeStatus.phase === 'draft') {
      return (
        <>
          <Icon name="circle-dot" size={16} />
          <span>離開欄位會自動儲存</span>
        </>
      );
    }
    return (
      <>
        <Icon name="check" size={16} className={styles.saveIconSuccess} />
        <span>
          {activeStatus.notice ? `已自動儲存 · ${activeStatus.notice}` : '已自動儲存'}
        </span>
      </>
    );
  };

  const activeStageCount = activeDivision
    ? (formatSummaries[activeDivision.id]
        ? formatSummaries[activeDivision.id].split(' → ').length
        : 0)
    : undefined;

  return (
    <div id="divisions" className={styles.workspace} data-f6-workspace>
      <DivisionRailPanel
        divisions={ordered}
        days={days}
        courts={courts}
        selectedId={activeDivision?.id ?? null}
        addDisabled={policy.addDisabled}
        adding={adding}
        onSelect={(division) => {
          if (division.id === activeId) return;
          const select = () => navigateToDivision(division);
          if (!requestNavigation(select, 'division')) select();
        }}
        onAdd={requestAdd}
      />

      <section className={styles.main} aria-label="組別編輯區">
        {navigationMessage === 'blocked' && (
          <Callout tone="warning" role="alert" title="組別修改尚未儲存" />
        )}
        {addError && (
          <Callout tone="danger" role="alert" title="無法新增組別" body={addError} />
        )}

        {activeDivision === null ? (
          <div className={styles.emptyCard}>
            <span className={styles.emptyIcon} aria-hidden="true">
              <Icon name="users" size={40} />
            </span>
            <h2 className={styles.emptyTitle}>尚無組別</h2>
            <Button
              type="button"
              variant="primary"
              iconLeft="plus"
              disabled={policy.addDisabled || adding}
              loading={adding}
              onClick={requestAdd}
            >
              新增組別
            </Button>
          </div>
        ) : (
          <DivisionEditor
            key={activeDivision.id}
            tournamentId={tournamentId}
            division={activeDivision}
            existingDivisionNames={ordered
              .filter((item) => item.id !== activeDivision.id)
              .map((item) => item.name)}
            courts={courts}
            days={days}
            teamCount={teamCounts[activeDivision.id]}
            stageCount={activeStageCount}
            lockedMatchCount={lockedMatchCounts?.[activeDivision.id]}
            unstartedMatchCount={unstartedMatchCounts[activeDivision.id] ?? 0}
            isPublished={isPublished}
            autoFocusName={autoFocusId === activeDivision.id}
            copying={copying}
            copyError={copyError}
            specimenMode={specimenMode}
            getRevision={getRevision}
            snapshotRevision={specimenMode ? revision : version.snapshot.revision}
            version={version}
            getVersion={getVersion}
            enqueueWrite={enqueueWrite}
            registry={registry}
            registerNavigation={registerNavigation}
            onEdit={recordEdit}
            onNavigateLink={onNavigateLink}
            onStatusChange={handleStatusChange}
            onCopy={(id) => {
              const copy = () => { void handleCopyDivision(id); };
              if (!requestNavigation(copy, 'operation')) copy();
            }}
            onDeleted={handleDeleted}
            onAutoFocused={handleAutoFocused}
            onRefresh={handleRefresh}
            onSpecimenDivisionUpdate={specimenMode ? handleSpecimenUpdate : undefined}
          />
        )}

        <div className={styles.bottomBar} role="region" aria-label="步驟操作" data-f6-save-bar>
          {ordered.length > 0 && (
            <span role="status" aria-live="polite" className={styles.saveIndicator}>
              {navigationMessage === 'waiting' ? '儲存中…完成後會前往所選頁面。' : renderSaveIndicator()}
            </span>
          )}
          <div className={styles.bottomActions}>
            {activeDivision === null ? (
              <Button type="button" variant="primary" disabled iconRight="arrow-right" iconSize={16} style={{ boxShadow: 'none' }}>
                下一步：隊伍
              </Button>
            ) : (
              <Link
                href={divisionTeamsPath(tournamentId, activeDivision.id)}
                data-division-navigation
                onNavigate={(event) => onNavigateLink(divisionTeamsPath(tournamentId, activeDivision.id), event)}
                className={styles.nextButton}
              >
                <span>下一步：隊伍</span>
                <Icon name="arrow-right" size={16} />
              </Link>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
