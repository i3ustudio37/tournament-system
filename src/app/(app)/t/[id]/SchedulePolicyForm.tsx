'use client';

/**
 * 共用場地排法（#44）：輪流／一組先打完，以及「空場往前補」。
 *
 * 兩個值存在 `tournaments` 兩欄，用獨立的 `updateSchedulePolicy` 儲存（不併進基
 * 本資料：發布後這兩欄被 trigger 鎖住，名稱、地點仍要能改）。表單在上次成功儲存
 * 時重掛，畫面值永遠是伺服器剛回來的那一份。
 */

import { useActionState, useState } from 'react';
import { Callout, Button, Icon } from '@/ds';

import type { CourtSharing, CourtSharingMode } from '@/lib/engine/types';

import { updateSchedulePolicy } from './actions';
import type { FormState } from './actions';
import feedback from '../../feedback.module.css';
import styles from './ResourceLayout.module.css';
import panelStyles from './GeneratePanel.module.css';
import { SharingSequence } from './schedule-step/ScheduleOrder';

const INITIAL_STATE: FormState = { error: null, savedAt: null };

export function SchedulePolicyForm({
  tournamentId,
  policy,
  sharesCourts,
  isPublished,
}: {
  tournamentId: string;
  policy: CourtSharing;
  /** 至少兩個組別有共用的場地。沒有時設定不影響賽程。 */
  sharesCourts: boolean;
  isPublished: boolean;
}) {
  const [state, formAction, pending] = useActionState(updateSchedulePolicy, INITIAL_STATE);

  return (
    <SchedulePolicyFields key={state.savedAt ?? 0} tournamentId={tournamentId} policy={policy}
      sharesCourts={sharesCourts} isPublished={isPublished} state={state} formAction={formAction} pending={pending} />
  );
}

function SchedulePolicyFields({
  tournamentId,
  policy,
  sharesCourts,
  isPublished,
  state,
  formAction,
  pending,
}: {
  tournamentId: string;
  policy: CourtSharing;
  sharesCourts: boolean;
  isPublished: boolean;
  state: FormState;
  formAction: (formData: FormData) => void;
  pending: boolean;
}) {
  const [mode, setMode] = useState<CourtSharingMode>(policy.mode);
  const [fillIdleCourts, setFillIdleCourts] = useState(policy.fillIdleCourts);
  const fillDisabled = isPublished || mode === 'sequential';
  const changed = mode !== policy.mode || fillIdleCourts !== policy.fillIdleCourts;

  return (
    <form action={formAction} aria-labelledby="schedule-policy-title">
      <input type="hidden" name="id" value={tournamentId} />
      <input type="hidden" name="courtSharing" value={mode} />
      <input type="hidden" name="fillIdleCourts" value={String(fillIdleCourts)} />

      <header className={panelStyles.cardHeading}><h3 id="schedule-policy-title">共用場地排法</h3></header>
      <div className={panelStyles.policyBody}>
        {!sharesCourts && <p>目前沒有共用場地，這個設定不影響賽程。</p>}

        <fieldset className={panelStyles.policyFields} disabled={isPublished}>
          <legend className="sr-only">排法</legend>
          <label>
            <input type="radio" name="courtSharingChoice" value="alternate" checked={mode === 'alternate'}
              onChange={() => setMode('alternate')} />
            <span>
              輪流
              <small className="sr-only">兩組同時能開打時，打比較少輪的組別先；場地夠就同時打。多數情況總時間相同，少數情況會比較晚結束；產生前可在試排看到結果。</small>
            </span>
            <SharingSequence mode="alternate" selected={mode === 'alternate'} />
          </label>
          <label>
            <input type="radio" name="courtSharingChoice" value="sequential" checked={mode === 'sequential'}
              onChange={() => setMode('sequential')} />
            <span>
              一組先打完
              <small className="sr-only">排在前面的組別先打，場地有空才排下一個組別。</small>
            </span>
            <SharingSequence mode="sequential" selected={mode === 'sequential'} />
          </label>
        </fieldset>

        <fieldset className={`${panelStyles.policyFields} ${panelStyles.policyFill}`} disabled={fillDisabled}>
          <legend className="sr-only">空場往前補</legend>
          <label data-disabled={fillDisabled}>
            <input type="checkbox" name="fillIdleCourtsChoice" checked={mode === 'sequential' ? true : fillIdleCourts}
              onChange={(event) => setFillIdleCourts(event.target.checked)} />
            <span>
              空場往前補
              <small className="sr-only">
                {mode === 'sequential'
                  ? '這個排法本來就會補空場。'
                  : '有空場就讓下一輪的比賽先補上（同一輪可能分兩批開打）。取消勾選：每一輪盡量同時開打，可能留下空場。'}
              </small>
            </span>
          </label>
        </fieldset>

        {state.error && <Callout tone="danger" title="無法儲存共用場地排法" body={state.error} />}
        {state.savedAt !== null && <Callout tone="info" title="已儲存共用場地排法"
          body="已排好的賽程不會自動改變；要套用請到產生賽程頁重新產生。" />}

        {!isPublished && <div className={panelStyles.policyActions}>
          <Button type="submit" variant="secondary" size="sm" iconLeft="save" loading={pending} disabled={!changed && !pending}>
            {pending ? '儲存中' : '儲存排法'}
          </Button>
          <span role="status" aria-live="polite">
            {state.savedAt !== null && <span className={`${styles.formSaved} ${feedback.saved}`}><Icon name="check" size={16} /> 已儲存</span>}
          </span>
        </div>}
      </div>
    </form>
  );
}
