'use client';

/**
 * Who goes through to the next stage.
 *
 * Most of the time this is a single button: the places divide between the
 * groups, the results decide every one of them, and pressing it writes the
 * qualifiers into a bracket that is already drawn and already timed.
 *
 * The interesting case is the other one. When `advanceCount` does not divide —
 * five places out of two groups — or when a tie survives every tiebreaker, the
 * remaining places cannot be computed. Point difference is not comparable across
 * groups that played different opponents, so a table that ranked 「A 組第 3」
 * against 「B 組第 3」 would be inventing a result. The contenders are listed and
 * the director picks, and the picks are re-checked on the server.
 *
 * The count is enforced here only so the button is honest about being ready; the
 * server refuses the wrong number regardless.
 */

import { tiebreakTraits, type TiebreakRule } from '@/lib/engine';
import { useActionState, useEffect, useId, useState } from 'react';
import { Checkbox, Badge, Button, Card, Icon } from '@/ds';

import type { SeatReusePreview } from '@/lib/board/advancement-preview';
import { SeatReuseChoice, type SeatMode } from './SeatReuseChoice';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Callout } from '@/components/Callout';
import { advancementSeatMismatchNote } from '@/lib/stages/advancement-seat-mismatch';
import { WITHDRAW_UNSUPPORTED } from '@/lib/stages/withdrawal-availability';
import type { StageRecord } from '@/lib/stages/types';
import type { AdvancementOverrideKind } from '@/lib/stages/advancement-override-records';
import { advanceToNextStage, previewSeatReuse, withdrawAdvancement, type AdvanceState } from './actions';
import {
  AdvancementOverrideDialog,
  RevertOverrideDialog,
  type OverrideScope,
  type OverrideTarget,
  type RevertTarget,
} from './AdvancementOverrideDialog';
import feedback from '../../../feedback.module.css';
import styles from './standings.module.css';

const INITIAL: AdvanceState = { error: null, savedAt: null, advanced: 0 };

export interface AdvanceContender {
  teamId: string;
  label: string;
}

/** #19: a contested place the cross-group comparison awarded. */
export interface AutoAwardedPlace extends AdvanceContender {
  stats?: { played?: number; won: number; pointsFor: number; pointsAgainst?: number; pointsDiff: number };
}

/** A team through to the next stage, with what the director can do about it (#168). */
export interface AdvanceQualifier {
  teamId: string;
  /** 「隊名（A 組第 2 名）」: the seat it holds. */
  label: string;
  /** Name of the removed team whose seat this one took, when it is a replacement. */
  replacedName?: string;
  /** What the adjust dialog needs. */
  adjust: OverrideTarget;
}

/** A recorded 主辦方調整 of this stage. */
export interface AdvanceAdjustment {
  teamId: string;
  teamName: string;
  kind: AdvancementOverrideKind;
  kindLabel: string;
  replacementName: string;
  /** Owner-only; `null` when the audit could not be read. Shown as plain text. */
  reason: string | null;
  /** Already formatted on the server (Asia/Taipei). */
  timeLabel: string;
  status: 'applied' | 'removed-not-qualified' | 'needs-new-replacement';
  /** For choosing another replacement. */
  rechoose: OverrideTarget;
  revert: RevertTarget;
}

function rate(won: number, played: number | undefined): string {
  return played ? `${won}/${played}（${((won / played) * 100).toFixed(0)}%）` : '—';
}

function ratio(pointsFor: number, pointsAgainst: number | undefined): string {
  if (pointsAgainst === undefined) return '—';
  return pointsAgainst === 0 ? '—' : (pointsFor / pointsAgainst).toFixed(2);
}

function perMatch(value: number, played: number | undefined): string {
  if (!played) return '—';
  const average = value / played;
  return `${average > 0 ? '+' : ''}${average.toFixed(2)}`;
}

