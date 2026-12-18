'use client';

import { changedMatchIds } from '@/lib/board/changed-matches';
import { ownChangesReducer, ownChangesScope, type OwnChanges } from '@/lib/board/own-changes';
import { OwnChangesContext, type RegisterOwnChange } from './OwnChanges';
import { useDelayedFlag } from '@/lib/board/use-delayed-flag';
import type { OperationLogData } from '@/lib/board/operation-log';

import { SlidingIndicator } from './SlidingIndicator';
import { useCallback, useEffect, useRef, useState, useTransition, type CSSProperties } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Button, Callout, Checkbox, Icon, Input, ListItem, Select, Tag, Toast } from '@/ds';
import { ProductDialog } from '@/components/ProductDialog';
import { boardCourts, callReasonText, courtLayout, defaultBoardDay, elapsedMinutes, findTeams, matchesOnDay, scheduleGroups, taipeiDay, type BoardData, type BoardMatch, type TeamResult, shortMatchNo } from '@/lib/board/model';
import { fetchRevision, initialPollState, pollBoard, POLL_INTERVAL, PROBE_TIMEOUT } from '@/lib/board/poll';
import { emptyScoreState, wasSaved, startBatchForm, applyCallsForm, parseApplyCallsResult } from '@/lib/board/forms';
import { callModeReducer, emptyCallMode, callsPayload, callSubmit, canSelectMatch, scheduleCallReasons, conflictText, scheduleCourt, type CallModeAction, type CallModeState } from '@/lib/board/call-mode';
import { ConnectionStatus } from './ConnectionStatus';
import { CallMode, LiveRestCheck } from './CallMode';
import { activeLiveRest, type LiveBufferConfirmation } from '@/lib/board/live-buffer';
import { canReuseCallRest, confirmedCallRecords, pruneCallRest, type CallRestRecord } from '@/lib/board/call-rest';
import { useCallModeTransition } from './useCallModeTransition';
import { getServerNow, observeServerTime } from '@/lib/ui/server-clock';
import { saveScore, type StartedMatch } from '@/app/(app)/t/[id]/scoring/actions';
import { CourtDisables } from './CourtDisables';
import { courtDisableForm, type CourtDisableState } from '@/lib/board/court-disable';
import { finishDisableMove, type DisableAfterMove } from '@/lib/board/court-disable-flow';
import { applyCalls, setCourtDisabled, startBoardMatches } from './actions';
import { ReadOnlyMatchPanel } from './ReadOnlyMatchPanel';
import { MatchPanel, type PanelInitialUi } from './MatchPanel';
import { courtEntry, feedbackForCourt, scoreFeedback, SCORE_FEEDBACK_MS, type ScoreFeedback } from '@/lib/board/score-feedback';
import { canUndoScore, undoCourtError, undoError, undoScoreForm } from '@/lib/board/score-undo';
import { rememberUndo, recheckUndoPreselect, undoPanelScores, type UndoPreselect } from '@/lib/board/undo-preselect';
import { calledFeedback, playingFeedback, projectMatches, unconfirmedMatches, type MatchFeedback } from '@/lib/board/match-feedback';
import { withTimeout } from '@/lib/public/timeout';
import { CourtFire } from './CourtFire';
import { CourtSurface, SavedCountdown } from './CourtSurface';
import type { ChartInitialUi } from './charts/StageChart';
import { Announcements, type AnnouncementActions, type AnnouncementInitialUi } from './Announcements';
import { StageFinished, useFinishedPrompts, type FinishedPrompt } from './StageFinished';
import type { OpsActions } from './OpsActions';
import { OpsTab, type OpsTabView } from './OpsTab';
import { CourtStrip } from './CourtStrip';
import { buildLiveNotices, type OpsView } from '@/lib/board/ops-model';
import { scheduledTeamFixture, teamNextFixture } from '@/lib/board/team-next-fixture';
import type { InfoView } from '@/lib/board/info-model';
import { InfoTab } from './InfoTab';
import { useScreenWakeLock } from './useScreenWakeLock';
import { BoardLoadFailed } from './useBoardMutation';
import { MOVED_ERROR } from '@/app/(app)/t/[id]/scoring/messages';
import { matchSubmission, OFFLINE_BEFORE_SEND, reconcileWrite, recoveryGroup, sameMatchRecord, type MatchExpectation, type PanelDraft, type RecoveryEntry } from '@/lib/board/write-recovery';
import { useWriteRecovery } from './useWriteRecovery';
import { WriteRecoveryNotice } from './WriteRecoveryNotice';
import styles from './board.module.css';

