'use client';

import { UNRESOLVED_TIES_MESSAGE } from '@/lib/stages/tie-prompt';
import { confirmGroup, unconfirmGroup } from './confirmation-actions';
import type { StandingsView } from '@/lib/board/ops-model';
import { SeatReuseChoice, type SeatMode } from '@/app/(app)/t/[id]/standings/SeatReuseChoice';
import { useOwnChange } from './OwnChanges';

import { useEffect, useId, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button, Checkbox, Select, IconButton } from '@/ds';
import { StatusBadge } from '@/components/StatusBadge';
import type { OpsView, StageListRow } from '@/lib/board/ops-model';
import { advancementPreviewChart, type PreviewResult } from '@/lib/board/advancement-preview';
import { advanceToNextStage, withdrawAdvancement, redrawAdvancement } from '@/app/(app)/t/[id]/standings/actions';
import { recordAdvancementOverride, revertAdvancementOverride } from '@/app/(app)/t/[id]/standings/override-actions';
import { recordTieResolution, deleteTieResolution } from '@/app/(app)/t/[id]/standings/tie-actions';
import { drawSwissRound, withdrawSwissRound, type SwissRoundWriteState } from '@/app/(app)/t/[id]/stages/actions';
import { swissWithdrawImpacts, swissWithdrawMessage } from '@/lib/stages/swiss';
import { WarningList } from '@/app/(app)/t/[id]/stages/StageAdjustDialog';
import { previewAdvancement } from './preview-actions';
import { StageChart } from './charts/StageChart';
import { BoardActionDialog as Dialog } from './BoardActionDialog';
import { useBoardMutation } from './useBoardMutation';
import styles from './ops.module.css';
import boardStyles from './board.module.css';
import feedback from './board.module.css';

export const opsActions = { advanceToNextStage, withdrawAdvancement, redrawAdvancement, recordAdvancementOverride, revertAdvancementOverride, recordTieResolution, deleteTieResolution, drawSwissRound, withdrawSwissRound, previewAdvancement };
export type OpsActions = Omit<typeof opsActions, 'withdrawSwissRound'> & Partial<Pick<typeof opsActions, 'withdrawSwissRound'>>;
const INITIAL = { error: null, savedAt: null, advanced: 0 };
export function opsScope(tournamentId: string, selected: StageListRow, revision: number, target = false) {
  const form = new FormData();
  form.set('tournamentId', tournamentId); form.set('divisionId', selected.divisionId);
  form.set('stageId', target ? selected.nextStageId! : selected.stageId);
  form.set('schedule_revision', String(revision));
  return form;
}
export function DrawRoundDialog({ round, selected, tournamentId, revision, offline = false, onClose, onSuccess, actions = opsActions }: {
  round: number; selected: StageListRow; tournamentId: string; revision: number; offline?: boolean; onClose: () => void; onSuccess: () => void; actions?: OpsActions;
}) {
  const registerOwn = useOwnChange();
  const router = useRouter();
  const { pending, run } = useBoardMutation(() => router.refresh());
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<SwissRoundWriteState>();
  const [checked, setChecked] = useState(false);
  return <Dialog open title={`抽第 ${round} 輪？`} pending={pending} compactClose footerCompact closeLabel="關閉" closeDisabled={pending} onClose={onClose} footer={<>
    <Button type="button" variant="secondary" disabled={pending} onClick={onClose}>取消</Button>
    <Button type="button" variant="primary" loading={pending} disabled={offline || pending || (!!warning && !checked)} onClick={() => run(async () => {
      const completeOwn = registerOwn([], true);
      try {
        const form = opsScope(tournamentId, selected, revision);
        if (warning?.warningKey) {
          form.set('warningKey', warning.warningKey);
          form.set('warningRevision', String(warning.revision));
        }
        const result = await actions.drawSwissRound(INITIAL, form);
        setChecked(false);
        setWarning(result.status === 'needs_confirmation' ? result : undefined);
        setError(result.error);
        return result.savedAt !== null && result.error === null;
      } finally { completeOwn(); }
    }, onSuccess, () => setError('無法儲存，請稍後再試。'))}>確定</Button>
  </>}>{error ? <p className={feedback.callError} role="alert">{error}</p> : undefined}
    {warning && <>
      <WarningList title="換場緩衝提醒" messages={warning.warnings?.map(({ message }) => message) ?? []} />
      <div className={boardStyles.check} style={{ marginTop: 'var(--space-4)' }}>
        <input type="checkbox" aria-label="我已確認以上情況，仍要儲存" checked={checked} disabled={pending}
          onChange={(event) => setChecked(event.currentTarget.checked)} />
        <span className={boardStyles.checkBox} aria-hidden="true"><Checkbox checked={checked} disabled={pending} /></span>
        <span>我已確認以上情況，仍要儲存</span>
      </div>
    </>}
  </Dialog>;
}

