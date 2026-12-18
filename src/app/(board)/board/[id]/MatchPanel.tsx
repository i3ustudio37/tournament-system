'use client';

import { useOwnChange } from './OwnChanges';
import { useDelayedFlag } from '@/lib/board/use-delayed-flag';

import { useEffect, useRef, useState } from 'react';
import { Button, Callout, Input, Tag } from '@/ds';
import { ProductDialog } from '@/components/ProductDialog';
import { adjustMatch, type AdjustState } from '@/app/(app)/t/[id]/schedule/actions';
import { forfeitMatch, saveScore, setMatchStart, type StartedMatch } from '@/app/(app)/t/[id]/scoring/actions';
import { emptyStartState } from '@/app/(app)/t/[id]/scoring/expectation';
import { adjustRequest, callTargetForm, moveCalledForm, emptyScoreState, forfeitForm, rankConfirmedScoreForm, scoreForm, startForm, wasSaved } from '@/lib/board/forms';
import { CANCEL_START_COPY, cancelStartFailureMessage } from '@/lib/board/cancel-start-copy';
import { MOVED_ERROR } from '@/app/(app)/t/[id]/scoring/messages';
import { blockedReasonApplies, canConfirmRank, isRankBlockedMessage, RANK_CONFIRM_COPY, rankBlockedRows, rankConfirmLines, type RankBlockedList, type RankConfirm } from '@/lib/board/rank-confirm';
import { elapsedMinutes, shortMatchNo, moveCourtOptions, type BoardData, type BoardMatch, initialPadScores } from '@/lib/board/model';
import { rollbackRows, rollbackFailureMessage, canApplyRollback, type RollbackPreview } from '@/lib/board/rollback-correction';
import { canConfirmVoid, VOID_COPY, voidBlockedMessage, voidBlockedRows, voidExpectedFromMatch, voidFailureMessage, type VoidBlockedRow } from '@/lib/board/void-result';
import { pendingFeedback, type MatchFeedback } from '@/lib/board/match-feedback';
import { applyCalls, cancelBoardCall, rollbackBoardScore, startBoardMatch, voidBoardResult } from './actions';
import { activeLiveRest, type LiveBufferConfirmation } from '@/lib/board/live-buffer';
import { LiveRestCheck } from './CallMode';
import { matchWriteError } from '@/lib/stages/match-write-response';
import { matchSubmission, OFFLINE_BEFORE_SEND, type PanelDraft, type PanelView, type RecoveryEntry, type Submission } from '@/lib/board/write-recovery';
import { WriteRecoveryNotice } from './WriteRecoveryNotice';
import { BoardActionDialog } from './BoardActionDialog';
import { BOARD_EDITING, BOARD_INTERACTIVE, boardEnterConfirms, boardScoreTabOrder, boardShortcutAllowed, scoreDigit, type ScoreDigit } from '@/lib/board/keyboard';
import styles from './board.module.css';