function clock(now: number) { return new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(now)); }
const statusText = { no: '未安排', wt: '已叫場', lv: '進行中', dn: '已完賽' };
export interface BoardInitialUi {
  courtDisables?: boolean;
  courtDisableAwaitingMove?: number;
  announcement?: AnnouncementInitialUi;
  finished?: FinishedPrompt;
  divisionId?: string;
  callMode?: CallModeState;
  scheduleScrollTop?: number;
  readOnlyMatchId?: string;
  panel?: { matchId: string; ui?: PanelInitialUi };
  startSelected?: string[];
  startMatches?: BoardMatch[];
  feedback?: ScoreFeedback[];
  freezeFeedback?: boolean;
  offline?: boolean;
  search?: string;
  searchOpen?: boolean;
  searchResults?: TeamResult[];
  searchWidth?: number;
  highlight?: number;
  courtsOnly?: boolean;
  tab?: 'ops' | 'info';
  stage?: string;
  view?: OpsTabView;
  chart?: ChartInitialUi;
  infoTeam?: string;
  infoView?: 'team' | 'awards';
}
export interface BoardProps { callAction?: typeof applyCalls; startAction?: typeof startBoardMatches; scoreActions?: import('./MatchPanel').PanelScoreActions; courtDisableAction?: (form: FormData) => Promise<CourtDisableState>; moveActions?: import('./MatchPanel').PanelMoveActions; info?: InfoView; withdrawalAvailable?: boolean; operationLog?: OperationLogData; announcementActions?: AnnouncementActions; opsActions?: OpsActions; ops?: OpsView; features: { announce: boolean; courtDisable: boolean }; initialUi?: BoardInitialUi; data: BoardData | null; tournamentId: string; initialDivisionOrder?: string; previewOnly?: boolean; revisionUrl?: string }
export function Board({ data, ...props }: BoardProps) {
  const [retained, setRetained] = useState({ data, ops: props.ops, info: props.info });
  if (data !== null && (retained.data !== data || retained.ops !== props.ops || retained.info !== props.info)) setRetained({ data, ops: props.ops, info: props.info });
  const router = useRouter();
  const current = data ?? retained.data;
  if (!current) return <main className={styles.unavailable} data-theme="light"><header>離線・資料暫時無法讀取</header><Button size="lg" onClick={() => router.refresh()}>重新整理</Button></main>;
  return <BoardLoadFailed.Provider value={data === null}><BoardScreen {...props} info={data === null ? retained.info : props.info} ops={data === null ? retained.ops : props.ops} data={current} loadFailed={data === null} /></BoardLoadFailed.Provider>;
}
function BoardScreen({ data: serverData, loadFailed, initialDivisionOrder, initialUi, features, previewOnly = false, revisionUrl, ops, info, opsActions, announcementActions, courtDisableAction, callAction, startAction, moveActions, scoreActions, operationLog, withdrawalAvailable }: Omit<BoardProps, 'data'> & { data: BoardData; loadFailed: boolean }) {
  const [disabling, setDisabling] = useState(previewOnly && Boolean(initialUi?.courtDisables));
  const [disableAfterMove, setDisableAfterMove] = useState<DisableAfterMove | null>(null);
  const [disableError, setDisableError] = useState<string | null>(null);
  const [disablePending, setDisablePending] = useState(false);
  const disableLock = useRef(false);
  const [courtUpdates, setCourtUpdates] = useState<Record<number, { disabled: boolean; revision: number }>>({});
  const [feedback, setFeedback] = useState<ScoreFeedback[]>(() => previewOnly ? initialUi?.feedback ?? [] : []);
  const [undoPreselect, setUndoPreselect] = useState<UndoPreselect | null>(null);
  const undoLock = useRef(false);
  const undoRefresh = useRef<{ before: BoardData; resolve: (data: BoardData) => void; reject: () => void } | null>(null);
  useEffect(() => {
    const waiting = undoRefresh.current;
    if (!waiting) return;
    if (loadFailed) { undoRefresh.current = null; waiting.reject(); }
    else if (serverData !== waiting.before) { undoRefresh.current = null; waiting.resolve(serverData); }
  }, [serverData, loadFailed]);
  const [undoPending, setUndoPending] = useState<ScoreFeedback | null>(null);
  const undoWriteAbort = useRef<(() => void) | null>(null);
  const [matchUpdates, setMatchUpdates] = useState<MatchFeedback[]>([]);
  const [callRestRecords, setCallRestRecords] = useState<CallRestRecord[]>([]);
  const currentCallRest = pruneCallRest(callRestRecords, serverData);
  if (currentCallRest !== callRestRecords) setCallRestRecords(currentCallRest);
  function reuseCallRest(warning: LiveBufferConfirmation) {
    return canReuseCallRest(currentCallRest, warning.warnings);
  }
  const unconfirmed = unconfirmedMatches(serverData, matchUpdates);
  if (unconfirmed.length !== matchUpdates.length) setMatchUpdates(unconfirmed);
  function showMatchUpdates(entries: MatchFeedback[]) {
    setMatchUpdates((current) => [...current.filter((entry) => !entries.some(({ match }) => match.id === entry.match.id)), ...entries]);
    setCallRestRecords((current) => current.filter((record) => !entries.some(({ match }) => match.id === record.matchId)));
  }
  function showStarts(matches: readonly BoardMatch[], started: readonly StartedMatch[]) {
    showMatchUpdates(started.flatMap(({ matchId, revision, actualStartedAt }) => {
      const match = matches.find(({ id }) => id === matchId);
      return match ? [playingFeedback({ ...match, actualStartedAt, scoreA: 0, scoreB: 0, endScores: null }, revision)] : [];
    }));
  }
  const [demoStates, setDemoStates] = useState<Record<number, BoardMatch['boardStatus']>>({});
  const previewFeedback = previewOnly ? initialUi?.feedback ?? [] : [];
  let data = projectMatches(serverData, feedback.filter((entry) => previewFeedback.includes(entry) && entry.revision === serverData.revision));
  data = projectMatches(data, unconfirmed);
  if (previewOnly && initialUi?.courtsOnly) data = { ...data, matches: data.matches.map((match) => ({ ...match, boardStatus: demoStates[match.court!] ?? match.boardStatus, actualStartedAt: demoStates[match.court!] === 'lv' ? new Date(serverData.renderedAt).toISOString() : match.actualStartedAt })) };
  data = { ...data, courts: data.courts.map((court) => {
    const update = courtUpdates[court.courtNo];
    return update && update.revision >= serverData.revision ? { ...court, disabled: update.disabled } : court;
  }) };
  const router = useRouter();
  const query = useSearchParams();
  const requestedTab = query.get('tab') ?? (previewOnly ? initialUi?.tab : undefined);
  const [tabMotion, setTabMotion] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const sync = () => setMenuOpen(menu.matches(':popover-open'));
    menu.addEventListener('toggle', sync);
    return () => menu.removeEventListener('toggle', sync);
  }, []);
  const tab = requestedTab === 'ops' ? 'ops' : requestedTab === 'info' ? 'info' : 'live';
  useScreenWakeLock();
  const [, refreshTransition] = useTransition();
  const [day, setDay] = useState(() => defaultBoardDay(data.days, data.renderedAt));
  const [division, setDivision] = useState(() => (previewOnly ? initialUi?.divisionId : undefined) ?? data.divisions.find((entry) => String(entry.divisionOrder) === initialDivisionOrder)?.id ?? '');
  const [search, setSearch] = useState(previewOnly ? initialUi?.search ?? '' : '');
  const [highlight, setHighlight] = useState<number | null>(previewOnly ? initialUi?.highlight ?? null : null);
  const [searchMotion, setSearchMotion] = useState(false);
  const [searchOpen, setSearchOpen] = useState(previewOnly && Boolean(initialUi?.searchOpen));
  const [searchExpanded, setSearchExpanded] = useState(previewOnly && Boolean(initialUi?.searchOpen));
  const searchRef = useRef<HTMLDivElement>(null);
  const searchTrigger = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (searchExpanded) searchRef.current?.querySelector('input')?.focus(); }, [searchExpanded]);
  function closeSearch() {
    setSearchExpanded(false);
    setSearchOpen(false);
    setHighlight(null);
    requestAnimationFrame(() => searchTrigger.current?.focus());
  }
  const scheduleRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (previewOnly && scheduleRef.current) scheduleRef.current.scrollTop = initialUi?.scheduleScrollTop ?? 0; }, [previewOnly, initialUi?.scheduleScrollTop]);
  const [callMode, setCallMode] = useState<CallModeState>(() => previewOnly ? initialUi?.callMode ?? emptyCallMode : emptyCallMode);
  const [callRest, setCallRest] = useState<{ request: string; warning: LiveBufferConfirmation }>();
  const [callRestChecked, setCallRestChecked] = useState(false);
  const payload = callsPayload(callMode);
  const callRequest = JSON.stringify(payload);
  const { boardRef, transition: transitionCallMode } = useCallModeTransition(callMode.active);
  const [editor, setEditor] = useState<(MatchExpectation & { draft?: PanelDraft }) | null>(() => {
    const match = previewOnly && data.matches.find((entry) => entry.id === initialUi?.panel?.matchId);
    return match ? { match, revision: data.revision } : null;
  });
  const [panelVersion, setPanelVersion] = useState(0);
  const panel = editor?.match ?? null;
  const [readOnlyMatch, setReadOnlyMatch] = useState<BoardMatch | null>(() => previewOnly ? data.matches.find((match) => match.id === initialUi?.readOnlyMatchId) ?? null : null);
  const [startList, setStartList] = useState<BoardMatch[] | null>(() => previewOnly && initialUi?.startSelected ? initialUi.startMatches ?? data.matches.filter((match) => match.boardStatus === 'wt').sort((a, b) => (a.court ?? 0) - (b.court ?? 0)) : null);
  const [startRevision, setStartRevision] = useState(data.revision);
  const [retryBatch, setRetryBatch] = useState<number | null>(null);
  const [startSelected, setStartSelected] = useState<string[]>(previewOnly ? initialUi?.startSelected ?? [] : []);
  const [startRest, setStartRest] = useState<{ request: string; warning: LiveBufferConfirmation }>();
  const [startRestChecked, setStartRestChecked] = useState(false);
  const [started, setStarted] = useState<string[]>([]);
  const [startCount, setStartCount] = useState(0);
  const [pending, setPending] = useState(false);
  const startLoading = useDelayedFlag(pending && startList !== null);
  const [poll, setPoll] = useState(() => ({ ...initialPollState(data.revision, data.renderedAt), offline: loadFailed || (previewOnly && Boolean(initialUi?.offline)) }));
  const pollRef = useRef(poll);
  const [offlineWriteBlocked, setOfflineWriteBlocked] = useState(false);
  const markOffline = useCallback(() => {
    pollRef.current = { ...pollRef.current, offline: true };
    setPoll(pollRef.current);
  }, []);
  const confirmConnection = useCallback(() => {
    if (!pollRef.current.offline) return;
    pollRef.current = { ...pollRef.current, offline: false };
    setPoll(pollRef.current);
    setOfflineWriteBlocked(false);
  }, []);
  const [notice, setNotice] = useState('');
  const refresh = useCallback(() => { refreshTransition(() => router.refresh()); }, [router]);
  const revisionEndpoint = revisionUrl ?? `/board/${serverData.tournamentId}/revision`;
  const writeConfirmed = useCallback((message: string, ids: readonly string[]) => {
    setNotice(message);
    setEditor((current) => current && ids.includes(current.match.id) ? null : current);
    setDisableAfterMove((current) => current && ids.includes(current.matchId) ? null : current);
  }, []);
  const recovery = useWriteRecovery(serverData, loadFailed, revisionEndpoint, refresh, confirmConnection, writeConfirmed);
  const { entries: uncertain, check: checkWrites } = recovery;
  function showLatest(entry: RecoveryEntry): RecoveryEntry {
    return !loadFailed && entry.snapshot && serverData.revision >= entry.snapshot.revision
      ? { ...entry, snapshot: serverData } : entry;
  }
  const recoveredBatch = retryBatch === null ? [] : recoveryGroup(uncertain, retryBatch);
  const recoveryPanel = panel ? uncertain.get(panel.id) : undefined;
  const callTargets = payload ? [...payload.calls, ...payload.moves] : [];
  const courtToggleLocked = [...uncertain.keys()].some((id) => id.startsWith('court:'));
  const blockedCalls = callTargets.some(({ match_id, court_no }) => uncertain.has(match_id) || uncertain.has(`court:${court_no}`));
  const recoveryGroups = new Map<number, RecoveryEntry[]>();
  for (const entry of uncertain.values()) {
    const group = recoveryGroups.get(entry.group);
    if (group) group.push(showLatest(entry));
    else recoveryGroups.set(entry.group, [showLatest(entry)]);
  }
  const startStatuses = startList ? new Map(data.matches.map(({ id, boardStatus }) => [id, boardStatus])) : null;
  function startRowStatus(id: string) {
    const status = startStatuses?.get(id);
    return status === 'lv' || status === 'dn' ? status : started.includes(id) ? 'lv' : null;
  }
  if (retryBatch !== null && !recoveredBatch.length && !pending) {
    setStartList(null); setRetryBatch(null); setStartRest(undefined); setStartRestChecked(false);
  }
  const remainingStarts = startList?.filter(({ id }) => retryBatch === null
    ? startRowStatus(id) === null && !uncertain.has(id) : uncertain.get(id)?.phase === 'same') ?? [];
  const selectedStarts = remainingStarts.filter((match) => startSelected.includes(match.id));
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [seenData, setSeenData] = useState(serverData);
  const [seenFailure, setSeenFailure] = useState(loadFailed);
  const [now, setNow] = useState(data.renderedAt);
  const startRequest = JSON.stringify(selectedStarts.map(({ id }) => id));
  const callWarning = callRest?.request === callRequest ? activeLiveRest(callRest.warning, now) : undefined;
  const startWarning = startRest?.request === startRequest ? activeLiveRest(startRest.warning, now) : undefined;
  const clockRef = useRef<{ serverAt: number; perfAt: number } | null>(null);
  const { renderedAt } = serverData;
  const clockNow = useCallback(() => { const anchor = clockRef.current; return anchor ? anchor.serverAt + performance.now() - anchor.perfAt : renderedAt; }, [renderedAt]);
  const [ownChanges, setOwnChanges] = useState<OwnChanges>([]);
  const ownSequence = useRef(0);
  const registerOwn: RegisterOwnChange = useCallback((matchIds = [], suppressAll = false) => {
    const id = ++ownSequence.current;
    setOwnChanges((state) => ownChangesReducer(state, { type: 'register', id, matchIds, suppressAll }));
    return () => setOwnChanges((state) => ownChangesReducer(state, { type: 'complete', id, now: clockNow() }));
  }, [clockNow]);
  function showScore(match: BoardMatch, a: number, b: number, undoable: boolean, revision?: number) {
    setUndoPreselect((memory) => recheckUndoPreselect(memory, serverData.matches, match.id));
    const savedAt = clockNow();
    const saved = scoreFeedback(match, a, b, savedAt, revision ?? serverData.revision, undoable);
    if (revision !== undefined) showMatchUpdates([saved]);
    setNow(savedAt);
    setFeedback((entries) => [saved, ...entries.filter((entry) => entry.match.court !== match.court)]);
  }
  const [pollHighlights, setPollHighlights] = useState({ ids: new Set<string>(), generation: 0 });
  if (serverData !== seenData) {
    const ids = changedMatchIds(seenData, serverData, ownChangesScope(ownChanges));
    setPollHighlights((current) => ({ ids, generation: current.generation + 1 }));
    setOwnChanges((state) => ownChangesReducer(state, { type: 'data', now: serverData.renderedAt }));
    setSeenData(serverData);
    setUndoPreselect((memory) => recheckUndoPreselect(memory, data.matches));
    setCallMode((state) => callModeReducer(state, { type: 'recheck' }, data));
    setPoll((state) => ({ ...state, revision: data.revision, lastDataAt: data.renderedAt }));
  }
  if (loadFailed !== seenFailure) {
    setSeenFailure(loadFailed);
    if (loadFailed) setPoll((state) => ({ ...state, offline: true }));
  }
  useEffect(() => {
    if (previewOnly && initialUi?.freezeFeedback) return;
    const remaining = feedback.map((entry) => entry.savedAt + SCORE_FEEDBACK_MS - clockNow()).filter((ms) => ms > 0);
    if (!remaining.length) return;
    const timer = setTimeout(() => setNow(clockNow()), Math.min(...remaining));
    return () => clearTimeout(timer);
  }, [feedback, now, previewOnly, initialUi?.freezeFeedback, clockNow]);
  useEffect(() => {
    if (!poll.offline) return;
    undoRefresh.current?.reject();
    undoWriteAbort.current?.();
  }, [poll.offline]);
  const [announcing, setAnnouncing] = useState(previewOnly && Boolean(initialUi?.announcement));
  const finished = useFinishedPrompts(ops?.list, data.tournamentId, panel !== null || readOnlyMatch !== null || startList !== null || callMode.active || announcing || disabling || disablePending || pending, previewOnly ? initialUi?.finished : undefined);
  async function undo(entry: ScoreFeedback) {
    if (undoLock.current || uncertain.has(entry.match.id) || !canUndoScore(entry, clockNow(), poll.offline)) return;
    const dismiss = () => setFeedback((entries) => entries.filter((item) => item !== entry));
    undoLock.current = true; setUndoPending(entry);
    try {
      // refresh() has no return value: wait for its server payload before preflight.
      // Eligibility was checked at click time, so a slow read cannot expire it.
      const latest = await new Promise<BoardData>((resolve, reject) => {
        const timer = setTimeout(() => { undoRefresh.current = null; reject(new Error('refresh timeout')); }, PROBE_TIMEOUT);
        undoRefresh.current = {
          before: serverData,
          resolve: (fresh) => { clearTimeout(timer); resolve(fresh); },
          reject: () => { clearTimeout(timer); undoRefresh.current = null; reject(new Error('refresh failed')); },
        };
        refresh();
      });
      const occupied = undoCourtError(entry, latest.matches);
      if (occupied) { dismiss(); setNotice(occupied); return; }
      await writeUndo(entry, latest.revision);
      dismiss();
    } catch { dismiss(); markOffline(); }
    finally { undoLock.current = false; setUndoPending(null); }
  }
  async function writeUndo(entry: ScoreFeedback, revision: number, retry = false) {
    const { match } = entry;
    const submission = matchSubmission(match, revision, { kind: 'undo' });
    const form = undoScoreForm(data.tournamentId, revision, entry);
    const completeOwn = registerOwn([match.id]);
    try {
      const offline = new Promise<never>((_, reject) => {
        undoWriteAbort.current = () => reject(new Error('offline'));
      });
      const write = (scoreActions?.saveScore ?? saveScore)(emptyScoreState, form);
      const result = await withTimeout(Promise.race([write, offline]), PROBE_TIMEOUT, 'reopen');
      if (retry) {
        if (result.error === MOVED_ERROR) recovery.rejectRetry([match.id]);
        else recovery.remove([match.id]);
      }
      if (wasSaved(result) && result.reopenRevision !== undefined) {
        showMatchUpdates([playingFeedback(match, result.reopenRevision)]);
        setUndoPreselect(rememberUndo(entry));
        finished.reopened(match.stageId);
      } else setNotice(undoError(result) ?? '儲存未完成。');
      refresh();
    } catch {
      recovery.add([submission]);
      markOffline();
    } finally { undoWriteAbort.current = null; completeOwn(); }
  }
  async function retryUndo(entry: RecoveryEntry) {
    const match = 'match' in entry.before ? entry.before.match : undefined;
    if (!match || undoLock.current || pollRef.current.offline || !checkPanelRetry(entry)) return;
    const original = { match, revision: entry.before.revision, savedAt: clockNow() };
    const occupied = undoCourtError(original, serverData.matches);
    if (occupied) { setNotice(occupied); return; }
    undoLock.current = true;
    try { await writeUndo(original, original.revision, true); }
    finally { undoLock.current = false; }
  }
  const busy = undoPending !== null || disabling || disablePending || announcing || finished.prompt !== null || panel !== null || readOnlyMatch !== null || startList !== null || callMode.active || pending;
  const busyRef = useRef(busy);
  const callActiveRef = useRef(callMode.active);
  const refreshOnClose = useRef(false);
  const inFlight = useRef(false);
  const wasBusy = useRef(false);
  const startRevalidated = useRef(false);
  const submitLock = useRef(false);
  useEffect(() => { pollRef.current = poll; busyRef.current = busy; callActiveRef.current = callMode.active; }, [poll, busy, callMode.active]);
  useEffect(() => {
    observeServerTime(data.renderedAt);
    clockRef.current = { serverAt: getServerNow() ?? data.renderedAt, perfAt: performance.now() };
    const timer = setInterval(() => setNow(clockNow()), 1_000);
    return () => clearInterval(timer);
  }, [data.renderedAt, clockNow]);
  const probe = useCallback(async (force = false) => {
    if (force) refreshOnClose.current = true;
    if ((previewOnly && initialUi?.offline) || inFlight.current) return;
    inFlight.current = true;
    try {
      const result = await pollBoard(pollRef.current, { visible: !document.hidden, busy: busyRef.current, force }, {
        probe: () => fetchRevision(revisionEndpoint), now: Date.now,
      });
      if (!result) return;
      // Respect dialogs opened during the probe, and retain a close request if it
      // arrived in flight. Call-mode recovery needs fresh data for preflight;
      // the serverData update rechecks calls without clearing the list.
      const reconnected = pollRef.current.offline && !result.state.offline;
      const shouldRefresh = !result.state.offline && (
        (reconnected && callActiveRef.current) ||
        (!busyRef.current && (result.refresh || refreshOnClose.current))
      );
      const state = { ...result.state, refreshedAt: shouldRefresh ? Date.now() : pollRef.current.refreshedAt };
      pollRef.current = state;
      setPoll(state);
      if (shouldRefresh) { refreshOnClose.current = false; refresh(); }
      if (reconnected) {
        setOfflineWriteBlocked(false);
        setNotice('已重新連線');
        void checkWrites();
      }
    } finally { inFlight.current = false; }
  }, [previewOnly, initialUi?.offline, revisionEndpoint, refresh, checkWrites]);
  useEffect(() => {
    const online = () => { void probe(); };
    const timer = setInterval(() => { void probe(); }, POLL_INTERVAL);
    window.addEventListener('offline', markOffline);
    window.addEventListener('online', online);
    document.addEventListener('visibilitychange', online);
    return () => { clearInterval(timer); window.removeEventListener('offline', markOffline); window.removeEventListener('online', online); document.removeEventListener('visibilitychange', online); };
  }, [probe, markOffline]);
  useEffect(() => {
    // The batch action's own response already revalidates the board.
    if (wasBusy.current && !busy) {
      void probe(!startRevalidated.current);
      startRevalidated.current = false;
    }
    wasBusy.current = busy;
  }, [busy, probe]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 5_000);
    return () => clearTimeout(timer);
  }, [notice]);
  async function toggleCourt(courtNo: number, disabled: boolean): Promise<boolean> {
    if (pollRef.current.offline || uncertain.has(`court:${courtNo}`) || disableLock.current || (previewOnly && !courtDisableAction)) return false;
    disableLock.current = true; setDisablePending(true); setDisableError(null);
    const completeOwn = registerOwn([], true);
    try {
      const result = await (courtDisableAction ?? setCourtDisabled)(courtDisableForm(data.tournamentId, courtNo, disabled));
      if (!result.ok) { setDisableError(result.error); setDisabling(true); refresh(); return false; }
      setCourtUpdates((current) => ({ ...current, [courtNo]: { disabled, revision: result.revision ?? data.revision } }));
      refresh(); return true;
    } catch {
      const before = serverData.courts.find((court) => court.courtNo === courtNo);
      recovery.add([{
        id: `court:${courtNo}`, label: `場地 ${courtNo}`,
        before: { disabled: before?.disabled, revision: serverData.revision },
        operation: { kind: disabled ? 'disable' : 'enable', court: courtNo },
      }]);
      markOffline(); setDisabling(false); return false;
    }
    finally { completeOwn(); disableLock.current = false; setDisablePending(false); }
  }
  function dispatchCall(action: CallModeAction) {
    if (['enter', 'leave', 'toggle', 'toggle-round', 'remove', 'court', 'confirm-swap'].includes(action.type)) {
      setCallRest(undefined); setCallRestChecked(false);
    }
    const change = () => setCallMode((state) => callModeReducer(state, action, data));
    if (action.type === 'enter' || action.type === 'leave') transitionCallMode(action.type === 'enter', change);
    else change();
  }
  function closeModes() { dispatchCall({ type: 'leave' }); setHighlight(null); setError(null); }
  function enterCall(source: 'court' | 'match' | 'batch', target?: number | string) {
    setError(null); setHighlight(null); setSearchOpen(false);
    dispatchCall({ type: 'enter', source, day, courtNo: typeof target === 'number' ? target : undefined, matchId: typeof target === 'string' ? target : undefined });
  }
  async function submitCalls() {
    if (callMode.swapAsk || !payload || !callSubmit(data, callMode, pollRef.current.offline || blockedCalls).enabled || pending || submitLock.current || (previewOnly && !callAction)) return;
    if (callWarning && !callRestChecked) return;
    setError(null); submitLock.current = true; setPending(true);
    const completeOwn = registerOwn([...callMode.entries.map((entry) => entry.matchId), ...callMode.swaps.flatMap((swap) => [swap.moveId, swap.partnerId])]);
    try {
      const form = applyCallsForm(data.tournamentId, payload);
      if (callWarning && callRestChecked) form.set('warningKey', callWarning.warningKey);
      const reply = await (callAction ?? applyCalls)(form);
      setCallRestChecked(false);
      if ('status' in reply) {
        setCallRest({ request: callRequest, warning: reply });
        return;
      }
      setCallRest(undefined);
      const result = parseApplyCallsResult(reply);
      if (result.status === 'saved') {
        transitionCallMode(false, () => {
          showMatchUpdates(calledFeedback(data, payload, result.revision));
          if (reply.ok && callRestChecked) {
            const records = confirmedCallRecords(data, payload.calls, callWarning?.warnings, reply);
            if (records.length) setCallRestRecords((current) => [...current, ...records]);
          }
          setCallMode(emptyCallMode);
          setHighlight(null);
        });
        refresh();
      }
      else if (result.status === 'conflicts') dispatchCall({ type: 'conflicts', conflicts: result.conflicts });
      else {
        setError(result.message);
        if (result.status === 'stale') { dispatchCall({ type: 'recheck' }); refresh(); }
      }
    } catch {
      recovery.add(callTargets.flatMap(({ match_id, court_no }) => {
        const match = data.matches.find(({ id }) => id === match_id);
        return match ? [matchSubmission(match, data.revision, { kind: 'call', court: court_no })] : [];
      }));
      markOffline();
      closeModes();
    } finally { completeOwn(); submitLock.current = false; setPending(false); }
  }
  function selectStarts(ids: string[]) {
    setStartRest(undefined); setStartRestChecked(false); setStartSelected(ids);
  }
  function closeStartList() {
    setStartRest(undefined); setStartRestChecked(false); setStartList(null); setRetryBatch(null); setError(null);
  }
  function reopenBatch(group: RecoveryEntry[]) {
    const originals = group.flatMap((entry) => 'match' in entry.before && entry.before.match ? [entry.before.match] : []);
    if (!originals.length) return;
    setError(null); setStarted([]); setStartList(originals);
    setStartRevision(group[0].before.revision); setRetryBatch(group[0].group);
    selectStarts(originals.map(({ id }) => id));
  }
  async function submitStartAll() {
    if (pending || pollRef.current.offline || submitLock.current || !selectedStarts.length || (startWarning && !startRestChecked)) return;
    if (previewOnly && !startAction) { setError('此頁為樣式預覽。'); return; }
    submitLock.current = true; setPending(true); setError(null);
    setStartCount(selectedStarts.length);
    let targets = selectedStarts;
    let completeOwn: (() => void) | undefined;
    let writeAttempted = false;
    try {
      if (retryBatch !== null) {
        const ids = recoveredBatch.map(({ id }) => id);
        const snapshot = await checkWrites(ids);
        if (!snapshot || pollRef.current.offline) return;
        targets = selectedStarts.filter(({ id }) => {
          const entry = recoveredBatch.find((item) => item.id === id);
          return entry && reconcileWrite(entry, snapshot).phase === 'same';
        });
        if (!targets.length) return;
      }
      completeOwn = registerOwn(targets.map(({ id }) => id));
      // Re-run the server's existing start preflight on the reduced batch, with
      // the originals still supplying each match's expected fields.
      const warningKey = startWarning && startRestChecked && targets.length === selectedStarts.length ? startWarning.warningKey : undefined;
      const write = (key?: string) => (startAction ?? startBoardMatches)(startBatchForm(data.tournamentId, startRevision, targets, key));
      writeAttempted = true;
      let result = await write(warningKey);
      if (!warningKey && retryBatch === null && 'status' in result && reuseCallRest(result)) {
        result = await write(result.warningKey);
      }
      setStartRestChecked(false);
      if ('status' in result) {
        setStartRest({ request: JSON.stringify(targets.map(({ id }) => id)), warning: result });
        return;
      }
      setStartRest(undefined);
      startRevalidated.current = result.started.length > 0 || Boolean(result.failed?.matchId);
      if (result.started.length) showStarts(targets, result.started);
      if (retryBatch !== null) {
        const ids = targets.map(({ id }) => id);
        recovery.remove(result.started.map(({ matchId }) => matchId));
        if (result.failed?.error === MOVED_ERROR) recovery.rejectRetry(result.failed.matchId ? [result.failed.matchId] : ids);
        else recovery.remove(ids);
      }
      if (result.failed) {
        const match = targets.find(({ id }) => id === result.failed?.matchId);
        setStarted((ids) => [...ids, ...result.started.map(({ matchId }) => matchId)]);
        setError(match ? `${match.court === null ? '—' : `場地 ${match.court}`} · ${match.matchNoLabel ?? ''}：${result.failed.error}` : result.failed.error);
        if (retryBatch !== null && result.failed.error !== MOVED_ERROR) setRetryBatch(null);
      } else { closeStartList(); setStarted([]); }
    } catch {
      if (writeAttempted) {
        const group = recovery.add(targets.map((match) => matchSubmission(match, startRevision, { kind: 'batch-start' })), retryBatch ?? undefined);
        setRetryBatch(group);
        setStartRest(undefined); setStartRestChecked(false);
      }
      markOffline();
    } finally { completeOwn?.(); submitLock.current = false; setPending(false); }
  }
  function setPanel(match: BoardMatch | null) {
    if (!match) { setEditor(null); return; }
    const entry = uncertain.get(match.id);
    if (entry && 'match' in entry.before && entry.before.match && entry.draft) {
      setEditor({ match: entry.before.match, revision: entry.before.revision, draft: entry.draft });
    } else {
      const revision = unconfirmed.find((update) => update.match === match)?.revision ?? data.revision;
      setEditor({ match, revision });
    }
  }
  function reopenMatch(entry: RecoveryEntry) {
    const before = 'match' in entry.before ? entry.before.match : undefined;
    const match = serverData.matches.find(({ id }) => id === entry.id) ?? before;
    if (match) setPanel(match);
  }
  function reeditMatch(entry: RecoveryEntry) {
    const latest = loadFailed ? null : serverData.revision >= (entry.snapshot?.revision ?? 0) ? serverData : entry.snapshot;
    const match = latest?.matches.find(({ id }) => id === entry.id);
    recovery.remove([entry.id]);
    setDisableAfterMove(null);
    setEditor(match && latest ? { match, revision: latest.revision } : null);
    setPanelVersion((version) => version + 1);
  }
  function checkPanelRetry(entry: RecoveryEntry) {
    const latest = serverData.matches.find(({ id }) => id === entry.id);
    const before = 'match' in entry.before ? entry.before.match : undefined;
    if (!loadFailed && latest && before && serverData.revision >= (entry.snapshot?.revision ?? 0) && sameMatchRecord(latest, before)) return true;
    void checkWrites([entry.id]);
    return false;
  }
  const courts = boardCourts(data, day);
  const layout = courtLayout(courts.length);
  const dayMatches = matchesOnDay(data, day);
  const groups = scheduleGroups(dayMatches, division);
  const nextGroup = day === taipeiDay(now) && groups.length ? groups.find((group) => group.key === 'unscheduled' || Number(group.key) > now)?.key ?? 'end' : null;
  const nowMarker = <div className={styles.nowMarker}><span>{clock(now)}</span></div>;
  const waiting = dayMatches.filter((match) => match.boardStatus === 'wt').sort((a, b) => (a.court ?? 0) - (b.court ?? 0));
  const waitingToStart = waiting.filter(({ id }) => !uncertain.has(id));
  const selecting = callMode.active;
  const dimCourts = highlight !== null;
  const previewResults = previewOnly && search === initialUi?.search ? initialUi?.searchResults : undefined;
  const results = searchOpen ? previewResults ?? findTeams(dayMatches, search, info?.teams) : [];
  const dayOptions = data.days.map((date) => ({ value: date, label: `${Number(date.slice(5, 7))}/${Number(date.slice(8))}${date === taipeiDay(data.renderedAt) ? ' 今日' : ''}` }));
  const divisionLabel = data.divisions.find((entry) => entry.id === division)?.name ?? '全部組別';
  const groupFilter = (match: BoardMatch) => division !== '' && match.divisionId !== division;
  const liveNotices = tab === 'live' ? buildLiveNotices(ops, loadFailed) : [];
  function openStageOps(stageId: string, view: OpsTabView) {
    const url = new URL(window.location.href);
    url.searchParams.set('tab', 'ops');
    url.searchParams.set('stage', stageId);
    url.searchParams.set('view', view);
    window.history.replaceState(null, '', url);
  }
  function switchTab(next: string, teamId?: string) {
    if (next !== tab) setTabMotion(true);
    const url = new URL(window.location.href);
    if (next === 'live' && !previewOnly) url.searchParams.delete('tab'); else url.searchParams.set('tab', next);
    if (next === 'ops' && tab !== 'ops') {
      url.searchParams.set('view', 'chart');
      const stage = ops?.list.stages.find((row) => row.stageId === url.searchParams.get('stage')) ?? ops?.list.stages[0];
      if (stage) url.searchParams.set('stage', stage.stageId);
    }
    if (next === 'info' && (teamId || tab !== 'info')) url.searchParams.set('view', 'team');
    if (teamId) { setDivision(''); }
    if (teamId) url.searchParams.set('team', teamId); else url.searchParams.delete('team');
    window.history.replaceState(null, '', url);
  }
  const showOfflineWriteWarning = poll.offline && offlineWriteBlocked;
  return <OwnChangesContext.Provider value={registerOwn}><main ref={boardRef} className={`${styles.board} ${(uncertain.size > 0 || showOfflineWriteWarning) ? styles.recoveryBoard : ''} ${tab !== 'live' ? styles.opsPage : ''} ${selecting ? styles.callMode : ''} ${previewOnly && initialUi?.courtsOnly ? styles.courtsOnly : ''}`} data-theme="light" data-board data-offline={poll.offline || undefined} onClickCapture={(event) => { if (!(event.target as Element).closest('[data-undo], [data-court][aria-disabled="true"]')) {
    // A trusted checkbox click toggles before capture. Defer the parent render
    // until React has read that native checked value in its change handler.
    if (feedback.length) setTimeout(() => setFeedback((entries) => entries.filter((entry) => !feedback.includes(entry))), 0);
  } }} onClick={() => { if (callMode.picking) dispatchCall({ type: 'cancel-pick' }); if (highlight !== null) { setHighlight(null); setSearchOpen(false); } }}>
    <header className={`${styles.top} ${poll.offline ? styles.offline : ''}`}>
      <div className={styles.topRow} data-search-expanded={searchExpanded || undefined} onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.nativeEvent.isComposing || !searchRef.current?.contains(event.target as Node)) return;
        event.preventDefault();
        closeSearch();
      }}>
      <div className={styles.titleAndTabs}>
        <div className={styles.brand}>
          <button type="button" className={styles.menuButton} aria-label="選單" aria-expanded={menuOpen} aria-controls="board-entrances" popoverTarget="board-entrances"><Icon name="menu" size={22} /></button>
          <h1>{data.name}</h1>
          <div id="board-entrances" ref={menuRef} popover="auto" className={styles.entrances}>
            <Link href={`/t/${data.tournamentId}`}><ListItem title="回到賽事設定" /></Link>
            <Link href="/"><ListItem title="回賽事列表" /></Link>
          </div>
        </div>
        <nav className={styles.tabs} aria-label="主控板分頁"><SlidingIndicator value={tab} className={styles.tabIndicator} />{[ ['live', '現場'], ['ops', '賽務'], ['info', '資訊'] ].map(([value, label]) => <Button key={value} variant="ghost" size="md" aria-current={tab === value ? 'page' : undefined} onClick={() => switchTab(value)}>{label}{value === 'ops' && tab !== 'ops' && ops?.list.stages.some((row) => row.pending) && <i className={styles.opsDot} aria-label="待處理" />}</Button>)}</nav>
      </div>
      <div className={styles.filters}>
        <div className={styles.filterControl}><span aria-hidden="true">{dayOptions.find((entry) => entry.value === day)?.label}</span><Select aria-label="比賽日" size="md" value={day} className={day !== defaultBoardDay(data.days, data.renderedAt) ? styles.filtered : ''} options={dayOptions} onChange={(event) => { closeModes(); setDay(event.target.value); }} /></div>
        {tab !== 'ops' && <div className={styles.filterControl}><span aria-hidden="true">{divisionLabel}</span><Select aria-label="組別" size="md" value={division} className={division ? styles.filtered : ''} options={[{ value: '', label: '全部組別' }, ...data.divisions.map((entry) => ({ value: entry.id, label: entry.name }))]} onChange={(event) => setDivision(event.target.value)} /></div>}
      </div>
        <button ref={searchTrigger} type="button" className={styles.searchTrigger} aria-label="找隊伍" aria-controls="board-search" aria-expanded={searchExpanded} onClick={(event) => {
          event.stopPropagation();
          setSearchExpanded(true);
        }}><Icon name="search" size={18} /></button>
        <div id="board-search" ref={searchRef} data-preview-focus={previewOnly && initialUi?.searchOpen && searchOpen || undefined} className={styles.search} onClick={(event) => event.stopPropagation()}>
          <Input aria-label="找隊伍" placeholder="找隊伍" iconLeft="search" size="md" value={search} onFocus={() => { setSearchMotion(true); setSearchOpen(true); }} onChange={(event) => { setSearch(event.target.value); setSearchMotion(true); setSearchOpen(true); if (!event.target.value) setHighlight(null); }} />
          {search && <button type="button" className={`${styles.clearSearch} ${styles.clearQuery}`} aria-label="清除搜尋" onClick={() => { setSearch(''); setHighlight(null); setSearchOpen(false); }}><Icon name="x" size={16} /></button>}
          <button type="button" className={`${styles.clearSearch} ${styles.closeSearch}`} aria-label="關閉搜尋" onClick={closeSearch}><Icon name="x" size={16} /></button>
          {results.length > 0 && <div className={`${styles.searchResults} ${searchMotion ? styles.menuEnter : ''}`} style={{ width: previewOnly ? initialUi?.searchWidth ?? 400 : 400 }}>{results.map(({ id, name, divisionName, current, next }) => {
            const withdrawn = withdrawalAvailable ? info?.pages[id]?.withdrawn : undefined;
            const fixture = previewResults && next ? scheduledTeamFixture(next, day) : teamNextFixture(data.matches, id, day, ops, withdrawn, data.teamStages);
            return <div className={styles.searchResult} key={id}>
              <button className={highlight !== null && highlight === current?.court ? styles.searchSelected : ''} onClick={() => { setHighlight(current?.court ?? null); }}><span><b>{name}</b><small>{divisionName}</small></span>
                {current ? <span className={styles.searchCourt}><span>{current.court !== null && '場地 '}<b>{current.court ?? '—'}</b></span><small>{statusText[current.boardStatus]}</small></span>
                  : <span className={styles.searchNext}>{fixture.kind === 'scheduled' ? <>下一場 {fixture.when && `${fixture.when}・`}<span>{fixture.court !== null && '場地 '}<b>{fixture.court ?? '—'}</b></span></> : fixture.text}</span>}
              </button><button className={styles.teamEntry} aria-label={`查看${name}資訊`} onClick={() => { closeSearch(); switchTab('info', id); }}><Icon name="arrow-right" size={18} /></button>
            </div>;
          })}</div>}

        </div>
        <ConnectionStatus offline={poll.offline} time={clock(poll.lastDataAt)} />
      </div>
    </header>
    {(liveNotices.length > 0 || uncertain.size > 0 || showOfflineWriteWarning) && <div className={styles.swissRedrawNotices}>
      {showOfflineWriteWarning && <Callout tone="warning" role="alert" body={OFFLINE_BEFORE_SEND} />}
      {[...recoveryGroups.values()].map((group) => {
        const [entry] = group;
        const batch = entry.operation.kind === 'batch-start';
        const undoWrite = entry.operation.kind === 'undo';
        const open = batch ? () => reopenBatch(group) : entry.draft ? () => reopenMatch(entry) : undefined;
        const edit = undoWrite || batch ? reeditMatch : undefined;
        return <WriteRecoveryNotice key={entry.group} entries={group} offline={poll.offline}
          onCheck={() => { void checkWrites(group.map(({ id }) => id)); }} onReview={() => recovery.remove(group.map(({ id }) => id))}
          onOpen={open} onEdit={edit} onRetry={undoWrite ? () => { void retryUndo(entry); } : undefined} />;
      })}
      {liveNotices.map(({ key, tone, text, stageId, view }) => <Callout key={key} tone={tone} role="status" inlineAction
        body={text}
        action={<Button variant="secondary" size="md" onClick={() => { setTabMotion(true); openStageOps(stageId, view); }}>{view === 'rank' ? '前往排名' : '前往賽務'}</Button>} />)}
    </div>}
    <section className={`${styles.left} ${tabMotion ? styles.tabContent : ''}`} aria-label="場地" hidden={tab !== 'live'}>
      <nav className={`${styles.quick} ${selecting ? styles.mode : ''}`} aria-label="快速操作">
        {selecting ? <b><><Icon name="list-checks" size={20} />叫場中</></b> : <>
          <Button variant="ghost" size="lg" iconLeft="play" disabled={!waitingToStart.length} onClick={() => { setError(null); setStarted([]); setStartList(waitingToStart); setStartRevision(data.revision); selectStarts(waitingToStart.map((match) => match.id)); }}>全部開始</Button>
          <Button variant="ghost" size="lg" iconLeft="megaphone" disabled={!features.announce || !data.published} aria-disabled={!features.announce || !data.published} onClick={() => setAnnouncing(true)}>公告</Button>
          <Button variant="ghost" size="lg" iconLeft="ban" disabled={!features.courtDisable || courtToggleLocked} aria-disabled={!features.courtDisable || courtToggleLocked} onClick={() => { setDisableError(null); setDisabling(true); }}>場地停用</Button>
          <Button size="lg" iconLeft="list-checks" className={styles.batchButton} onClick={() => enterCall('batch')}>批次叫場</Button>
        </>}
      </nav>
      {selecting ? <CallMode groupOrder={scheduleGroups(dayMatches).flatMap((group) => group.matches)} data={data} state={callMode} dispatch={dispatchCall} day={day} pending={pending} offline={poll.offline || blockedCalls} error={error} warning={callWarning} checked={callRestChecked} setChecked={setCallRestChecked} submit={submitCalls} /> : <div className={`${styles.courts} ${layout.columns === 2 ? styles.twoColumns : ''} ${dimCourts ? styles.dimBlock : ''}`} style={{ '--court-count': courts.length, '--rows': layout.rowsPerColumn, '--columns': layout.columns } as CSSProperties} data-courts>
        {courts.map((court) => {
          const reopening = undoPending !== null && undoPending.match.court === court.courtNo;
          const saved = reopening ? undoPending : !court.match && !court.disabled ? feedbackForCourt(feedback, court.courtNo, previewOnly && initialUi?.freezeFeedback ? data.renderedAt : now) : null;
          const match = saved?.match ?? court.match;
          const courtUncertain = uncertain.get(`court:${court.courtNo}`) ?? (match && uncertain.get(match.id));
          const dim = dimCourts && !(highlight === court.courtNo);
          const CourtRow = 'div';
          return <CourtRow role="button" tabIndex={court.disabled || reopening ? -1 : 0} onKeyDown={(event) => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); event.currentTarget.click(); } }} key={court.courtNo} data-court={court.courtNo} data-feedback={saved ? true : undefined} data-state={court.disabled ? 'ps' : court.status} aria-disabled={court.disabled || reopening} aria-busy={reopening || undefined} className={`${styles.court} ${styles[court.disabled ? 'ps' : court.status]} ${saved ? styles.savedCourt : ''} ${dim ? styles.dim : ''} ${court.match && groupFilter(court.match) ? styles.otherDivision : ''} ${highlight === court.courtNo ? styles.selected : ''}`} aria-label={`場地 ${court.courtNo}`} onClick={(event) => {
            event.stopPropagation();
            if (court.disabled || reopening) return;
            if (previewOnly && initialUi?.courtsOnly) { const status = court.status === 'gy' ? 'wt' : court.status === 'wt' ? 'lv' : 'no'; setDemoStates((states) => ({ ...states, [court.courtNo]: status })); return; }
            setSearchOpen(false); setHighlight(null);
            setError(null);
            if (courtEntry(court.match, saved) === 'panel') setPanel(court.match); else enterCall('court', court.courtNo);
          }}>
            {(!court.disabled || reopening) && <CourtSurface state={saved ? 'saved' : court.status} />}
            {saved && !reopening && <SavedCountdown key={`${saved.match.id}-${saved.savedAt}`} savedAt={saved.savedAt} now={now} />}
            {!saved && !court.disabled && court.status === 'lv' && <CourtFire />}
            <span className={styles.courtInner} key={`${court.status}-${match?.id ?? ''}`}>
              <span className={styles.courtNumber}><b>{court.courtNo}</b>{!court.disabled && court.status !== 'gy' && <Icon className={styles.stateIcon} name={court.status === 'lv' ? 'play' : 'pause'} />}</span>
              {court.disabled && <Tag className={styles.disabledTag}>停用</Tag>}
              {courtUncertain && <Tag className={styles.recoveryCourtTag}>尚未確認</Tag>}
              {saved && <><span className={styles.savedLabel}><Icon name="check" size={18} strokeWidth={3} />已儲存</span><span className={styles.teams}><span className={(match!.scoreA ?? 0) > (match!.scoreB ?? 0) ? styles.winner : styles.loser}>{match!.teamA}</span><span className={(match!.scoreB ?? 0) > (match!.scoreA ?? 0) ? styles.winner : styles.loser}>{match!.teamB}</span></span><span className={styles.savedScores}><b className={(match!.scoreA ?? 0) > (match!.scoreB ?? 0) ? styles.winScore : styles.loser}>{match!.scoreA}</b><b className={(match!.scoreB ?? 0) > (match!.scoreA ?? 0) ? styles.winScore : styles.loser}>{match!.scoreB}</b></span></>}
              {saved?.undoable && <button data-undo className={styles.undoScore} disabled={poll.offline || undoPending !== null} onClick={(event) => { event.stopPropagation(); void undo(saved); }}>{reopening ? '復原中' : '復原'}</button>}
              {!court.disabled && match && !saved && <><span className={styles.group}><span>{match.divisionName}</span><span>{match.roundLabel}</span></span><span className={styles.teams}><span>{match.teamA}</span><span>{match.teamB}</span></span><span className={styles.courtStatus}>{court.status === 'lv' ? <span className={styles.minutes}><em>已進行</em><b>{elapsedMinutes(match.actualStartedAt, now)}</b><small>分</small></span> : <span className={styles.called}><span>已叫場，</span><span>等待開始</span></span>}</span></>}
            </span>
          </CourtRow>;
        })}
      </div>}
    </section>
    <section className={`${styles.schedule} ${tabMotion ? styles.tabContent : ''} ${division ? styles.filteredSchedule : ''}`} aria-label="賽程" hidden={tab !== 'live'}>
      <header className={styles.scheduleTitle}><h2>賽程</h2></header>
      {division && <div className={styles.filterReminder}><span>只顯示{divisionLabel}</span><Button variant="ghost" size="md" onClick={() => setDivision('')}>清除</Button></div>}
      <div className={styles.scheduleScroll} ref={scheduleRef}>
        {groups.map((group) => {
          const collapsed = group.collapsed && !expanded[group.key];
          const sections = new Map<string, BoardMatch[]>();
          for (const match of group.matches) {
            const section = sections.get(match.callGroupKey);
            if (section) section.push(match);
            else sections.set(match.callGroupKey, [match]);
          }
          return <div key={group.key}>
            {nextGroup === group.key && nowMarker}
            <button className={`${styles.timeGroup} ${group.collapsed ? styles.finishedGroup : styles.activeGroup}`} onClick={() => setExpanded({ ...expanded, [group.key]: !expanded[group.key] })} aria-expanded={!collapsed}><time>{group.time}</time>{group.collapsed && <><span>已完賽 {group.matches.length} 場</span><Icon className={styles.timeChevron} name="chevron-down" size={20} /></>}</button>
            {!collapsed && [...sections].map(([sectionKey, entries]) => {
              const titles = [...new Set(entries.map((match) => match.roundLabel))].join('／');
              const label = [entries[0].divisionName, titles].filter(Boolean).join(' ');
              const showSubgroup = entries.some((match) => match.boardStatus === 'no');
              const eligible = showSubgroup ? entries.filter((match) => canSelectMatch(data, callMode, match)) : [];
              const selectedCount = eligible.filter((match) => callMode.entries.some((entry) => entry.matchId === match.id)).length;
              const checked = selectedCount > 0 && selectedCount === eligible.length;
              return <div key={sectionKey}>
                {showSubgroup && <div className={styles.subgroup} hidden={!selecting} inert={!selecting} aria-hidden={!selecting}><b>{label}</b><span className={styles.subgroupCount}>{entries.length} 場</span><BoardCheck hideLabel label={`${label} 全選`} checked={checked} mixed={selectedCount > 0 && !checked} disabled={pending || eligible.length === 0} onChange={() => dispatchCall({ type: 'toggle-round', matchIds: entries.map((m) => m.id) })} /></div>}
                {entries.map((match) => {
                  const selected = selecting ? callMode.entries.find((e) => e.matchId === match.id) : undefined;
                  const displayReasons = selecting ? scheduleCallReasons(data, callMode, match) : [];
                  const blocked = !canSelectMatch(data, callMode, match);
                  const changedCourt = selected?.courtNo !== null && selected !== undefined && selected.courtNo !== match.court;
                  const winA = match.scoreA !== null && match.scoreB !== null && match.scoreA > match.scoreB;
                  const winB = match.scoreA !== null && match.scoreB !== null && match.scoreB > match.scoreA;
                  const reopeningMatch = undoPending?.match.id === match.id;
                  const unresolved = uncertain.has(match.id);
                  return <div key={match.id} data-match={match.id} className={`${styles.scheduleRow} ${pollHighlights.ids.has(match.id) ? styles.pollChanged : ''} ${styles[match.boardStatus]} ${selected ? styles.rowSelected : ''} ${selecting && blocked ? styles.blocked : ''} ${selecting && displayReasons.length ? styles.badCallSchedule : ''}`} role="button" tabIndex={selecting && blocked || reopeningMatch ? -1 : 0} aria-disabled={selecting && blocked || reopeningMatch || undefined} onClick={() => {
                    if (pending || callMode.swapAsk || reopeningMatch) return;
                    if (selecting) { if (blocked && !selected) return; dispatchCall({ type: 'toggle', matchId: match.id }); }
                    else if (match.boardStatus === 'no' && !unresolved) enterCall('match', match.id);
                    else setPanel(match);
                  }} onKeyDown={(event) => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); event.currentTarget.click(); } }}>
                    {pollHighlights.ids.has(match.id) && <span key={pollHighlights.generation} aria-hidden="true" className={styles.pollHighlight} />}
                    <span className={`${styles.courtField} ${match.boardStatus === 'no' ? styles.plannedCourt : ''} ${changedCourt ? styles.changedCourt : ''}`}><b>{scheduleCourt(callMode, match) ?? '—'}</b></span>
                    <span className={styles.matchNumber}>{shortMatchNo(match)}</span><span className={styles.group}><span>{match.divisionName}</span><span>{match.roundLabel}</span></span>
                    <span className={styles.scheduleTeams}>{unresolved && <Tag className={styles.recoveryRowTag}>尚未確認</Tag>}<span className={winA ? styles.winner : match.boardStatus === 'dn' ? styles.loser : ''}>{match.teamA}</span><span className={winB ? styles.winner : match.boardStatus === 'dn' ? styles.loser : ''}>{match.teamB}</span></span>
                    {selecting && match.boardStatus === 'no' ? <span className={styles.reason}>{displayReasons.length ? conflictText(data, match.id, displayReasons, selected?.courtNo) || callReasonText[displayReasons[0]] : ''}</span> : <Tag className={`${styles.statusTag} ${styles[match.boardStatus]}`}><span className={styles.statusText}>{statusText[match.boardStatus]}</span><span hidden className={styles.statusIcon}><Icon name={match.boardStatus === 'lv' ? 'play' : match.boardStatus === 'wt' ? 'pause' : 'check'} size={14} /></span></Tag>}
                    {selecting && match.boardStatus === 'no' ? <BoardCheck label={`${match.matchNoLabel} 叫場`} hideLabel checked={Boolean(selected)} disabled={pending || (blocked && !selected)} onChange={() => dispatchCall({ type: 'toggle', matchId: match.id })} /> : <span className={styles.scores}>{match.boardStatus === 'dn' && <><b className={winA ? styles.winScore : styles.loser}>{match.scoreA}</b><b className={winB ? styles.winScore : styles.loser}>{match.scoreB}</b></>}</span>}
                  </div>;
                })}
              </div>;
            })}
          </div>;
        })}
        {nextGroup === 'end' && nowMarker}
      </div>
    </section>
    {notice && <Toast className={styles.toast} message={notice} />}
    {tab !== 'live' && <CourtStrip courts={courts} onReturn={() => switchTab('live')} />}
    {tab === 'ops' && <OpsTab offline={poll.offline} animateEntry={tabMotion} actions={opsActions} tournamentId={data.tournamentId} revision={data.revision} chartUi={previewOnly ? initialUi?.chart : undefined} onMatch={(id) => { const match = data.matches.find((match) => match.id === id); if (match && (match.boardStatus === 'lv' || match.boardStatus === 'dn')) setReadOnlyMatch(match); }} ops={ops} initialStage={previewOnly ? initialUi?.stage : undefined} initialView={previewOnly ? initialUi?.view : undefined} />}
    {tab === 'info' && <InfoTab onRefresh={router.refresh} tournamentName={data.name} animateEntry={tabMotion} withdrawalAvailable={withdrawalAvailable} tournamentId={previewOnly ? undefined : data.tournamentId} operationLog={operationLog} info={info} division={division} initialTeam={previewOnly ? initialUi?.infoTeam : undefined} initialView={previewOnly ? initialUi?.infoView : undefined} />}
    {disabling && <CourtDisables initialAwaitingMove={previewOnly ? initialUi?.courtDisableAwaitingMove : undefined} data={data} offline={poll.offline} pending={disablePending} error={disableError} onToggle={(courtNo, disabled) => { void toggleCourt(courtNo, disabled); }} onClose={() => setDisabling(false)} onMove={(match) => { setDisabling(false); setDisableAfterMove({ courtNo: match.court!, matchId: match.id }); setPanel(match); }} />}
    {announcing && <Announcements tournamentId={data.tournamentId} items={ops?.announcements ?? []} now={now} offline={poll.offline} onClose={() => setAnnouncing(false)} onRefresh={router.refresh} onOffline={markOffline} actions={announcementActions} initialUi={previewOnly ? initialUi?.announcement : undefined} />}
    {finished.prompt && <StageFinished prompt={finished.prompt} onClose={finished.dismiss} onGo={() => {
      openStageOps(finished.prompt!.stageId, finished.prompt!.view); finished.dismiss();
    }} />}
    {readOnlyMatch && <ReadOnlyMatchPanel match={readOnlyMatch} now={now} onClose={() => setReadOnlyMatch(null)} />}
    {panel && <MatchPanel key={`${panel.id}:${panelVersion}`} match={panel} data={data} expectedRevision={editor?.revision} draft={editor?.draft}
      reuseCallRest={reuseCallRest}
      offlineWriteBlocked={showOfflineWriteWarning} onOfflineWriteBlocked={() => setOfflineWriteBlocked(true)}
      onUncertain={(entries) => { recovery.add(entries); }} recovery={recoveryPanel ? {
        entries: recoveryGroup(uncertain, recoveryPanel.group).map(showLatest),
        check: () => { void checkWrites(recoveryGroup(uncertain, recoveryPanel.group).map(({ id }) => id)); },
        review: () => { recovery.remove(recoveryGroup(uncertain, recoveryPanel.group).map(({ id }) => id)); setPanel(null); setDisableAfterMove(null); },
        edit: () => reeditMatch(recoveryPanel),
        canRetry: () => Boolean(recoveryPanel.draft && checkPanelRetry(recoveryPanel)),
        resolved: (stale) => stale ? recovery.rejectRetry([panel.id]) : recovery.remove([panel.id]),
      } : undefined} now={now} offline={poll.offline} previewOnly={previewOnly} moveActions={moveActions} scoreActions={scoreActions} initialUi={disableAfterMove?.matchId === panel.id ? { view: 'move' } : previewOnly && initialUi?.panel?.matchId === panel.id ? initialUi.panel.ui : undoPanelScores(undoPreselect, panel)} onMoved={async () => { const flow = disableAfterMove; setDisableAfterMove(null); await finishDisableMove(flow, panel.id, true, toggleCourt); }} onStarted={(match, result) => showStarts([match], [result])} onMatchChanged={(entry) => showMatchUpdates([entry])} onScoreSaved={showScore} onOffline={markOffline} onRefresh={refresh} onClose={() => { setPanel(null); setDisableAfterMove(null); }} />}
    {startList && <div className={styles.startHost}><ProductDialog boardKeyboard compactControls open width={640} title="全部開始" pending={pending} onClose={closeStartList} error={error} footer={<><span className={styles.spacer} /><Button loading={pending && startLoading} disabled={pending || poll.offline || !selectedStarts.length || (startWarning !== undefined && !startRestChecked)} onClick={submitStartAll}>{pending ? '開始中' : '開始'}（{pending ? startCount : selectedStarts.length} 場）</Button></>}>
      {retryBatch !== null && <WriteRecoveryNotice entries={recoveredBatch.map(showLatest)} offline={poll.offline}
        onCheck={() => { void checkWrites(recoveredBatch.map(({ id }) => id)); }}
        onEdit={(entry) => { closeStartList(); reeditMatch(entry); }} />}
      <div className={styles.allRow}><BoardCheck label="全選" mixed={selectedStarts.length > 0 && selectedStarts.length < remainingStarts.length} checked={selectedStarts.length === remainingStarts.length} disabled={pending} onChange={(checked) => selectStarts(checked ? remainingStarts.map((match) => match.id) : [])} /></div>
      {startWarning && <LiveRestCheck warning={startWarning} action="開始" checked={startRestChecked} disabled={pending || poll.offline} onChange={setStartRestChecked} />}
      <div className={styles.startList}>{startList.map((match) => {
        const status = startRowStatus(match.id);
        return <div className={`${styles.startRow} ${!startSelected.includes(match.id) ? styles.startUnselected : ''}`} key={match.id} onClick={() => { if (!pending && remainingStarts.some(({ id }) => id === match.id)) selectStarts(startSelected.includes(match.id) ? startSelected.filter((id) => id !== match.id) : [...startSelected, match.id]); }}><b>{match.court}</b><span className={styles.group}><span>{match.divisionName}</span><span>{match.startRoundLabel}</span></span><span className={styles.teams}><span>{match.teamA}</span><span>{match.teamB}</span></span>{status ? <Tag>{statusText[status]}</Tag> : <BoardCheck label={match.court === null ? '—' : `場地 ${match.court}`} hideLabel disabled={pending || !remainingStarts.some(({ id }) => id === match.id)} checked={startSelected.includes(match.id)} onChange={(checked) => selectStarts(checked ? [...startSelected, match.id] : startSelected.filter((id) => id !== match.id))} />}</div>;
      })}</div>
    </ProductDialog></div>}
  </main></OwnChangesContext.Provider>;
}
/** The DS supplies the box; a native input supplies the 44px hit target and keyboard semantics. */
export function BoardCheck({ checked, onChange, label, hideLabel = false, disabled = false, mixed = false }: { checked: boolean; onChange: (checked: boolean) => void; label: string; hideLabel?: boolean; disabled?: boolean; mixed?: boolean }) {
  return <span className={`${styles.check} ${mixed ? styles.mixedCheck : ''}`} onClick={(event) => event.stopPropagation()}><input type="checkbox" aria-checked={mixed ? 'mixed' : checked} ref={(node) => { if (node) node.indeterminate = mixed; }} aria-label={label} checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} /><span className={styles.checkBox} aria-hidden="true"><Checkbox checked={checked || mixed} disabled={disabled} /></span>{!hideLabel && <span>{label}</span>}</span>;
}