export function AdvancePanel({
  tournamentId,
  divisionId,
  stageId,
  stageName,
  nextStageName,
  nextStageId,
  nextStageFormat,
  scheduleRevision,
  withdrawalStarted = true,
  seatMismatch = false,
  advanceCount,
  qualified,
  adjustments = [],
  adjustDisabledReason = null,
  openPlaces,
  contenders,
  blockedReason,
  orderNote = false,
  alreadyAdvanced = false,
  withdrawnTeamIds,
  withdrawalsUnknown = false,
  autoAwarded = [],
  tiebreakRule,
  allowDraws = false,
}: {
  tournamentId: string;
  divisionId: string;
  stageId: string;
  stageName: string;
  nextStageName: string;
  nextStageId?: string;
  nextStageFormat?: StageRecord['format'];
  scheduleRevision?: number;
  withdrawalStarted?: boolean;
  seatMismatch?: boolean;
  advanceCount: number;
  /** Teams already through, in finishing order (adjustments applied). */
  qualified: AdvanceQualifier[];
  /** #168: the recorded adjustments of this stage. */
  adjustments?: AdvanceAdjustment[];
  /**
   * #168: why adjusting is not possible right now (the results are not final,
   * or the receiving stage has started), or `null`.
   */
  adjustDisabledReason?: string | null;
  /** Places the director has to award. Zero when the results settle them all. */
  openPlaces: number;
  contenders: AdvanceContender[];
  /** Why advancement cannot run at all, or `null`. */
  blockedReason: string | null;
  /** Full advancement: some teams have an order instead of a placement. */
  orderNote?: boolean;
  alreadyAdvanced?: boolean;
  withdrawnTeamIds?: ReadonlySet<string>;
  withdrawalsUnknown?: boolean;
  /** #19 stats-v1: contested places decided by the cross-group comparison. */
  autoAwarded?: AutoAwardedPlace[];
  tiebreakRule?: TiebreakRule;
  allowDraws?: boolean;
}) {
  const formId = useId();
  const [submittedSuccessfully, setSubmittedSuccessfully] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [state, action, pending] = useActionState(async (previousState: AdvanceState, formData: FormData) => {
    if (!seatReady) return previousState;
    const result = await advanceToNextStage(previousState, formData);
    if (result.savedAt !== null && result.error === null) { setConfirming(false); setSubmittedSuccessfully(true); }
    return result;
  }, INITIAL);
  const [picked, setPicked] = useState<string[]>([]);
  const [seatPreview, setSeatPreview] = useState<SeatReusePreview | null>(null);
  const [seatMode, setSeatMode] = useState<SeatMode | undefined>();
  const pickKey = picked.join('|');
  useEffect(() => {
    if (!confirming) return;
    let active = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Discard the previous preview while checking the current list.
    setSeatPreview(null);
    setSeatMode(undefined);
    const form = new FormData();
    form.set('tournamentId', tournamentId);
    form.set('divisionId', divisionId);
    form.set('stageId', stageId);
    picked.forEach((id) => form.append('pick', id));
    previewSeatReuse(form).then((result) => {
      if (!active) return;
      setSeatPreview(result);
      setSeatMode(result.kind === 'reuse' ? 'reuse' : undefined);
    }).catch(() => {
      if (active) setSeatPreview({ error: '無法儲存，請稍後再試。', kind: 'none', reason: null, swaps: [], seatPlanKey: null });
    });
    return () => { active = false; };
    // The joined picks identify the exact list being confirmed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [confirming, tournamentId, divisionId, stageId, scheduleRevision, pickKey]);
  const seatReady = seatPreview !== null && seatPreview.error === null &&
    (seatPreview.kind === 'none' || !!seatMode && seatPreview.seatPlanKey !== null &&
      (seatPreview.kind !== 'blocked' || seatMode === 'redraw'));

  const [adjusting, setAdjusting] = useState<OverrideTarget | null>(null);
  const withdrawalUnsupported = nextStageFormat !== undefined && nextStageFormat !== 'single_elim' && nextStageFormat !== 'double_elim';
  const [withdrawing, setWithdrawing] = useState(false);
  const [reverting, setReverting] = useState<RevertTarget | null>(null);

  const toggle = (teamId: string) => {
    setPicked((current) =>
      current.includes(teamId)
        ? current.filter((entry) => entry !== teamId)
        : [...current, teamId],
    );
  };

  const withdrawnLabels = new Map<string, string>();
  if (!alreadyAdvanced && !withdrawalsUnknown && withdrawnTeamIds?.size) {
    for (const { teamId, label } of [...qualified, ...contenders.filter(({ teamId }) => picked.includes(teamId))]) {
      if (withdrawnTeamIds.has(teamId) && !withdrawnLabels.has(teamId)) withdrawnLabels.set(teamId, label);
    }
  }
  const withdrawnNames = [...withdrawnLabels.values()].join('、');
  const hasWithdrawn = withdrawnLabels.size > 0;
  const withdrawalConsequence = '送出後，系統會判這些隊伍的對手勝。';

  const ready = blockedReason === null && picked.length === openPlaces;
  const scope: OverrideScope = { tournamentId, divisionId, stageId };
  // Before the list is sent the open places are part of what an adjustment
  // sends, so they have to be decided first. Afterwards the sent list says.
  const placesUndecided = openPlaces > 0 && !alreadyAdvanced && picked.length !== openPlaces;
  const lockReason = adjustDisabledReason ??
    (placesUndecided ? `還有 ${openPlaces} 個待選名額，請先選好再調整。` : null);
  const lockNoteId = `${stageId}-adjust-lock`;

  return (
    <Card padding="var(--space-5)" className={`${styles.advancePanel} no-print`}>
      <form id={formId} action={action} className={styles.advanceForm}>
        <input type="hidden" name="tournamentId" value={tournamentId} />
        <input type="hidden" name="divisionId" value={divisionId} />
        <input type="hidden" name="stageId" value={stageId} />
        {seatPreview && seatPreview.kind !== 'none' && !seatPreview.error && seatMode && seatPreview.seatPlanKey && <>
          <input type="hidden" name="seatMode" value={seatMode} />
          <input type="hidden" name="seatPlanKey" value={seatPreview.seatPlanKey} />
        </>}
        {picked.map((teamId) => (
          <input key={teamId} type="hidden" name="pick" value={teamId} />
        ))}

        <div className={styles.advanceGroup}>
          <h4 className={styles.advanceTitle}>晉級面板</h4>
          <p className={`tnum ${styles.note}`}>
            {stageName} → {nextStageName} · 共 {advanceCount} 個名額。晉級不會改變已排好的時間與場地。
          </p>
        </div>

        {qualified.length > 0 && (
          <div className={styles.advanceGroup}>
            <p className={styles.autoSummary}><span><Icon name="check" size={16} />自動晉級</span><strong>{qualified.length}／{advanceCount}</strong></p>
            <div className={styles.qualifiedList}>
              {qualified.map((entry, index) => (
                <span key={entry.teamId} className={styles.qualifiedItem}>
                  <Badge tone="neutral" variant="soft">
                    {index + 1}. {entry.label}
                  </Badge>
                  {entry.replacedName !== undefined && (
                    <span className={styles.note}>替補 {entry.replacedName} 的位置</span>
                  )}
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    iconLeft="user-x"
                    disabled={lockReason !== null || entry.adjust.choices.options.length === 0}
                    aria-describedby={lockReason === null ? undefined : lockNoteId}
                    title={entry.adjust.choices.options.length === 0 ? '沒有可選的替補隊伍' : undefined}
                    onClick={() => setAdjusting(entry.adjust)}
                  >
                    調整
                  </Button>
                </span>
              ))}
            </div>
            {lockReason !== null && <p id={lockNoteId} className={styles.note}>無法調整：{lockReason}</p>}
            {orderNote && (
              <p className={styles.note}>
                全部晉級：沒有名次的隊伍只顯示晉級順序，依本階段結果與賽前種子序。
              </p>
            )}
          </div>
        )}

        {adjustments.length > 0 && (
          <div className={styles.advanceGroup}>
            <h5 className={styles.pickTitle}><Icon name="user-x" size={16} />主辦方調整</h5>
            <ul className={styles.adjustList}>
              {adjustments.map((row) => (
                <li key={row.teamId} className={styles.adjustItem}>
                  <p>
                    <Badge tone="warning" variant="soft">主辦方調整：{row.kindLabel}</Badge>{' '}
                    <strong>{row.teamName}</strong>
                  </p>
                  {row.status === 'applied' && <p>替補：{row.replacementName}</p>}
                  {row.status === 'removed-not-qualified' && (
                    <p className={styles.note}>
                      {row.teamName} 依成績已不在晉級名單上，不需要替補（{row.replacementName} 沒有被加入）。
                    </p>
                  )}
                  {row.status === 'needs-new-replacement' && (
                    <p className={styles.fieldError} role="alert">
                      替補 {row.replacementName} 已無法坐進這個位置，請改選替補或撤銷調整。
                    </p>
                  )}
                  <p>原因：{row.reason ?? '（無法讀取）'}</p>
                  <p className={`tnum ${styles.note}`}>{row.timeLabel}</p>
                  <div className={styles.adjustActions}>
                    {row.status === 'needs-new-replacement' && (
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        disabled={lockReason !== null || row.rechoose.choices.options.length === 0}
                        onClick={() => setAdjusting(row.rechoose)}
                      >
                        改選替補
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      iconLeft="rotate-ccw"
                      disabled={lockReason !== null}
                      onClick={() => setReverting(row.revert)}
                    >
                      撤銷調整
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
            {lockReason !== null && (
              <p className={styles.note}>無法撤銷或改選：{lockReason}</p>
            )}
          </div>
        )}

        {alreadyAdvanced && seatMismatch && <p className={styles.note}>{advancementSeatMismatchNote(seatMismatch, withdrawalStarted)}</p>}

        {alreadyAdvanced && !withdrawalStarted && nextStageId !== undefined && scheduleRevision !== undefined && (
          <div className={styles.adjustActions}>
            <Button type="button" variant="ghost" size="sm" disabled={withdrawalUnsupported} onClick={() => setWithdrawing(true)}>
              撤回晉級
            </Button>
            {withdrawalUnsupported && <p className={styles.note}>{WITHDRAW_UNSUPPORTED}</p>}
          </div>
        )}

        {autoAwarded.length > 0 && (
          <div className={styles.advanceGroup}>
            <p className={styles.note}>
              依跨組比較自動決定 {autoAwarded.length} 個待決名額（{tiebreakTraits(tiebreakRule).crossGroupAvgPointsNote && allowDraws ? '每場平均積分 → ' : ''}勝率 → 商率 → 每場平均分差 → 每場平均得分）。
              確認無誤後仍需按「送出晉級名單」。
            </p>
            <table className={styles.compareTable}>
              <thead><tr><th>隊伍</th><th>勝率</th><th>商率</th><th>每場分差</th><th>每場得分</th></tr></thead>
              <tbody>
                {autoAwarded.map((place) => (
                  <tr key={place.teamId}>
                    <td>{place.label}</td>
                    <td className="tnum">{place.stats ? rate(place.stats.won, place.stats.played) : '—'}</td>
                    <td className="tnum">{place.stats ? ratio(place.stats.pointsFor, place.stats.pointsAgainst) : '—'}</td>
                    <td className="tnum">{place.stats ? perMatch(place.stats.pointsDiff, place.stats.played) : '—'}</td>
                    <td className="tnum">{place.stats ? perMatch(place.stats.pointsFor, place.stats.played) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {openPlaces > 0 && (
          <div className={styles.pickPanel}>
            <h5 className={styles.pickTitle}><Icon name="list-checks" size={16} />待選晉級 · {openPlaces} 個名額</h5>
            <p className={styles.note}>
              還有 {openPlaces} 個名額無法由成績決定：這些隊伍在不同組打不同的對手，
              小分差無法互相比較。請選出 {openPlaces} 隊。
            </p>
            <div className={styles.advanceChoices}>
              {contenders.map((contender) => {
                const checked = picked.includes(contender.teamId);
                const disabled =
                  pending || blockedReason !== null || (!checked && picked.length >= openPlaces);

                return (
                  <label key={contender.teamId} className={styles.choiceLabel}>
                    <Checkbox native tone="ink"
                      className={styles.choiceInput}
                      checked={checked}
                      disabled={disabled}
                      onChange={() => toggle(contender.teamId)}
                    />
                    <span>{contender.label}</span>
                  </label>
                );
              })}
            </div>
            <p className={`tnum ${styles.note}`}>
              已選 {picked.length} / {openPlaces} 隊。
            </p>
          </div>
        )}

        {blockedReason !== null && <Callout tone="info" title="尚未能晉級" body={blockedReason} />}

        {state.error && !confirming && <Callout tone="danger" title="晉級未完成" body={state.error} />}

        {(alreadyAdvanced || (state.savedAt !== null && state.error === null)) && (
          <div className={submittedSuccessfully ? feedback.advanceIn : undefined}><Callout tone="success" title="已全部晉級" body={`${alreadyAdvanced ? advanceCount : state.advanced} 隊已寫入${nextStageName}籤位。`} /></div>
        )}

        {!alreadyAdvanced && withdrawalsUnknown && <Callout tone="info" title="無法讀取退賽名單"
          body="送出前請到主控板的「資訊」確認有無退賽隊伍。" />}
        {hasWithdrawn && <Callout tone="warning" role="alert" title="晉級名單內有已退賽的隊伍" body={<>
          <div>{withdrawnNames}</div>
          <div>{withdrawalConsequence}</div>
          <div>之後無法再調整或撤回晉級名單。</div>
          <div>要改由其他隊伍晉級，請先調整名次再送出。</div>
        </>} />}

        <div className={styles.submitRow}>
          {/* Secondary, not primary: the page's one crimson element is the band
              of teams above the qualifying line, and a second would split the
              eye between the answer and the button that acts on it. */}
          <Button
            type="button"
            variant="primary"
            size="md"
            iconLeft="arrow-right"
            loading={pending}
            disabled={!ready}
            onClick={() => { setSeatPreview(null); setSeatMode(undefined); setConfirming(true); }}
          >
            送出晉級名單
          </Button>
        </div>
      </form>
      {/* Outside the form above: a dialog has its own, and forms do not nest. */}
      <ConfirmDialog variant="sheet" nativeCheckbox open={confirming} level={hasWithdrawn ? 2 : 1} title="送出晉級名單？"
        resetKey={hasWithdrawn ? JSON.stringify([...withdrawnLabels.keys()].sort()) : undefined}
        checkLabel={hasWithdrawn ? '我已確認，仍要送出' : undefined}
        body={`${advanceCount} 隊會寫入${nextStageName}籤位。${seatMismatch && !withdrawalStarted ? '下一階段的對戰會照目前名次重排，和原本排好的不同。' : ''}${hasWithdrawn ? `名單內有已退賽的隊伍：${withdrawnNames}。${withdrawalConsequence}` : ''}`}
        confirmLabel="送出" cancelLabel="取消" confirmType="submit" form={formId}
        busy={pending} confirmDisabled={!seatReady} error={seatPreview?.error ?? state.error} onClose={() => setConfirming(false)}>
        {seatPreview && <SeatReuseChoice organizerStyle result={seatPreview} value={seatMode} onChange={setSeatMode} disabled={pending} />}
      </ConfirmDialog>
      {withdrawing && nextStageId !== undefined && scheduleRevision !== undefined && (
        <WithdrawalDialog tournamentId={tournamentId} divisionId={divisionId}
          stageId={nextStageId} scheduleRevision={scheduleRevision}
          onClose={() => setWithdrawing(false)} />
      )}
      <AdvancementOverrideDialog
        scope={scope}
        picks={picked}
        target={adjusting}
        onClose={() => setAdjusting(null)}
      />
      <RevertOverrideDialog
        scope={scope}
        picks={picked}
        target={reverting}
        onClose={() => setReverting(null)}
      />
    </Card>
  );
}

function WithdrawalDialog({
  tournamentId, divisionId, stageId, scheduleRevision, onClose,
}: {
  tournamentId: string; divisionId: string; stageId: string;
  scheduleRevision: number; onClose: () => void;
}) {
  const formId = useId();
  const [state, action, pending] = useActionState(withdrawAdvancement, INITIAL);
  useEffect(() => {
    if (state.savedAt !== null && state.error === null) onClose();
  }, [state.savedAt, state.error, onClose]);
  return (
    <>
      <form id={formId} action={action}>
        <input type="hidden" name="tournamentId" value={tournamentId} />
        <input type="hidden" name="divisionId" value={divisionId} />
        <input type="hidden" name="stageId" value={stageId} />
        <input type="hidden" name="schedule_revision" value={scheduleRevision} />
      </form>
      <ConfirmDialog variant="sheet" nativeCheckbox open level={1} title="撤回晉級？"
        body="下一階段的名單與抽籤會清空，改完比分後需重新送出。"
        confirmLabel="撤回" cancelLabel="取消" confirmType="submit" form={formId}
        busy={pending} error={state.error} onClose={onClose} />
    </>
  );
}
