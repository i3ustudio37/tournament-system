'use client';

/**
 * The button that draws the next Swiss round.
 *
 * Swiss cannot be drawn in advance: rounds 2 and up pair by current standing, so
 * they do not exist until the round before them has been played out. This is the
 * one control on the page that a director presses *during* the day rather than
 * before it.
 *
 * Whether it can be pressed is decided on the server by `planSwissNextRound` and
 * arrives here already phrased — including which matches are still outstanding.
 * Deciding it again in the browser would be a second copy of the rule, and the
 * copy that a referee sees would be the one that was wrong.
 */

import { useActionState, useId, useState, useSyncExternalStore, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Button, Card, Checkbox, Icon } from '@/ds';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import confirmStyles from '@/components/ConfirmDialog.module.css';
import type { SwissRoundWithdrawal } from '@/lib/board/ops-model';
import { swissWithdrawImpacts, swissWithdrawMessage } from '@/lib/stages/swiss';

import { FormError } from '../../../FormError';
import { drawSwissRound, withdrawSwissRound, type SwissRoundWriteState } from './actions';
import { WarningList } from './StageAdjustDialog';

const INITIAL: SwissRoundWriteState = { error: null, savedAt: null };

const NOTE: React.CSSProperties = {
  font: 'var(--fw-regular) var(--fs-sm)/var(--lh-normal) var(--font-sans)',
  color: 'var(--text-muted)',
};

function subscribeConnection(callback: () => void) {
  window.addEventListener('offline', callback);
  window.addEventListener('online', callback);
  return () => {
    window.removeEventListener('offline', callback);
    window.removeEventListener('online', callback);
  };
}