export interface PanelScoreActions { saveScore: typeof saveScore; forfeitMatch: typeof forfeitMatch }
export interface PanelMoveActions { adjustMatch: typeof adjustMatch; applyCalls: typeof applyCalls }
export type { PanelView } from '@/lib/board/write-recovery';
interface PanelRecovery {
  entries: readonly RecoveryEntry[];
  check: () => void;
  review: () => void;
  edit: () => void;
  canRetry: () => boolean;
  resolved: (stale: boolean) => void;
}
export interface PanelInitialUi { view?: PanelView; a?: number | null; b?: number | null; forfeiting?: 'a' | 'b'; targetCourt?: number; error?: string }
export function MatchPanel({ match, data, now, offline, offlineWriteBlocked, onOfflineWriteBlocked, previewOnly, initialUi, draft, expectedRevision, recovery, onUncertain, moveActions, scoreActions, onMoved, onScoreSaved, onStarted, onMatchChanged, onOffline, onRefresh, onClose, reuseCallRest }: {
  match: BoardMatch; data: BoardData; now: number; offline: boolean; previewOnly: boolean;
  offlineWriteBlocked?: boolean; onOfflineWriteBlocked?: () => void;
  expectedRevision?: number; draft?: PanelDraft; recovery?: PanelRecovery; onUncertain?: (entries: Submission[]) => void;
  scoreActions?: PanelScoreActions; moveActions?: PanelMoveActions; onMoved?: () => Promise<void>; initialUi?: PanelInitialUi; onScoreSaved: (match: BoardMatch, a: number, b: number, undoable: boolean, revision?: number) => void;
  onMatchChanged?: (entry: MatchFeedback) => void;
  onStarted?: (match: BoardMatch, result: StartedMatch) => void;
  reuseCallRest?: (warning: LiveBufferConfirmation) => boolean;
  onOffline: () => void; onRefresh: () => void; onClose: () => void;
}) {
  const registerOwn = useOwnChange();
  const [formRevision] = useState(expectedRevision ?? data.revision);
  const unresolved = Boolean(recovery?.entries.length);
  const [view, setView] = useState<PanelView>(draft?.view ?? initialUi?.view ?? (match.boardStatus === 'lv' ? 'score' : 'main'));
  const initial = initialPadScores(match);
  const [a, setA] = useState<number | null>(draft ? draft.a : initialUi?.a === undefined ? initial.a : initialUi.a);
  const [b, setB] = useState<number | null>(draft ? draft.b : initialUi?.b === undefined ? initial.b : initialUi.b);
  const [forfeiting, setForfeiting] = useState<'a' | 'b'>(draft?.forfeiting ?? initialUi?.forfeiting ?? 'a');
  const forfeitWinScore = match.forfeitWinScore ?? match.pointsToWin;
  const forfeitLoseScore = match.forfeitLoseScore ?? 0;
  const [targetCourt, setTargetCourt] = useState<number | null>(draft?.targetCourt ?? initialUi?.targetCourt ?? null);
  const [warning, setWarning] = useState<AdjustState | undefined>(draft?.warning);
  const [moveFailure, setMoveFailure] = useState<AdjustState>();
  const [startRest, setStartRest] = useState<LiveBufferConfirmation | undefined>(draft?.startRest);
  const startWarning = activeLiveRest(startRest, now);
  const [error, setError] = useState<string | null>(initialUi?.error ?? null);
  const [pending, setPending] = useState(false);
  const loading = useDelayedFlag(pending);
  const [cascade, setCascade] = useState<RollbackPreview | null>(draft?.cascade ?? null);
  const [checked, setChecked] = useState(draft?.checked ?? false);
  const [voidNotice, setVoidNotice] = useState<string | null>(null);
  const [voidRows, setVoidRows] = useState<{ rows: VoidBlockedRow[]; more: boolean } | null>(null);
  const [rankRows, setRankRows] = useState<{ rows: VoidBlockedRow[]; more: boolean } | null>(null);
  const [rankConfirm, setRankConfirm] = useState<RankConfirm | null>(draft?.rankConfirm ?? null);
  const [laterScored, setLaterScored] = useState(false);
  const lock = useRef(false);
  const host = useRef<HTMLDivElement>(null);
  const previousView = useRef(view);
  useEffect(() => {
    const previous = previousView.current;
    previousView.current = view;
    if ((previous === 'rollback' || previous === 'cancel-start') && view === 'score') {
      host.current?.querySelector<HTMLElement>('[data-score-keys] button[tabindex="0"]')?.focus();
    }
    if (view !== 'rollback' && view !== 'void' && view !== 'rank-confirm' && view !== 'cancel-start') return;
    const dialog = host.current?.querySelector<HTMLElement>('[role="dialog"]');
    (dialog?.querySelector<HTMLElement>('input[type="checkbox"]:not(:disabled)') ?? dialog)?.focus();
  }, [view]);
  function captureDraft(): PanelDraft {
    return { view, a, b, forfeiting, targetCourt, checked, warning, startRest, cascade, rankConfirm };
  }
  function capture(operation: Parameters<typeof matchSubmission>[2], revision = formRevision) {
    return matchSubmission(match, revision, operation, captureDraft());
  }
  async function send<Result>(entries: Submission[], write: () => Promise<Result>, retry = false): Promise<Result> {
    let result: Result;
    try { result = await write(); }
    catch (error) { onUncertain?.(entries); throw error; }
    if (retry && result && typeof result === 'object') {
      const stale = ('error' in result && (result.error === MOVED_ERROR || result.error === matchWriteError('stale_revision', 'adjust')))
        || ('code' in result && (result.code === 'stale_revision' || result.code === 'stale_target'));
      recovery?.resolved(stale);
    }
    return result;
  }
  const rows = cascade === null ? null : rollbackRows(cascade, data.matches);
  function rollbackRequest(options: { preview: true } | { preview: false; expectedRevision: number; confirm: string[] }) {
    if (match.divisionId === null || match.teamAId === null || match.teamBId === null || a === null || b === null) return Promise.resolve({ ok: false as const, code: 'invalid_payload' as const });
    return rollbackBoardScore(data.tournamentId, { ...match, tournamentId: data.tournamentId,
      divisionId: match.divisionId, teamAId: match.teamAId, teamBId: match.teamBId,
      actualStartedAt: match.actualStartedAt ?? null },
      { scoreA: a, scoreB: b, endScores: null, status: 'done' }, options);
  }
  async function applyRollback() {
    if (!canApplyRollback(cascade, checked, offline || pending || unresolved) || lock.current || cascade === null || previewOnly) return;
    lock.current = true; setPending(true);
    const completeOwn = registerOwn([match.id, ...cascade.voids.map((entry) => entry.match_id)]);
    try {
      const related = new Map([...cascade.moved, ...cascade.voids].map((entry) => [entry.match_id, entry.match_no]));
      related.delete(match.id);
      const operation = { kind: 'rollback', a: a!, b: b! } as const;
      const entries: Submission[] = [capture(operation), ...Array.from(related, ([id, no]) => ({
        id, label: `第 ${no} 場`, operation,
        before: { match: data.matches.find((entry) => entry.id === id), revision: cascade.revision },
      }))];
      const result = await send(entries, () => rollbackRequest({ preview: false, expectedRevision: cascade.revision, confirm: cascade.voids.map((v) => v.match_id) }));
      if (result.ok && result.code === 'applied') finishScore(a!, b!, false, result.revision);
      else if (result.code === 'stale_cascade' && rollbackRows(result, data.matches) !== null) { setCascade(result); setChecked(false); }
      else { setCascade(null); setChecked(false); setView('score'); setError(result.code === 'group_confirmation' ? result.error : rollbackFailureMessage(result.code)); }
    } catch { onOffline(); } finally { completeOwn(); lock.current = false; setPending(false); }
  }
  async function applyCancelStart(retry = false) {
    if (match.boardStatus !== 'lv' || !checked || offline || (unresolved && !retry) || lock.current) return;
    if (previewOnly) { setError('此頁為樣式預覽。'); return; }
    lock.current = true; setPending(true); setError(null);
    const completeOwn = registerOwn([match.id]);
    try {
      const form = startForm(data.tournamentId, formRevision, match);
      form.set('intent', 'undo');
      const result = await send([capture({ kind: 'cancel-start' })], () => setMatchStart(emptyStartState(), form), retry);
      if (wasSaved(result)) {
        if (result.revision != null) onMatchChanged?.(pendingFeedback(match, result.revision));
        onRefresh(); onClose(); return;
      }
      setChecked(false); setError(cancelStartFailureMessage(result.error));
      if (result.error === MOVED_ERROR) onRefresh();
    } catch { onOffline(); } finally { completeOwn(); lock.current = false; setPending(false); }
  }
  async function applyVoid(retryRevision?: number) {
    const retry = retryRevision !== undefined;
    if (!canConfirmVoid(checked, voidNotice !== null, offline || pending || (unresolved && !retry)) || lock.current) return;
    if (previewOnly) { setError('此頁為樣式預覽。'); return; }
    const expected = voidExpectedFromMatch(match, data.tournamentId);
    if (expected === null) { setError(voidFailureMessage('invalid_payload')); return; }
    lock.current = true; setPending(true); setError(null);
    const completeOwn = registerOwn([match.id]);
    try {
      const revision = retryRevision ?? data.revision;
      const result = await send([capture({ kind: 'void' }, revision)], () => voidBoardResult(data.tournamentId, expected, revision), retry);
      if (result.ok) { onMatchChanged?.(pendingFeedback(match, result.revision)); onRefresh(); onClose(); return; }
      setChecked(false);
      const notice = voidBlockedMessage(result, data.matches);
      if (notice !== null) { setVoidNotice(notice); const rows = voidBlockedRows(result, data.matches); setVoidRows(rows && result.code === 'blocked_dependency' ? { rows, more: result.truncated } : null); }
      else {
        setError(voidFailureMessage(result.code));
        if (result.code === 'stale_revision' || result.code === 'stale_target') onRefresh();
      }
    } catch { onOffline(); } finally { completeOwn(); lock.current = false; setPending(false); }
  }
  /** U2: resend the same correction with the revision the dialog showed. */
  async function applyRankConfirm(retry = false) {
    if (!canConfirmRank(checked, offline || pending || (unresolved && !retry)) || lock.current || rankConfirm === null || a === null || b === null) return;
    if (previewOnly && !scoreActions) { setError('此頁為樣式預覽。'); return; }
    lock.current = true; setPending(true); setError(null); setLaterScored(false); setRankRows(null);
    const completeOwn = registerOwn([match.id]);
    try {
      const form = rankConfirmedScoreForm(data.tournamentId, formRevision, match, a, b, rankConfirm.revision);
      const result = await send([capture({ kind: 'rank-score', a, b })], () => (scoreActions?.saveScore ?? saveScore)(emptyScoreState, form), retry);
      if (wasSaved(result)) {
        finishScore(a, b, match.boardStatus === 'lv', result.scoreRevision);
        return;
      }
      if (result.confirm) { setRankConfirm(result.confirm); setChecked(false); return; }
      setRankConfirm(null); setChecked(false); setView('score'); setError(result.error ?? '儲存未完成。'); showRankRows(result.blocked);
      if (result.error === MOVED_ERROR) onRefresh();
    } catch { onOffline(); } finally { completeOwn(); lock.current = false; setPending(false); }
  }
  /** F4: the U2 refusal's matches as schedule rows; cleared with the error. */
  function showRankRows(blocked: RankBlockedList | undefined) { setRankRows(blocked ? { rows: rankBlockedRows(blocked, data.matches), more: blocked.truncated } : null); }
  function leaveRankConfirm() { setRankConfirm(null); setChecked(false); setView('score'); }
  const courts = moveCourtOptions(data, match);
  const changingWinner = match.boardStatus === 'dn' && a !== null && b !== null && Math.sign(a - b) !== Math.sign((match.scoreA ?? 0) - (match.scoreB ?? 0));
  const tied = a !== null && a === b && !match.allowDraws;
  const blockedCorrection = error !== null && (error.startsWith('這次沒有存檔：改成這個比分') || error === rollbackFailureMessage('blocked_next_stage') || isRankBlockedMessage(error));
  const canSave = a !== null && b !== null && !tied && !blockedCorrection;
  function finishScore(a: number, b: number, undoable: boolean, revision?: number) {
    if (revision === undefined) onScoreSaved(match, a, b, undoable);
    else onScoreSaved(match, a, b, undoable, revision);
    onRefresh(); onClose();
  }
  function go(next: PanelView) { setStartRest(undefined); setLaterScored(false); setRankRows(null); setCascade(null); setChecked(false); setVoidNotice(null); setVoidRows(null); setRankConfirm(null); setError(null); setWarning(undefined); setMoveFailure(undefined); setView(next); }
  const back = () => go(match.boardStatus === 'lv' ? 'score' : 'main');
  async function run(intent: 'start' | 'score' | 'cancel' | 'forfeit' | 'move', confirm = false, retry = false) {
    if ((unresolved && !retry) || lock.current) return;
    if (offline) { onOfflineWriteBlocked?.(); return; }
    if (previewOnly && !(intent === 'move' && moveActions) && !((intent === 'score' || intent === 'forfeit') && scoreActions)) { setError('此頁為樣式預覽。'); return; }
    lock.current = true; setPending(true); setError(null); setLaterScored(false); setRankRows(null);
    const completeOwn = registerOwn([match.id]);
    try {
      if (intent === 'move' && match.boardStatus === 'lv') {
        if (targetCourt === null || moveFailure || (warning && !checked)) return;
        const request = adjustRequest(data.tournamentId, match, targetCourt, confirm ? warning : undefined);
        if (confirm && warning?.warningKey) request.form.set('warningKey', warning.warningKey);
        const result = await send([capture({ kind: 'move', court: targetCourt })],
          () => (moveActions?.adjustMatch ?? adjustMatch)(request.previous, request.form), retry);
        if (wasSaved(result)) {
          if (result.revision !== undefined) onMatchChanged?.({ match: { ...match, court: targetCourt }, revision: result.revision });
          onRefresh(); onClose(); await onMoved?.();
        }
        else {
          setChecked(false);
          setWarning(result.status === 'needs_confirmation' ? result : undefined);
          if (result.activeCourtOverlap) setMoveFailure(result);
          else if (result.status !== 'needs_confirmation') setError(result.error ?? '換場地未完成。');
        }
        return;
      }
      if (intent === 'cancel' || intent === 'move') {
        const result = intent === 'cancel'
          ? await send([capture({ kind: 'cancel-call' })], () => cancelBoardCall(callTargetForm(data.tournamentId, match.id)))
          : targetCourt === null ? null : await send([capture({ kind: 'move-called', court: targetCourt })],
            () => (moveActions?.applyCalls ?? applyCalls)(moveCalledForm(data.tournamentId, match.id, targetCourt)));
        if (!result || 'status' in result) return;
        if (result.ok) {
          onMatchChanged?.(intent === 'cancel' ? pendingFeedback(match, result.revision) : { match: { ...match, court: targetCourt }, revision: result.revision });
          onRefresh(); onClose(); if (intent === 'move') await onMoved?.();
        }
        else { setError(result.code === 'stale_revision' ? '資料已變動，請重新確認。' : '操作未完成，請重新整理後確認場地狀態。'); if (result.code === 'stale_revision') onRefresh(); }
        return;
      }
      if (intent === 'start') {
        if (startWarning && !checked) return;
        const form = startForm(data.tournamentId, formRevision, match);
        const warningKey = (retry ? startRest : startWarning)?.warningKey;
        const result = await send([capture({ kind: 'start' })], async () => {
          const reply = await startBoardMatch(emptyStartState(), form, warningKey);
          if (!retry && !warningKey && 'status' in reply && reuseCallRest?.(reply)) {
            return startBoardMatch(emptyStartState(), form, reply.warningKey);
          }
          return reply;
        }, retry);
        setChecked(false);
        if ('status' in result) { setStartRest(result); return; }
        setStartRest(undefined);
        const { actualStartedAt, error, matchId, revision } = result;
        if (error === MOVED_ERROR) onRefresh();
        if (matchId !== null && actualStartedAt !== null && revision !== null) {
          onStarted?.(match, { matchId, actualStartedAt, revision });
          onRefresh(); onClose();
        } else setError(error ?? '儲存未完成。');
        return;
      }
      const [scoreA, scoreB] = intent === 'forfeit'
        ? [forfeiting === 'a' ? forfeitLoseScore : forfeitWinScore, forfeiting === 'b' ? forfeitLoseScore : forfeitWinScore] : [a!, b!];
      const form = intent === 'forfeit' ? forfeitForm(data.tournamentId, formRevision, match, forfeiting)
        : scoreForm(data.tournamentId, formRevision, match, scoreA, scoreB);
      const write = intent === 'forfeit' ? (scoreActions?.forfeitMatch ?? forfeitMatch) : (scoreActions?.saveScore ?? saveScore);
      const kind = intent === 'forfeit' ? intent : match.boardStatus === 'dn' ? 'correction' : 'score';
      const result = await send([capture({ kind, a: scoreA, b: scoreB })], () => write(emptyScoreState, form), retry);
      if (wasSaved(result)) {
        finishScore(scoreA, scoreB, intent === 'score' && match.boardStatus === 'lv', result.scoreRevision);
      }
      else if (intent === 'score' && 'confirm' in result && result.confirm) { setRankConfirm(result.confirm); setChecked(false); setView('rank-confirm'); }
      else {
        let refusal = result.error ?? '儲存未完成。';
        if (intent === 'score' && 'blocked' in result) showRankRows(result.blocked);
        if (intent === 'score' && result.error?.startsWith('這次沒有存檔：改成這個比分')) {
          setPending(true);
          // Keep the existing pending UI until the final refusal is known. A failed
          // diagnostic must still reveal the score action's original refusal.
          let timeout: ReturnType<typeof setTimeout> | undefined;
          try {
            const preview = await Promise.race([
              rollbackRequest({ preview: true }),
              new Promise<null>((resolve) => { timeout = setTimeout(() => resolve(null), 15_000); }),
            ]);
            if (preview !== null) {
              setCascade(preview.ok && preview.code === 'preview' && rollbackRows(preview, data.matches) !== null ? preview : null);
              if (!preview.ok && preview.code === 'group_confirmation') refusal = preview.error;
              if (!preview.ok && preview.code === 'blocked_next_stage') { refusal = rollbackFailureMessage('blocked_next_stage'); setLaterScored(true); }
            }
          } catch { /* The score write was refused; fall back to that known result. */ }
          finally { clearTimeout(timeout); }
          setChecked(false);
        }
        setError(refusal);
      }
    } catch { onOffline(); } finally { completeOwn(); lock.current = false; setPending(false); }
  }
  function retryWrite() {
    if (!recovery?.canRetry()) return;
    const [entry] = recovery.entries;
    switch (entry?.operation.kind) {
      case 'score':
      case 'correction': void run('score', false, true); break;
      case 'forfeit': void run('forfeit', false, true); break;
      case 'rank-score': void applyRankConfirm(true); break;
      case 'start': void run('start', false, true); break;
      case 'cancel-start': void applyCancelStart(true); break;
      case 'void': void applyVoid(entry.before.revision); break;
      case 'move': void run('move', warning !== undefined, true); break;
    }
  }
  const recoveryNotice = recovery && unresolved
    ? <WriteRecoveryNotice entries={recovery.entries} offline={offline || pending} onCheck={recovery.check}
      onReview={recovery.review} onEdit={recovery.edit} onRetry={recovery.entries[0]?.draft ? retryWrite : undefined} />
    : offline && offlineWriteBlocked && <Callout tone="warning" body={OFFLINE_BEFORE_SEND} />;
  const disabled = offline || pending || unresolved;
  const courtLabel = match.court === null ? '—' : `場地 ${match.court}`;
  const footer = view === 'main' && match.boardStatus === 'wt' ? <div className={styles.waitActions}>
    <Button size="lg" block className={styles.startButton} disabled={disabled || (startWarning !== undefined && !checked)} loading={loading} onClick={() => run('start')}>開始</Button><div className={styles.secondaryActions}><Button size="lg" variant="secondary" disabled={disabled} onClick={() => go('move')}>換場地</Button><Button size="lg" variant="secondary" disabled={disabled} onClick={() => go('cancel')}>取消叫場</Button><Button size="lg" variant="secondary" disabled={disabled} onClick={() => go('forfeit')}>棄權</Button></div>
  </div> : view === 'main' && match.boardStatus === 'dn' ? <><span className={styles.spacer} /><Button size="lg" variant="secondary" disabled={disabled} onClick={() => go('void')}>{VOID_COPY.action}</Button><Button size="lg" disabled={unresolved} onClick={() => go('score')}>更正比分</Button></>
    : view === 'score' ? <>
      {match.boardStatus === 'lv' && <Button size="sm" variant="ghost" className={styles.panelCompactAction} disabled={disabled} onClick={() => go('forfeit')}>棄權</Button>}
      {match.boardStatus === 'lv' && <Button size="sm" variant="ghost" className={styles.panelCompactAction} disabled={disabled} onClick={() => go('move')}>換場地</Button>}
      {match.boardStatus === 'lv' && <Button size="sm" variant="secondary" className={styles.panelCompactAction} disabled={disabled} onClick={() => go('cancel-start')}>{CANCEL_START_COPY.action}</Button>}
      {match.boardStatus === 'dn' && <Button size="lg" variant="ghost" disabled={pending || unresolved} onClick={back}>取消</Button>}
      <span className={styles.spacer} />{changingWinner && !blockedCorrection && <span className={styles.reason}>勝負會改變</span>}{blockedCorrection && (cascade || blockedReasonApplies(error, laterScored)) && <span className={styles.reason}>{cascade ? `後面 ${cascade.voids.length} 場已開打，會受影響` : '後續場次已計分，無法更正'}</span>}{tied && <span className={styles.reason}>不可同分</span>}
      {blockedCorrection && cascade && <Button size="lg" variant="danger" disabled={disabled} onClick={() => { setChecked(false); setView('rollback'); }}>回溯更正…</Button>}
      {!blockedCorrection && <Button size="lg" disabled={pending || unresolved || !canSave} aria-disabled={offline || undefined} loading={loading} onClick={() => run('score')}>{match.boardStatus === 'dn' ? '儲存更正' : '儲存比分'}</Button>}
    </> : view === 'rank-confirm' ? <><span className={styles.spacer} /><Button size="lg" variant="secondary" disabled={pending || unresolved} onClick={leaveRankConfirm}>{RANK_CONFIRM_COPY.back}</Button><Button size="lg" disabled={rankConfirm === null || !canConfirmRank(checked, disabled)} loading={loading} onClick={() => applyRankConfirm()}>{RANK_CONFIRM_COPY.confirm}</Button></>
    : view === 'cancel-start' ? <><span className={styles.spacer} /><Button size="lg" variant="secondary" disabled={pending || unresolved} onClick={back}>{CANCEL_START_COPY.back}</Button><Button size="lg" variant="danger" disabled={disabled || !checked} loading={loading} onClick={() => applyCancelStart()}>{CANCEL_START_COPY.action}</Button></>
    : view === 'rollback' ? <><span className={styles.spacer} /><Button size="lg" variant="secondary" disabled={pending || unresolved} onClick={() => { setView('score'); setChecked(false); }}>返回</Button><Button size="lg" variant="danger" disabled={!canApplyRollback(cascade, checked, disabled)} loading={loading} onClick={applyRollback}>確定回溯</Button></> : view === 'void' ? <><span className={styles.spacer} /><Button size="lg" variant="secondary" disabled={pending || unresolved} onClick={() => go('main')}>{VOID_COPY.back}</Button><Button size="lg" variant="danger" disabled={!canConfirmVoid(checked, voidNotice !== null, disabled)} loading={loading} onClick={() => applyVoid()}>{VOID_COPY.confirm}</Button></> : view === 'cancel' ? <><span className={styles.spacer} /><Button size="lg" variant="secondary" onClick={back} disabled={pending || unresolved}>返回</Button><Button size="lg" disabled={disabled} loading={loading} onClick={() => run('cancel')}>取消叫場</Button></>
      : view === 'forfeit' ? <Button size="lg" variant="secondary" disabled={pending || unresolved} onClick={back}>返回</Button>
        : view === 'forfeit-confirm' ? <><span className={styles.spacer} /><Button size="lg" variant="secondary" disabled={pending || unresolved} onClick={() => go('forfeit')}>返回</Button><Button size="lg" disabled={disabled} loading={loading} onClick={() => run('forfeit')}>確定棄權</Button></>
          : view === 'move' ? <Button size="lg" variant="secondary" disabled={pending || unresolved} onClick={back}>返回</Button>
            : <><span className={styles.spacer} /><Button size="lg" variant="secondary" disabled={pending || unresolved} onClick={() => go('move')}>返回</Button><Button size="lg" disabled={disabled || !!moveFailure || (!!warning && !checked)} loading={loading} onClick={() => run('move', warning !== undefined)}>{warning ? '仍要換場地' : '確定換場地'}</Button></>;
  if (view === 'move-confirm' && match.boardStatus === 'lv' && (warning || moveFailure)) {
    return <BoardActionDialog open title="確認換場地" pending={pending} compactClose footerCompact
      closeLabel="關閉" onClose={unresolved ? onClose : () => go('move')} footer={footer}>
      {recoveryNotice}
      <p className={styles.message}>從場地 <b>{match.court}</b> 換到場地 <b>{targetCourt}</b></p>
      {warning && <>
        <ul className={styles.conflictList}>{warning.conflicts.map((conflict, index) => <li key={index}>{conflict}</li>)}</ul>
        <label className={styles.rollbackCheck}><input type="checkbox" checked={checked} disabled={disabled}
          onChange={(event) => setChecked(event.target.checked)} />我已確認以上情況，仍要儲存</label>
      </>}
      {moveFailure?.error && <Callout tone="danger" role="alert" title={moveFailure.error}
        body={moveFailure.warnings?.length ? <ul>{moveFailure.warnings.map(({ message }, index) => <li key={`${index}-${message}`}>{message}</li>)}</ul> : undefined} />}
    </BoardActionDialog>;
  }

  return <div ref={host} className={styles.panelHost} onKeyDownCapture={(event) => {
    if (unresolved && event.key === 'Escape') return;
    if (event.key === 'Escape' && view === 'rollback' && !pending && boardShortcutAllowed(event.nativeEvent, false)) {
      event.preventDefault(); event.stopPropagation(); setView('score'); setChecked(false); return;
    }
    if (event.key === 'Escape' && view === 'rank-confirm' && !pending && boardShortcutAllowed(event.nativeEvent, false)) {
      event.preventDefault(); event.stopPropagation(); leaveRankConfirm(); return;
    }
    if (event.key === 'Escape' && view === 'void' && !pending && boardShortcutAllowed(event.nativeEvent, false)) {
      event.preventDefault(); event.stopPropagation(); go('main'); return;
    }
    if (event.key === 'Tab' && view === 'score' && boardShortcutAllowed(event.nativeEvent, false)) {
      const all = [...event.currentTarget.querySelectorAll<HTMLElement>('button,input:not([type="hidden"]),select,textarea,a[href],[tabindex="0"]')].filter((item) => !item.matches(':disabled') && item.getClientRects().length > 0);
      const scores = all.filter((item) => item.matches('[data-score-keys] button[tabindex="0"]'));
      const controls = all.filter((item) => !item.closest('[data-score-keys]') || item.matches('input') || item.classList.contains(styles.otherKey));
      const order = boardScoreTabOrder(controls, scores, all.find((item) => item.getAttribute('aria-label') === '關閉'));
      const active = document.activeElement as HTMLElement;
      const scoreIndex = active.matches('[data-score-keys] button[aria-pressed]') ? scores.findIndex((item) => item.closest('[data-score-keys]') === active.closest('[data-score-keys]')) : -1;
      const index = scoreIndex >= 0 ? scoreIndex : order.indexOf(active);
      event.preventDefault(); event.stopPropagation();
      order[(index + (event.shiftKey ? -1 : 1) + order.length) % order.length]?.focus();
      return;
    }
    if (!boardShortcutAllowed(event.nativeEvent, (event.target as Element).closest(BOARD_EDITING) !== null)) return;
    if (event.key === 'Escape' && !pending && !['score', 'main'].includes(view)) {
      event.preventDefault(); event.stopPropagation();
      if (view === 'forfeit-confirm') go('forfeit');
      else if (view === 'move-confirm') go('move');
      else back();
    }
    const target = event.target as Element;
    if (event.key === 'Enter' && boardEnterConfirms({ editing: target.closest(BOARD_EDITING) !== null, interactive: target.closest(BOARD_INTERACTIVE) !== null, scoreButton: target.matches('[data-score-keys] button[aria-pressed]') }, view === 'score')) {
      event.preventDefault(); event.stopPropagation();
      if (['score', 'rollback', 'void', 'rank-confirm', 'cancel-start', 'cancel', 'forfeit-confirm', 'move-confirm'].includes(view)) {
        const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-board-panel-footer] button');
        const primary = buttons.item(buttons.length - 1);
        if (primary && !primary.matches(':disabled')) primary.click();
      }
    }
  }}><ProductDialog animateWidth boardKeyboard compactControls open width={view === 'score' ? 784 : 600} title={view === 'cancel-start' ? CANCEL_START_COPY.title : view === 'rollback' ? <span className={styles.panelMeta}><span>回溯更正</span><small className={styles.rollbackSubtitle}>{courtLabel} · {match.divisionName} {match.roundLabel} · {shortMatchNo(match)} 改成 {match.teamA} {a}：{b} {match.teamB}</small></span> : view === 'rank-confirm' ? <span className={styles.panelMeta}><span>{RANK_CONFIRM_COPY.title}</span><small className={styles.rollbackSubtitle}>{courtLabel} · {match.divisionName} {match.roundLabel} · {shortMatchNo(match)} 改成 {match.teamA} {a}：{b} {match.teamB}</small></span> : view === 'void' ? <span className={styles.panelMeta}><span>{VOID_COPY.title}</span><small className={styles.rollbackSubtitle}>{courtLabel} · {match.divisionName} {match.roundLabel} · {shortMatchNo(match)}</small></span> : <span className={styles.panelHeader}><span className={styles.panelNumber}>{match.court ?? '—'}</span><span className={styles.panelMeta}><small>{match.divisionName} {match.roundLabel} · {match.matchNoLabel}</small><span className={styles.panelTeams}><span>{match.teamA}</span><span>{match.teamB}</span></span>{match.boardStatus === 'lv' && <span className={styles.panelMinutes}><em>已進行</em><b>{elapsedMinutes(match.actualStartedAt, now)}</b><small>分</small></span>}</span></span>} pending={pending} onClose={onClose} error={blockedCorrection ? null : error} footer={<div data-board-panel-footer style={{ display: 'contents' }}>{footer}</div>}>
    {recoveryNotice}
    {view === 'main' && match.boardStatus === 'wt' && startWarning && <LiveRestCheck warning={startWarning} action="開始" checked={checked} disabled={disabled} onChange={setChecked} />}
    {view === 'score' && <><div className={styles.scorePicker}><b>{match.teamA}</b><ScoreKeys label={`${match.teamA} 分數`} value={a} onChange={(value) => { setA(value); setRankRows(null); setCascade(null); setChecked(false); setError(null); }} maximum={match.pointsToWin} disabled={pending || unresolved} /><ScoreKeys label={`${match.teamB} 分數`} value={b} onChange={(value) => { setB(value); setRankRows(null); setCascade(null); setChecked(false); setError(null); }} maximum={match.pointsToWin} disabled={pending || unresolved} /><b>{match.teamB}</b></div></>}
    {blockedCorrection && view !== 'rollback' && !cascade && (rankRows ? <div data-rank-blocked><p role="alert" className={`${styles.blockedCorrection} ${styles.voidLead}`}>{RANK_CONFIRM_COPY.blockedLead}</p><div className={styles.voidList}>{rankRows.rows.map((row) => blockedScheduleRow(row, row.match?.boardStatus ?? null, 'data-rank-blocked-row'))}{rankRows.more && <div className={styles.voidMore}>…</div>}</div></div>
      : <div className={styles.blockedCorrection} role="alert">{error}</div>)}
    {view === 'rollback' && cascade && rows && <>
      <ul className={styles.rollbackList}>{rows.map((row) => <li key={row.id}><span className={styles.rollbackNumber}>{row.matchNo}</span><div><div className={styles.rollbackMatch}>{row.teamA} <b>{row.score}</b> {row.teamB}{row.cascade && <> <Tag className={styles.rollbackTag}>連鎖</Tag></>}</div><div className={styles.rollbackDetail}>{row.detail}</div></div></li>)}</ul>
      <label className={styles.rollbackCheck}><input type="checkbox" checked={checked} disabled={disabled} onChange={(event) => setChecked(event.target.checked)} />我確定以上 {cascade.voids.length} 場比分作廢</label>
    </>}
    {view === 'rank-confirm' && rankConfirm && <>
      <ul className={styles.rankConfirmList}>{rankConfirmLines(rankConfirm).map((line) => <li key={line}>{line}</li>)}</ul>
      <label className={styles.rollbackCheck}><input type="checkbox" checked={checked} disabled={disabled} onChange={(event) => setChecked(event.target.checked)} />{RANK_CONFIRM_COPY.check}</label>
    </>}
    {(view === 'main' || view === 'void') && match.boardStatus === 'dn' && <div className={styles.result}>{([['a', match.teamA, match.scoreA], ['b', match.teamB, match.scoreB]] as const).map(([side, name, score]) => { const win = side === 'a' ? (match.scoreA ?? 0) > (match.scoreB ?? 0) : (match.scoreB ?? 0) > (match.scoreA ?? 0); return <span key={side} className={styles.resultRow}><span className={win ? styles.resultWinner : styles.loser}>{name}</span><b className={win ? styles.winScore : styles.loser}>{score}</b></span>; })}</div>}
    {view === 'void' && (voidNotice !== null ? (voidRows ? <div data-void-blocked><p role="alert" className={`${styles.blockedCorrection} ${styles.voidLead}`}>{VOID_COPY.blockedLead}</p><div className={styles.voidList}>{voidRows.rows.map((row) => blockedScheduleRow(row, 'dn', 'data-void-row'))}{voidRows.more && <div className={styles.voidMore}>…</div>}</div></div> : <div className={`${styles.blockedCorrection} ${styles.voidLead}`} role="alert">{voidNotice}</div>)
      : <label className={styles.rollbackCheck}><input type="checkbox" checked={checked} disabled={disabled} onChange={(event) => setChecked(event.target.checked)} />{VOID_COPY.check}</label>)}
    {view === 'cancel' && <p className={styles.message}>取消後場地 <b>{match.court}</b> 變空場，這場回到未安排。</p>}
    {view === 'cancel-start' && <p className={styles.message}>{CANCEL_START_COPY.description(match.court)}</p>}
    {view === 'cancel-start' && <label className={styles.rollbackCheck}><input type="checkbox" checked={checked} disabled={disabled} onChange={(event) => setChecked(event.target.checked)} />{CANCEL_START_COPY.check}</label>}
    {view === 'forfeit' && <><b className={styles.question}>哪一隊棄權？</b><div className={styles.forfeitTeams}><Button size="lg" variant="secondary" onClick={() => { setForfeiting('a'); go('forfeit-confirm'); }}>{match.teamA}</Button><span>VS</span><Button size="lg" variant="secondary" onClick={() => { setForfeiting('b'); go('forfeit-confirm'); }}>{match.teamB}</Button></div></>}
    {view === 'forfeit-confirm' && <p className={styles.message}>{forfeiting === 'a' ? match.teamA : match.teamB}棄權，{forfeiting === 'a' ? match.teamB : match.teamA} <b>{forfeitWinScore}：{forfeitLoseScore}</b> 勝</p>}
    {view === 'move' && <><div className={styles.courtPicker}>{data.courts.map(({ courtNo: court }) => <button key={court} aria-current={court === match.court ? true : undefined} className={court === match.court ? styles.currentCourt : ''} disabled={disabled || !courts.includes(court)} onClick={() => { setTargetCourt(court); go('move-confirm'); }}>{court}</button>)}</div></>}
    {view === 'move-confirm' && <p className={styles.message}>從場地 <b>{match.court}</b> 換到場地 <b>{targetCourt}</b></p>}
  </ProductDialog></div>;
}
/** Existing schedule labels (Board.tsx `statusText`); no new copy. */
const BLOCKED_STATUS_TEXT = { no: '未安排', wt: '已叫場', lv: '進行中', dn: '已完賽' } as const;
/**
 * One blocked match as a schedule row, shared by 取消賽果 (always 'dn') and the
 * U2 refusal (the match's own board status; `null` when the board lacks it,
 * which shows only the number). Like Board.tsx's scheduleRow, scores show only
 * once a match is finished.
 */