export function WithdrawSwissRoundDialog({ round, selected, tournamentId, revision, reason, onClose, actions = opsActions }: {
  round: number; selected: StageListRow; tournamentId: string; revision: number; reason: string | null;
  onClose: () => void; actions?: OpsActions;
}) {
  const registerOwn = useOwnChange();
  const router = useRouter();
  const { pending, run } = useBoardMutation(() => router.refresh());
  const [error, setError] = useState<string | null>(null);

  function confirm() {
    setError(null);
    run(async () => {
      const completeOwn = registerOwn([], true);
      try {
        const form = opsScope(tournamentId, selected, revision);
        form.set('round', String(round));
        const result = await (actions.withdrawSwissRound ?? withdrawSwissRound)(INITIAL, form);
        setError(result.error);
        return result.savedAt !== null && result.error === null;
      } finally { completeOwn(); }
    }, onClose, () => setError(swissWithdrawMessage('unknown')));
  }

  return <Dialog open title={`撤回第 ${round} 輪？`} pending={pending} compactClose footerCompact closeLabel="關閉"
    closeDisabled={pending} onClose={onClose} footer={<>
      <Button type="button" variant="secondary" disabled={pending} onClick={onClose}>取消</Button>
      <Button type="button" variant="danger" loading={pending} disabled={pending || reason !== null} onClick={confirm}>撤回</Button>
    </>}>
    <ul className={styles.swissWithdrawImpacts}>{swissWithdrawImpacts(round).map((impact) => <li key={impact}>{impact}</li>)}</ul>
    {(error ?? reason) && <p className={feedback.callError} role="alert">{error ?? reason}</p>}
  </Dialog>;
}