export function SwissRoundPanel({
  tournamentId,
  divisionId,
  stageId,
  stageName,
  nextRound,
  totalRounds,
  blockedReason,
  withdrawal,
  withdrawalRevision,
}: {
  tournamentId: string;
  divisionId: string;
  stageId: string;
  stageName: string;
  /** The round this would draw. `null` when there is none left to draw. */
  nextRound: number | null;
  totalRounds: number;
  /** Why it cannot be drawn right now, or `null`. */
  blockedReason: string | null;
  withdrawal?: SwissRoundWithdrawal | null;
  withdrawalRevision?: number;
}) {
  const [state, action, pending] = useActionState(drawSwissRound, INITIAL);
  const [checkedWarning, setCheckedWarning] = useState<string>();
  const warningKey = state.status === 'needs_confirmation' ? state.warningKey : undefined;
  const router = useRouter();
  const reasonId = useId();
  const online = useSyncExternalStore(subscribeConnection, () => navigator.onLine, () => true);
  const [withdrawalTarget, setWithdrawalTarget] = useState<{ round: number; revision: number } | null>(null);
  const [withdrawalError, setWithdrawalError] = useState<string | null>(null);
  const [lastWithdrawal, setLastWithdrawal] = useState<number | null>(null);
  const [withdrawing, startWithdrawal] = useTransition();
  const withdrawalReason = online ? withdrawal?.reason ?? null : '離線中';

  function confirmWithdrawal(target: NonNullable<typeof withdrawalTarget>) {
    setWithdrawalError(null);
    const form = new FormData();
    form.set('tournamentId', tournamentId);
    form.set('divisionId', divisionId);
    form.set('stageId', stageId);
    form.set('round', String(target.round));
    form.set('schedule_revision', String(target.revision));
    startWithdrawal(async () => {
      try {
        const result = await withdrawSwissRound(INITIAL, form);
        if (result.error !== null || result.savedAt === null) {
          setWithdrawalError(result.error ?? swissWithdrawMessage('unknown'));
          return;
        }
        setLastWithdrawal(result.savedAt);
        setWithdrawalTarget(null);
        router.refresh();
      } catch {
        setWithdrawalError(swissWithdrawMessage('unknown'));
      }
    });
  }

  return (
    <Card padding="var(--space-5)">
      <form action={action} style={{ display: 'grid', gap: 'var(--space-4)' }} onSubmit={(event) => {
        if (warningKey !== undefined && checkedWarning !== warningKey) event.preventDefault();
        setCheckedWarning(undefined);
      }}>
        <input type="hidden" name="tournamentId" value={tournamentId} />
        <input type="hidden" name="divisionId" value={divisionId} />
        <input type="hidden" name="stageId" value={stageId} />

        <div style={{ display: 'grid', gap: 'var(--space-2)' }}>
          <h3 style={{ font: 'var(--text-h3)' }}>{stageName} · 抽下一輪</h3>
          <p className="tnum" style={NOTE}>
            {nextRound === null
              ? `這個階段設定為 ${totalRounds} 輪，已經全部配對完成。`
              : `共 ${totalRounds} 輪。按下按鈕會依照目前的積分配對第 ${nextRound} 輪，` +
                '並排在這個階段最後一場之後，不會動到已經排好的比賽。'}
          </p>
        </div>

        {blockedReason !== null && <p style={{ color: 'var(--warning)' }}>{blockedReason}</p>}

        <FormError message={state.error} />

        {warningKey !== undefined && <>
          <WarningList title="換場緩衝提醒" messages={state.warnings?.map(({ message }) => message) ?? []} />
          <input type="hidden" name="warningKey" value={warningKey} />
          <input type="hidden" name="warningRevision" value={state.revision} />
          <label className={confirmStyles.sheetCheck}>
            <Checkbox native checked={checkedWarning === warningKey} disabled={pending}
              onChange={(event) => setCheckedWarning(event.currentTarget.checked ? warningKey : undefined)} />
            <span>我已確認以上情況，仍要儲存</span>
          </label>
        </>}

        {state.savedAt !== null && state.error === null && (lastWithdrawal === null || state.savedAt > lastWithdrawal) && (
          <p
            role="status"
            style={{
              font: 'var(--fw-medium) var(--fs-sm)/var(--lh-normal) var(--font-sans)',
              color: 'var(--success)',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 'var(--space-2)',
            }}
          >
            <Icon name="check" size={16} />
            已經配對好新的一輪。
          </p>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', flexWrap: 'wrap', gap: 'var(--space-2)' }}>
          <Button
            size="lg"
            type="submit"
            variant="secondary"
            iconLeft="layers"
            loading={pending}
            disabled={withdrawing || blockedReason !== null || nextRound === null || (warningKey !== undefined && checkedWarning !== warningKey)}
          >
            {nextRound === null ? '沒有下一輪' : `抽下一輪（第 ${nextRound} 輪）`}
          </Button>
          {withdrawal && withdrawalRevision !== undefined && <Button type="button" variant="secondary" size="lg"
            disabled={pending || withdrawing || withdrawalReason !== null}
            aria-describedby={withdrawalReason === null ? undefined : reasonId}
            onClick={() => {
              setWithdrawalError(null);
              setWithdrawalTarget({ round: withdrawal.round, revision: withdrawalRevision });
            }}>
            撤回第 {withdrawal.round} 輪
          </Button>}
        </div>
        {withdrawal && withdrawalReason && <p id={reasonId} style={{ ...NOTE, textAlign: 'right' }}>{withdrawalReason}</p>}
      </form>
      {withdrawalTarget && <ConfirmDialog open variant="sheet" level={1} title={`撤回第 ${withdrawalTarget.round} 輪？`}
        impacts={swissWithdrawImpacts(withdrawalTarget.round)} confirmLabel="撤回" danger solidDanger busy={withdrawing}
        error={withdrawalError ?? withdrawalReason} confirmDisabled={withdrawalReason !== null || withdrawal?.round !== withdrawalTarget.round}
        onClose={() => setWithdrawalTarget(null)} onConfirm={() => confirmWithdrawal(withdrawalTarget)} />}
    </Card>
  );
}
