'use client';

import { matchOutcome } from '@participant/model/outcome';

/**
 * One match, and the controls to score it.
 *
 * Thin on purpose. It holds only what the two final-score steppers currently
 * read and posts everything else to `saveScore`. No fetch, no optimistic write,
 * no local copy of the rules: the points cap and no-draw rule are re-checked on the
 * server, because a Server Action takes any payload.
 *
 * The card is remounted by the page whenever the stored score changes (its
 * `key` carries the score), so a save that lands re-seeds the steppers. An
 * uncertain response keeps the typed values and asks the referee to reload and
 * check the authoritative stored result.
 */

import { useActionState, useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { useRouter } from 'next/navigation';
import { clearScoreDraft, readScoreDraft, saveScoreDraft, type ScoreDraft } from './scoreDraft';
import { CANCEL_START_COPY, cancelStartFailureMessage } from '@/lib/board/cancel-start-copy';
import { Badge, Button, Card, Icon } from '@/ds';
import { Callout } from '@/components/Callout';
import { StatusBadge } from '@/components/StatusBadge';

import { ScoreStepper } from '@/components/ScoreStepper';
import type { EndScore } from '@/lib/stages/results';
import { clockFromTimestamp } from '@/lib/stages/mapping';
import type { MatchStatus } from '@/lib/stages/types';

import { FormError } from '../../../FormError';
import type { ScoreState, StartState } from './actions';
import { emptyStartState, matchExpectationFields } from './expectation';
import { MOVED_ERROR, requiresRefresh, UNKNOWN_SCORE_ERROR, UNKNOWN_START_ERROR } from './messages';
import { scoringPageState } from '@/lib/board/rank-confirm';
import { scoreMatchAnchor } from './model';
import {
  runGuardedScoreSubmission,
  matchSubmissionFenceFor,
  matchSubmissionFenceVersion,
  subscribeMatchSubmissionFence,
} from './matchSubmissionFence';
import styles from './scoring.module.css';
import { submitScore } from './submit';
import { submitStart } from './submitStart';

const INITIAL: ScoreState = { error: null, savedAt: null };
const INITIAL_START = emptyStartState();

export interface MatchScoreCardProps {
  tournamentId: string;
  matchId: string;
  expectedRevision: number;
  stageId: string;
  matchKey: string;
  teamAId: string;
  teamBId: string;
  /** `預賽 · A 組 · 第 1 輪`. */
  fullLabel: string;
  /** `10:30 · 場地 2`, or empty. */
  meta: string;
  court?: number | null;
  teamA: string;
  teamB: string;
  /** Retained as stage context; every mode now uses the same final-score editor. */
  mode: 'timed' | 'ends' | 'open';
  allowDraws?: boolean;
  pointsToWin: number;
  endsLimit: number;
  scoreA: number | null;
  scoreB: number | null;
  endScores: readonly EndScore[] | null;
  status: MatchStatus;
  actualStartedAt?: string | null;
  conditional: boolean;
  /** The one card the referee is most likely to be looking for. */
  next?: boolean;
  /** Rendered inside the scoring desk dialog. */
  panel?: boolean;
  /** Blocks a rendered revision after a confirmed write until fresh server data arrives. */
  locked?: boolean;
  onSaved?: () => void;
  onStartUndone?: (state: StartState) => void;
  /** Style-check may substitute an inert action; product routes use the real action. */
  submitAction?: (previousState: ScoreState, formData: FormData) => Promise<ScoreState>;
}

function ScoreMeta({ value, actualStartedAt }: { value: string; actualStartedAt?: string | null }) {
  const [rawTime, ...details] = value.split(' · ');
  const estimated = rawTime.startsWith('約 ');
  const time = estimated ? rawTime.slice(2) : rawTime;

  return (
    <p className={`tnum ${styles.scoreMeta}`}>
      <span className={styles.scoreTime} data-estimated={estimated ? 'true' : undefined}>
        <span className={styles.meta}>預定</span><span>{time}</span>
        {estimated && <span className={styles.estimateLabel}>估算</span>}
      </span>
      {actualStartedAt && <span className={styles.scoreTime}>· 實際 {clockFromTimestamp(actualStartedAt)}</span>}
      {details.length > 0 && (
        <span className={styles.meta}>{details.join(' · ')}</span>
      )}
    </p>
  );
}

export function MatchScoreCard(props: MatchScoreCardProps) {
  const router = useRouter();
  const [confirmUndo, setConfirmUndo] = useState(false);
  const [undoChecked, setUndoChecked] = useState(false);
  const [draft, setDraft] = useState<ScoreDraft | null>(null);
  // Restore the browser draft after hydration; localStorage is unavailable during SSR.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { setDraft(readScoreDraft(props.matchId, props.teamAId, props.teamBId)); }, [props.matchId, props.teamAId, props.teamBId]);
  useSyncExternalStore(
    subscribeMatchSubmissionFence,
    matchSubmissionFenceVersion,
    () => 0,
  );
  const sharedFence = matchSubmissionFenceFor(props.matchId);
  const submit = props.submitAction ?? submitScore;
  const matchId = props.matchId;
  const onSaved = props.onSaved;
  const onStartUndone = props.onStartUndone;
  const guardedSubmit = useCallback(
    async (previousState: ScoreState, formData: FormData) => {
      // U2: no confirmation dialog here; send the operator to the board instead.
      const result = scoringPageState(await runGuardedScoreSubmission(matchId, submit, previousState, formData));
      if (result.error === MOVED_ERROR) {
        setDraft(saveScoreDraft(matchId, formData, props.endScores, props.teamAId, props.teamBId));
        router.refresh();
      }
      if (result.error === null && result.savedAt !== null) {
        clearScoreDraft(matchId);
        setDraft(null);
        onSaved?.();
      }
      return result;
    },
    [matchId, onSaved, submit, props.endScores, props.teamAId, props.teamBId, router],
  );
  const [state, action, pending] = useActionState<ScoreState, FormData>(
    guardedSubmit,
    INITIAL,
  );
  const undoSubmit = useCallback(async (previousState: StartState, formData: FormData) => {
    if (!confirmUndo || !undoChecked) return previousState;
    // A function formAction does not carry the submitter's name/value, so this
    // dedicated undo path states its intent itself.
    formData.set('intent', 'undo');
    const result = await submitStart(previousState, formData);
    if (result.error === null && result.savedAt !== null) {
      if (onStartUndone) onStartUndone(result);
      else onSaved?.();
    }
    return result.error ? { ...result, error: cancelStartFailureMessage(result.error) } : result;
  }, [onSaved, onStartUndone, confirmUndo, undoChecked]);
  const [undoState, undoAction, undoPending] = useActionState<StartState, FormData>(undoSubmit, INITIAL_START);
  const done = props.status === 'done';
  const outcome = matchOutcome(props);
  const [editingFinal, setEditingFinal] = useState(false);
  const showEditor = !done || editingFinal || draft !== null;
  const needsRefresh = requiresRefresh(state.error) || requiresRefresh(undoState.error);
  const submissionBlocked =
    pending || undoPending || props.locked === true || state.savedAt !== null || undoState.savedAt != null || sharedFence.pending || sharedFence.unknown || needsRefresh || state.error === UNKNOWN_SCORE_ERROR;
  const error = sharedFence.unknown ? (undoState.error === UNKNOWN_START_ERROR ? UNKNOWN_START_ERROR : UNKNOWN_SCORE_ERROR) : undoState.error ?? state.error ?? (draft === null ? null : MOVED_ERROR);
  const canCancelStart = props.status === 'playing' && props.scoreA === 0 && props.scoreB === 0
    && props.endScores === null && props.actualStartedAt != null;

  return (
    <Card
      id={props.panel ? undefined : scoreMatchAnchor(props.stageId, props.matchKey)}
      padding="0"
      className={`${styles.scoreCard} ${props.panel ? styles.panelScoreCard : props.next ? styles.nextCard : ''}`}
    >
      <form action={action} className={styles.scoreForm} aria-busy={pending || undoPending || sharedFence.pending || undefined}>
        {matchExpectationFields({ ...props, actualStartedAt: props.actualStartedAt ?? null }).map(([name, value]) =>
          <input key={name} type="hidden" name={name} value={value} />)}

        <header className={styles.cardHeader}>
          <div className={styles.cardHeading}>
            {(props.meta.length > 0 || props.actualStartedAt) && <ScoreMeta value={props.meta || '未排定'} actualStartedAt={props.actualStartedAt} />}
            <span className={styles.itemLabel}>{props.fullLabel.split(' · ')[0]}</span>
            <span className={styles.meta} title={props.fullLabel}>{props.fullLabel.split(' · ').slice(1).join(' · ')}</span>
            <span className={styles.meta}>目標分數 {props.pointsToWin} 分</span>
          </div>
          <div className={styles.badges}>
            <StatusBadge semanticColor status={done ? 'done' : props.status === 'playing' ? 'live' : 'sched'} size="md" />
            {props.next && <Badge tone="neutral" variant="soft" size="sm">下一場</Badge>}
            {props.conditional && <StatusBadge semanticColor status="cond" />}
          </div>
        </header>

        {confirmUndo && <section className={styles.cancelStart} aria-label={CANCEL_START_COPY.title}>
          <h3>{CANCEL_START_COPY.title}</h3>
          <p>{CANCEL_START_COPY.description(props.court ?? null)}</p>
          <label><input type="checkbox" checked={undoChecked} disabled={submissionBlocked} onChange={(event) => setUndoChecked(event.target.checked)} />{CANCEL_START_COPY.check}</label>
          <div><Button type="button" variant="secondary" size="lg" disabled={undoPending} onClick={() => { setConfirmUndo(false); setUndoChecked(false); }}>{CANCEL_START_COPY.back}</Button>
            <Button type="submit" formAction={undoAction} variant="danger" size="lg" disabled={!undoChecked || submissionBlocked || !canCancelStart || undoState.error === CANCEL_START_COPY.scored} loading={undoPending}>{CANCEL_START_COPY.action}</Button></div>
        </section>}
        <div hidden={confirmUndo}>
        {showEditor ? <div className={styles.scoreEditor}>
          <TotalsEditor teamA={props.teamA} teamB={props.teamB} pointsToWin={props.pointsToWin} allowDraws={props.allowDraws}
            key={draft === null ? "stored" : "draft"}
            scoreA={draft?.scoreA ?? props.scoreA} scoreB={draft?.scoreB ?? props.scoreB}
            disabled={pending || undoPending || sharedFence.pending || props.locked === true || state.savedAt !== null || undoState.savedAt != null}
            panelSize={props.panel} />
        </div> : <>
          <input type="hidden" name="scoreA" value={props.scoreA ?? 0} />
          <input type="hidden" name="scoreB" value={props.scoreB ?? 0} />
          <div className={styles.finalScores} data-draw={outcome === 'draw' || undefined}>
            {[{ name: props.teamA, score: props.scoreA, won: outcome === 'a' },
              { name: props.teamB, score: props.scoreB, won: outcome === 'b' }].map((team, index) =>
              <div key={index} className={team.won ? styles.winner : outcome === 'draw' ? undefined : styles.meta}>
                <span title={team.name}>{team.name}{team.won && <span className={styles.winnerLabel}><Icon name="check" size={12} />勝</span>}</span>
                <strong>{team.score ?? '–'}</strong>
              </div>)}
            {outcome === 'draw' && <span className={styles.finalDrawMark}>和</span>}
          </div>
        </>}

        </div>
        {(needsRefresh || sharedFence.unknown || draft !== null) ? <div className={styles.cardNotice}>
          <Callout tone="danger" title={error === UNKNOWN_START_ERROR ? '無法確認開始／復原結果' : error === UNKNOWN_SCORE_ERROR ? '無法確認儲存結果' : '資料衝突，請重新整理'}
            body={error} action={<Button type="button" variant="secondary" size="sm" iconLeft="refresh-cw"
              disabled={pending || undoPending || sharedFence.pending} onClick={(event) => {
                if (error === MOVED_ERROR) {
                  const form = event.currentTarget.closest('form');
                  if (form) setDraft(saveScoreDraft(matchId, new FormData(form), props.endScores, props.teamAId, props.teamBId));
                  router.refresh();
                } else window.location.reload();
              }}>重新整理</Button>} />
        </div> : <FormError message={error} />}

        <div className={styles.submitActions} hidden={confirmUndo}>
          <p role="status" className={styles.saveStatus}>{pending || undoPending || sharedFence.pending ? '儲存中…請稍候'
            : error === UNKNOWN_SCORE_ERROR ? '儲存結果待確認'
              : error === UNKNOWN_START_ERROR ? '開始／復原結果待確認'
              : undoState.savedAt != null ? '已取消開始，正在取得最新場次資料'
              : state.savedAt !== null ? '比分已儲存' : editingFinal ? '編輯終場比分' : done ? '終場比分' : '比分尚未儲存'}</p>
          {showEditor ? <>
            {!done && <Button type="submit" variant="secondary" size="lg" disabled={submissionBlocked}
              loading={pending}>儲存</Button>}
            <Button type="submit" name="finish" value="1"
              variant={props.panel || (props.next && !done) ? 'primary' : 'secondary'} size="lg"
              loading={done && pending} disabled={submissionBlocked} iconLeft="flag">
              {done ? '儲存終場' : '結束比賽'}
            </Button>
          </> : <Button type="button" variant="secondary" size="lg" iconLeft="pencil"
            disabled={submissionBlocked} onClick={() => setEditingFinal(true)}>編輯終場</Button>}
          {done && <Button type="submit" name="intent" value="reopen" variant="ghost" size="lg"
            disabled={submissionBlocked} loading={!showEditor && pending} iconLeft="rotate-ccw">重新開啟</Button>}
          {canCancelStart && <Button type="button" onClick={() => { setConfirmUndo(true); setUndoChecked(false); }} variant="ghost" size="lg"
            disabled={submissionBlocked} loading={undoPending} iconLeft="rotate-ccw">取消開始</Button>}
          {done && <p className={styles.correctionNote}>更正比分不改場次號，後續晉級會跟著更新。</p>}
        </div>
      </form>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Final totals — every scoring mode
// ---------------------------------------------------------------------------

function TotalsEditor({
  teamA,
  teamB,
  pointsToWin,
  allowDraws,
  scoreA,
  scoreB,
  disabled,
  panelSize,
}: {
  teamA: string;
  teamB: string;
  allowDraws?: boolean;
  pointsToWin: number;
  scoreA: number | null;
  scoreB: number | null;
  disabled: boolean;
  panelSize?: boolean;
}) {
  const [a, setA] = useState(scoreA ?? 0);
  const [b, setB] = useState(scoreB ?? 0);

  return (
    <div style={{ display: 'grid', gap: 'var(--space-4)' }}>
      <ScoreStepper
        id={`score-a-${teamA}-${teamB}`}
        name="scoreA"
        label={teamA}
        value={a}
        onValueChange={setA}
        max={pointsToWin}
        disabled={disabled}
        panelSize={panelSize}
        showShortcuts
      />
      <ScoreStepper
        id={`score-b-${teamA}-${teamB}`}
        name="scoreB"
        label={teamB}
        value={b}
        onValueChange={setB}
        max={pointsToWin}
        disabled={disabled}
        panelSize={panelSize}
        showShortcuts
      />
      <p className={`tnum ${styles.meta} ${styles.numericMeta}`}>
        目標分數 {pointsToWin} 分。{allowDraws ? '同分可結束比賽。' : '同分請加賽至分出勝負。'}
      </p>
    </div>
  );
}