function blockedScheduleRow({ id, matchNo, match: m }: VoidBlockedRow, status: BoardMatch['boardStatus'] | null, marker: 'data-void-row' | 'data-rank-blocked-row') {
  const winA = m !== null && m.scoreA !== null && m.scoreB !== null && m.scoreA > m.scoreB;
  const winB = m !== null && m.scoreA !== null && m.scoreB !== null && m.scoreB > m.scoreA;
  const side = (win: boolean) => win ? styles.winner : status === 'dn' ? styles.loser : '';
  return <div key={id} {...{ [marker]: true }} className={`${styles.scheduleRow}${status === null ? '' : ` ${styles[status]}`} ${styles.voidRow}`}><span className={styles.courtField}><b>{m?.court ?? '—'}</b></span><span className={styles.matchNumber}>{matchNo}</span><span className={styles.group}><span>{m?.divisionName}</span><span>{m?.roundLabel}</span></span><span className={styles.scheduleTeams}><span className={side(winA)}>{m?.teamA}</span><span className={side(winB)}>{m?.teamB}</span></span>{status !== null && <Tag className={`${styles.statusTag} ${styles[status]}`}>{BLOCKED_STATUS_TEXT[status]}</Tag>}{status !== null && <span className={styles.scores}>{status === 'dn' && <><b className={winA ? styles.winScore : styles.loser}>{m?.scoreA}</b><b className={winB ? styles.winScore : styles.loser}>{m?.scoreB}</b></>}</span>}</div>;
}
function ScoreKeys({ value, onChange, label, disabled, maximum }: { maximum: number; value: number | null; onChange: (value: number | null) => void; label: string; disabled: boolean }) {
  const [other, setOther] = useState(value !== null && value > 13);
  const digits = useRef<ScoreDigit | null>(null);
  return <div data-score-keys className={styles.scoreKeys} role="group" aria-label={label} onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) digits.current = null; }} onKeyDown={(event) => {
    if (!boardShortcutAllowed(event.nativeEvent, (event.target as Element).matches('input,textarea,select')) || disabled || !/^\d$/.test(event.key)) return;
    event.preventDefault(); event.stopPropagation();
    const result = scoreDigit(digits.current, Number(event.key), Date.now(), maximum);
    digits.current = result.previous; setOther(result.value > 13); onChange(result.value);
  }}>

    {Array.from({ length: 14 }, (_, score) => <button key={score} tabIndex={score === (value !== null && value <= 13 ? value : 0) ? 0 : -1} aria-pressed={value === score} disabled={disabled} className={value === score ? styles.keySelected : ''} onClick={() => { setOther(false); onChange(score); }}>{score}</button>)}
    {other ? <Input tabIndex={-1} aria-label={`${label} 其他`} type="number" min={0} step={1} value={value ?? ''} disabled={disabled} onChange={(event) => { const text = event.target.value; const next = Number(text); onChange(text === '' || !Number.isSafeInteger(next) || next < 0 ? null : next); }} autoFocus /> : <button tabIndex={-1} className={styles.otherKey} disabled={disabled} onClick={() => { setOther(true); onChange(null); }}>其他</button>}
  </div>;
}