export function Advancement({ offline = false, animateEntry = false, ops, selected, tournamentId, revision, onRank, actions = opsActions }: {
  offline?: boolean; animateEntry?: boolean; ops: OpsView; selected: StageListRow; tournamentId: string; revision: number; onRank: () => void; actions?: OpsActions;
}) {
  const registerOwn = useOwnChange();
  const router = useRouter(); const state = ops.advancement?.[selected.stageId];
  const { pending, run: mutate } = useBoardMutation(() => router.refresh());
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [picks, setPicks] = useState<string[]>([]);
  const [withdrawalConfirmation, setWithdrawalConfirmation] = useState({ key: '', checked: false });
  const [previewState, setPreview] = useState<{ key: string; result: PreviewResult } | null>(null);
  const [seatChoice, setSeatChoice] = useState<{ scope: string; mode: SeatMode } | null>(null);
  const [dialog, setDialog] = useState<'withdraw' | 'redraw' | 'adjust' | 'revert' | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  // Restore a browser-only optional preference after hydration.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { try { const saved = localStorage.getItem('board:advance-list'); setCollapsed(saved === null ? window.innerWidth <= 1024 : saved === 'collapsed'); } catch { setCollapsed(window.innerWidth <= 1024); } }, []);
  const toggleList = () => setCollapsed((old) => { try { localStorage.setItem('board:advance-list', old ? 'expanded' : 'collapsed'); } catch { /* optional preference */ } return !old; });
  const [revertTeamId, setRevertTeamId] = useState<string | undefined>();
  const pickKey = picks.join('|');
  const previewScope = JSON.stringify([tournamentId, selected.divisionId, selected.stageId, revision, pickKey]);
  const seatMode = seatChoice?.scope === previewScope ? seatChoice.mode : undefined;
  const previewKey = JSON.stringify([previewScope, seatMode]);
  const preview = previewState?.key === previewKey ? previewState.result : null;
  useEffect(() => {
    let active = true;
    if (state?.step !== 'submit' || picks.length !== state.plan.openPlaces) return;
    const form = opsScope(tournamentId, selected, revision);
    picks.forEach((id) => form.append('pick', id));
    actions.previewAdvancement(form, seatMode).then((result) => {
      if (!active) return;
      setPreview({ key: previewKey, result });
      if (result.seatReuse?.kind === 'reuse' && seatMode === undefined) {
        setSeatChoice({ scope: previewScope, mode: 'reuse' });
      }
    }).catch(() => {
      if (active) setPreview({ key: previewKey, result: { error: '無法儲存，請稍後再試。', random: false, fills: [] } });
    });
    return () => { active = false; };
    // Scope and picks are intentionally primitive dependencies: refresh invalidates the preview.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state?.step, state?.plan.openPlaces, selected.stageId, revision, tournamentId, pickKey, actions, seatMode]);
  const withdrawalsUnknown = state?.step === 'submit' && (state.withdrawalsUnknown ?? false);
  const withdrawnIds = state?.step === 'submit' && !withdrawalsUnknown ? state.withdrawnTeamIds ?? [] : [];
  const selectedWithdrawnIds = state?.step === 'submit' ? [
    ...state.plan.qualified,
    ...state.plan.contenders.filter(({ teamId }) => picks.includes(teamId)),
  ].map(({ teamId }) => teamId).filter((id) => withdrawnIds.includes(id)) : [];
  const hasWithdrawn = selectedWithdrawnIds.length > 0;
  const withdrawalKey = hasWithdrawn ? JSON.stringify([tournamentId, selected.stageId, [...selectedWithdrawnIds].sort()]) : '';
  const withdrawalChecked = withdrawalConfirmation.key === withdrawalKey && withdrawalConfirmation.checked;
  // A previous acknowledgment cannot carry over when the withdrawn teams change.
  if (withdrawalConfirmation.key !== withdrawalKey) {
    setWithdrawalConfirmation({ key: withdrawalKey, checked: false });
  }
  const withdrawalCheckLabel = '我已確認，仍要送出';
  if (!state) return null;
  const names = state.names;
  const scope = () => { const form = opsScope(tournamentId, selected, revision); picks.forEach((id) => form.append('pick', id)); return form; };
  function run(action: (previous: typeof INITIAL, form: FormData) => Promise<{ error: string | null; savedAt: number | null }>, form: FormData) {
    if (offline) return;
    mutate(async () => {
      setSending(dialog === null);
      setError(null);
      const completeOwn = registerOwn([], true);
      try {
        const result = await action(INITIAL, form);
        setError(result.error);
        return result.savedAt !== null && result.error === null;
      } finally { completeOwn(); }
    }, () => { setDialog(null); setPicks([]); setSeatChoice(null); },
    () => setError('無法儲存，請稍後再試。'));
  }
  const displayError = error ?? preview?.error;
  const seats = preview?.seatReuse;
  const seatReady = !seats || seats.kind === 'none' || !!seatMode && seats.seatPlanKey !== null &&
    (seats.kind !== 'blocked' || seatMode === 'redraw');
  const ready = state.step === 'submit' || state.step === 'done';
  const targetChart = ops.charts?.find((chart) => chart.key === selected.nextStageId);
  const chart = state.step === 'done' ? targetChart : preview && !preview.error ? advancementPreviewChart(targetChart, preview, names) : undefined;

  return <>
    <div className={`${styles.opb} ${styles.adv} ${ready ? styles.seatLayout : ''} ${animateEntry ? boardStyles.tabContent : ''}`} role="tabpanel" id="ops-content" aria-labelledby="ops-adv">
      {!ready && <p className={styles.note}>{(!state.reason || state.reason !== state.confirmationError) ? state.reason ?? (state.step === 'tie' ? UNRESOLVED_TIES_MESSAGE : null) : null}</p>}
      {ready && <div className={styles.avg} data-collapsed={collapsed || undefined}>
        <div className={styles.listColumn}>
          <div className={styles.listHeading}>
            <h4 hidden={collapsed}>晉級到 {state.nextStageName}</h4>
            <IconButton className={styles.listToggle} variant="secondary" size="sm" icon={collapsed ? "panel-left-open" : "panel-left-close"} aria-label={collapsed ? "展開晉級名單" : "收合晉級名單"} aria-expanded={!collapsed} onClick={toggleList} />
          </div>
          {withdrawalsUnknown && <p className={styles.note}>無法讀取退賽名單。送出前請到「資訊」確認有無退賽隊伍。</p>}
          {hasWithdrawn && <div className={styles.withdrawnNotice} role="alert" data-withdrawn-notice>
            <strong>晉級名單內有已退賽的隊伍</strong>
            <div>{selectedWithdrawnIds.map((id) => names[id]).join('、')}</div>
            <div>送出後，系統會判這些隊伍的對手勝。</div>
            <div>之後無法再調整或撤回晉級名單。</div>
            <div>要改由其他隊伍晉級，請先調整名次再送出。</div>
          </div>}
          <div className={styles.avl} hidden={collapsed}>
            <ul className={styles.ql}>{(state.step === 'done' ? state.submittedCandidates : state.plan.qualified).map((team) => {
              const record = state.records.find((entry) => entry.teamIds[0] === team.teamId);
              const tieLabel = record ? record.method === 'lot' ? '抽籤' : '加賽勝' : '';
              const status = withdrawnIds.includes(team.teamId) ? [tieLabel, '已退賽'].filter(Boolean).join('・') : tieLabel;
              return <li key={team.teamId}><b>{team.rank}</b><span>{names[team.teamId]}</span><small>{status}</small></li>;
            })}</ul>
            {state.step !== 'done' && state.plan.contenders.map((team) => <label className={styles.pick} key={team.teamId}><input type="checkbox" checked={picks.includes(team.teamId)} disabled={pending} onChange={(event) => { setPreview(null); setPicks(event.target.checked ? [...picks, team.teamId] : picks.filter((id) => id !== team.teamId)); }} />{names[team.teamId]}{withdrawnIds.includes(team.teamId) ? '（已退賽）' : null}</label>)}
            {state.overrideView?.adjustments.map((record) => <div key={record.teamId} className={styles.record}><span>{record.teamName} · {record.kindLabel} → {record.replacementName}</span><Button variant="secondary" size="sm" disabled={offline || pending || !state.adjust.enabled} onClick={() => { setRevertTeamId(record.teamId); setDialog('revert'); }}>撤銷調整</Button></div>)}
          </div>
        </div>
        <div className={styles.avr} data-adv-preview>{preview?.random && <p className={styles.note}>送出時抽籤</p>}<StageChart preview chart={chart} nextRound={null} onMatch={() => {}} onDrawNext={() => {}} /></div>
      </div>}
      {state.step === 'done' && state.records.map((record) => <span key={record.id} className={styles.srOnly}>{record.teamIds.map((id) => names[id]).join(' → ')}</span>)}
      {state.confirmationError && <p className={styles.note}>{state.confirmationError}</p>}
      {displayError && displayError !== state.confirmationError && <p className={feedback.callError} role="alert">{displayError}</p>}
      {state.step === 'done' && [state.seatMismatchNote ?? state.withdraw.reason, state.redraw.reason, state.adjust.reason].filter((reason, i, all) => reason && reason !== state.confirmationError && all.indexOf(reason) === i).map((reason) => <p key={reason} className={styles.note}>{reason}</p>)}
    </div>
    {state.step === 'submit' && seats && seats.kind !== 'none' && !seats.error && <div className={styles.seatChoice} data-seat-choice><SeatReuseChoice organizerStyle result={seats} value={seatMode}
      onChange={(mode) => setSeatChoice({ scope: previewScope, mode })} disabled={offline || pending} /></div>}
    {hasWithdrawn && <div className={`${boardStyles.check} ${styles.withdrawnCheck}`}>
      <input type="checkbox" aria-label={withdrawalCheckLabel} checked={withdrawalChecked} disabled={offline || pending}
        onChange={(event) => setWithdrawalConfirmation({ key: withdrawalKey, checked: event.currentTarget.checked })} />
      <span className={boardStyles.checkBox} aria-hidden="true"><Checkbox checked={withdrawalChecked} disabled={offline || pending} /></span>
      <span>{withdrawalCheckLabel}</span>
    </div>}
    <div className={styles.opf}>{state.step === 'done' && !(pending && sending) ? <>
      <Button variant="danger" size="sm" disabled={offline || pending || !state.withdraw.enabled} onClick={() => setDialog('withdraw')}>撤回</Button>
      <Button variant="secondary" size="sm" disabled={offline || pending || !state.redraw.enabled} onClick={() => setDialog('redraw')}>重抽</Button>
      <Button variant="secondary" size="sm" disabled={offline || pending || !state.adjust.enabled} onClick={() => setDialog('adjust')}>調整晉級名單</Button>
      {offline && !dialog && <span className={boardStyles.offlineNote} role="status">離線中</span>}
    </> : <><Button variant="secondary" size="sm" disabled={pending} onClick={onRank}>上一步</Button><span />{(state.step === 'submit' || pending && sending) && <Button variant="primary" size="md" loading={pending} disabled={offline || pending || !!state.confirmationError || picks.length !== state.plan.openPlaces || !preview || !!preview.error || !seatReady || (hasWithdrawn && !withdrawalChecked)} onClick={() => {
        if (!preview || !seatReady) return;
        const form = scope();
        if (seats && seats.kind !== 'none' && seatMode && seats.seatPlanKey) {
          form.set('seatMode', seatMode); form.set('seatPlanKey', seats.seatPlanKey);
        }
        run(actions.advanceToNextStage, form);
      }}>送出晉級</Button>}</>}</div>
    {dialog && <AdjustmentDialog key={dialog} initialTeamId={revertTeamId} mode={dialog} state={state} pending={pending} offline={offline} error={error} onClose={() => { if (!pending) setDialog(null); }} onSubmit={(values) => {
      const form = scope(); new FormData(values).forEach((value, key) => form.set(key, value));
      if (dialog === 'withdraw' || dialog === 'redraw') form.set('stageId', selected.nextStageId!);
      run(dialog === 'withdraw' ? actions.withdrawAdvancement : dialog === 'redraw' ? actions.redrawAdvancement : dialog === 'revert' ? actions.revertAdvancementOverride : actions.recordAdvancementOverride, form);
    }} />}
  </>;
}

type Advance = NonNullable<OpsView['advancement']>[string];
function AdjustmentDialog({ mode, initialTeamId, state, pending, offline, error, onClose, onSubmit }: { initialTeamId?: string; mode: 'withdraw' | 'redraw' | 'adjust' | 'revert'; state: Advance; pending: boolean; offline: boolean; error: string | null; onClose: () => void; onSubmit: (form: HTMLFormElement) => void }) {
  const id = useId();
  const formId = `${id}-form`;
  const qualified = state.overrideView?.qualified ?? [];
  const records = state.overrideView?.adjustments ?? [];
  const [teamId, setTeamId] = useState(mode === 'revert' ? initialTeamId ?? records[0]?.teamId ?? '' : qualified[0]?.teamId ?? '');
  const [reasonLength, setReasonLength] = useState(0);
  const target = qualified.find((team) => team.teamId === teamId);
  const checkLabel = mode === 'redraw' ? `我了解${state.nextStageName}的晉級籤位會重新抽` : mode === 'revert' ? '我了解這會以撤銷後的名單重新送出晉級' : '我了解這會以調整後的名單重新送出晉級';
  const confirmLabel = mode === 'withdraw' ? '撤回' : mode === 'redraw' ? '重抽晉級籤' : mode === 'revert' ? '撤銷調整並重新送出' : '確認調整並重新送出';
  const impacts = mode === 'redraw'
    ? [`重新抽${state.nextStageName}的晉級籤位（${state.redraw.teamCount} 隊）`, '已排好的時間不變', '保留抽籤版本、時間、操作人與原因']
    : mode === 'revert'
      ? [
          `${records.find((record) => record.teamId === teamId)?.teamName ?? ''} 會依成績回到晉級名單，${records.find((record) => record.teamId === teamId)?.replacementName ?? ''} 讓出這個位置`,
          '已打的比分不變，其他隊伍的名次不重排',
          '接收階段有比賽開打後，無法再撤銷',
        ]
      : ['已打的比分不變，其他隊伍的名次不重排', '調整等於用新名單重新送出晉級；接收階段有比賽開打後，無法再調整或撤銷'];
  return <Dialog
    open
    title={mode === 'withdraw' ? '撤回晉級？' : mode === 'redraw' ? '重抽晉級籤' : mode === 'revert' ? '撤銷調整' : '調整晉級名單'}
    pending={pending}
    compactClose
    footerCompact
    closeLabel="關閉"
    closeDisabled={pending}
    onClose={onClose}
    footer={<>
      <Button type="button" variant="secondary" disabled={pending} onClick={onClose}>取消</Button>
      <Button type="submit" form={formId} variant="primary" loading={pending} disabled={offline || pending || (mode === 'adjust' && !target?.adjust.choices.options.length)}>{confirmLabel}</Button>
    </>}
  >
    <form id={formId} className={styles.dialogForm} onSubmit={(event) => { event.preventDefault(); if (!offline && !pending) onSubmit(event.currentTarget); }}>
      {mode === 'withdraw' && <p className={styles.dialogLead}>下一階段的名單與抽籤會清空，改完比分後需重新送出。</p>}
      {mode !== 'withdraw' && <fieldset disabled={pending} className={styles.dialogFields}>
        {(mode === 'adjust' || mode === 'revert') && (
          <div className={styles.dialogField}>
            <label htmlFor={`${id}-team`}>隊伍</label>
            <Select id={`${id}-team`} name="teamId" disabled={pending} value={teamId} onChange={(event) => setTeamId(event.target.value)}
              options={(mode === 'revert' ? records.map((record) => ({ value: record.teamId, label: record.teamName })) : qualified.map((team) => ({ value: team.teamId, label: team.label })))} />
          </div>
        )}
        {mode === 'adjust' && <>
          <div className={styles.dialogField}>
            <label htmlFor={`${id}-kind`}>類別</label>
            <Select id={`${id}-kind`} name="kind" disabled={pending} options={[{ value: 'disqualified', label: '取消資格' }, { value: 'withdrawn', label: '棄賽' }]} />
          </div>
          <div className={styles.dialogField}>
            <label htmlFor={`${id}-replacement`}>替補隊伍</label>
            <Select id={`${id}-replacement`} name="replacementTeamId" key={teamId} required disabled={pending} defaultValue={target?.adjust.choices.suggestedTeamId ?? ''}
              options={(target?.adjust.choices.options ?? []).map((option) => ({ value: option.teamId, label: option.label }))} />
          </div>
        </>}
        <section className={styles.dialogImpacts} aria-labelledby={`${id}-impacts`}>
          <h4 id={`${id}-impacts`}>影響說明</h4>
          <ul>{impacts.map((line) => <li key={line}>{line}</li>)}</ul>
        </section>
        <div className={styles.dialogField}>
          <label htmlFor={`${id}-reason`}>原因（必填）</label>
          <textarea id={`${id}-reason`} name="reason" rows={3} required maxLength={200} aria-describedby={`${id}-reason-hint`} onChange={(event) => setReasonLength(event.currentTarget.value.length)} />
          <span id={`${id}-reason-hint`} className={styles.dialogHint} aria-live="polite" aria-atomic="true">1–200 字 · 目前 {reasonLength} 字</span>
        </div>
        <label htmlFor={`${id}-confirmed`} className={styles.dialogCheck}>
          <Checkbox native id={`${id}-confirmed`} name="confirmed" value="yes" required disabled={pending} />
          <span>{checkLabel}</span>
        </label>
      </fieldset>}
      {offline && <p className={boardStyles.offlineNote} role="status">離線中</p>}
      {error && <p className={feedback.callError} role="alert">{error}</p>}
    </form>
  </Dialog>;
}


export function GroupConfirmation({ group, tournamentId, selected, revision, offline = false }: {
  group: NonNullable<StandingsView['tables'][number]['confirmation']>; tournamentId: string; selected: StageListRow; revision: number; offline?: boolean;
}) {
  const router = useRouter();
  const registerOwn = useOwnChange();
  const { pending, run: mutate } = useBoardMutation(() => router.refresh());
  const [error, setError] = useState<string | null>(null);
  const [undo, setUndo] = useState<number | null>(null);
  const [cancelling, setCancelling] = useState(false);
  useEffect(() => { if (undo === null || pending) return; const timer = setTimeout(() => setUndo(null), 5000); return () => clearTimeout(timer); }, [undo, pending]);
  function run(cancel: boolean) {
    if (offline) return;
    mutate(async () => {
      setCancelling(cancel);
      const done = registerOwn([], true);
      try {
        const form = opsScope(tournamentId, selected, cancel && undo !== null ? undo : revision);
        form.set('groupNo', String(group.groupNo));
        const result = await (cancel ? unconfirmGroup : confirmGroup)(null, form);
        setError(result.error);
        if (result.error === null && !cancel) setUndo(result.revision ?? null);
        if (result.error !== null) router.refresh();
        return result.error === null;
      } finally { done(); }
    }, () => { if (cancel) setUndo(null); }, () => setError('無法儲存，請稍後再試。'));
  }
  if (!group.complete) return null;
  const confirmed = group.confirmed || undo !== null || pending && cancelling;
  // U2: after advancement, an invalidated (non-legacy) record may be confirmed again;
  // only then is the "withdraw first" note hidden.
  const frozen = group.submitted && !(group.invalid && !confirmed);
  return <span className={styles.confirmRow}>
    {confirmed ? <><StatusBadge status="ok" label="已確認" size="md" semanticColor />{!group.submitted && <Button variant="secondary" size="sm" loading={pending} disabled={offline || pending} onClick={() => run(true)}>{undo !== null ? '復原' : '取消確認'}</Button>}</>
      : <>{group.invalid && <span className={styles.note}>名次變動，請重新確認</span>}<Button variant="secondary" size="sm" loading={pending} disabled={offline || pending || group.tied || frozen} onClick={() => run(false)}>確認名次</Button></>}
    {frozen && <span className={styles.note}>晉級已送出，要改請先撤回晉級。</span>}
    {error && <span role="alert" className={feedback.callError}>{error}</span>}
  </span>;
}
