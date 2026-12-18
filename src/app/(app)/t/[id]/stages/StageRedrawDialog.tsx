'use client';

import { useActionState, useId, useState, type FormEvent } from 'react';
import { Button } from '@/ds';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import {
  buildAfterScheduleRedrawConfirm,
  buildClearDrawConfirm,
  buildSetupRedrawConfirm,
} from '@/lib/confirm-impact';
import type { DrawSnapshot } from '@/lib/engine';
import type { StageWriteState } from './actions';
import { clearStageDraw, drawStageAtSetup, redrawStage } from './actions';
import { FormError } from '../../../FormError';
import { groupLabel, groupLetter } from '@/lib/stages/labels';
import type { StageFormat } from '@/lib/engine';
import { STAGE_DRAW_STALE_MESSAGE, type StageDrawState } from '@/lib/stages/setup-draw';
import { pairSwissFirstRound } from '@/lib/engine/swiss';
import type { StageRecord } from '@/lib/stages/types';
import styles from './StageRedrawDialog.module.css';

export interface StageRedrawAuditEntry {
  id: string;
  stageName: string;
  actor: string | null;
  reason: string;
  previousVersion: number | null;
  nextVersion: number | null;
  createdAt: string;
}

export interface StageRedrawAffectedStage {
  stageOrder: number;
  name: string;
  matchCount: number;
}

export interface StageRedrawData {
  stageId: string;
  stageOrder: number;
  format: StageFormat;
  entrantCount: number;
  drawVersion: number;
  snapshot: DrawSnapshot;
  teams: readonly { id: string; name: string }[];
  affectedStages: readonly StageRedrawAffectedStage[];
  affectedMatchCount: number;
  lockedMatchCount?: number;
  blockedMatchCount: number;
  audits: readonly StageRedrawAuditEntry[];
}

/**
 * Before-schedule mode (#16): draw, redraw and cancel the first stage's draw on
 * the stage page. No reason is asked: the database composes the audit text.
 * There may be no usable snapshot yet (never drawn) or any more (stale roster).
 */
export interface StageSetupDrawData extends Omit<StageRedrawData, 'drawVersion' | 'snapshot'> {
  drawVersion: number | null;
  snapshot: DrawSnapshot | null;
  beforeSchedule: { drawState: StageDrawState };
}

/** What a successful write did, so the page can say it. */
export type StageDrawEvent = 'draw' | 'redraw' | 'clear';

export interface StageDrawGuard {
  disabledReason?: string;
  canOpen: () => boolean;
  begin: () => boolean;
  finish: (succeeded: boolean) => void;
}

export function canConfirmStageRedraw({
  reason,
  acknowledged,
  blockedMatchCount,
  pending,
  published,
}: {
  reason: string;
  acknowledged: boolean;
  blockedMatchCount: number;
  pending: boolean;
  published: boolean;
}): boolean {
  const length = reason.trim().length;
  return length >= 1
    && length <= 200
    && acknowledged
    && blockedMatchCount === 0
    && !pending
    && !published;
}

export function redrawVersionLabels(drawVersion: number): { current: string; next: string } {
  return {
    current: `第 ${drawVersion} 次抽籤`,
    next: `第 ${drawVersion + 1} 次抽籤`,
  };
}

export function StageRedrawConfirmButton({
  formId,
  reason,
  acknowledged,
  blockedMatchCount,
  pending,
  published,
}: {
  formId: string;
  reason: string;
  acknowledged: boolean;
  blockedMatchCount: number;
  pending: boolean;
  published: boolean;
}) {
  return (
    <Button
      type="submit"
      form={formId}
      variant="danger"
      loading={pending}
      disabled={!canConfirmStageRedraw({
        reason,
        acknowledged,
        blockedMatchCount,
        pending,
        published,
      })}
    >
      重新抽籤
    </Button>
  );
}

export function drawSummary(
  snapshot: DrawSnapshot,
  teams: readonly { id: string; name: string }[],
  labelGroup: (localGroupNo: number) => string = groupLabel,
) {
  const names = new Map(teams.map((team) => [team.id, team.name]));
  const teamName = (id: string) => names.get(id) ?? '名單中的隊伍';

  if (snapshot.kind === 'groups') {
    return {
      settings: [
        ['分組方式', snapshot.method === 'seed' ? '依種子分組（蛇形）' : '隨機'],
        ['同單位隊伍', snapshot.sameUnit === 'separate' ? '盡量不同組' : '可同組'],
        ['輪空', '抽籤決定'],
      ] as const,
      groups: snapshot.groups.map((group, index) => ({
        label: `${labelGroup(index + 1)} 組`,
        names: group.map(teamName).join('、'),
      })),
    };
  }

  if (snapshot.kind === 'group_double_elim') {
    return {
      settings: [
        ['分組方式', snapshot.method === 'seed' ? '依種子分組（蛇形）' : '隨機'],
        ['同單位隊伍', snapshot.sameUnit === 'separate' ? '盡量不同組' : '可同組'],
        ['組內籤位', '依種子位置安排；輪空由高種子取得'],
      ] as const,
      groups: snapshot.bracketOrders.map((order, index) => ({
        label: `${labelGroup(index + 1)} 組`,
        names: order.map(teamName).join('、'),
      })),
    };
  }

  if (snapshot.kind === 'swiss') {
    return {
      settings: [['抽籤順序', '種子隊按種子序入位，其餘隊伍隨機抽籤']] as const,
      groups: pairSwissFirstRound(snapshot.order).flatMap(({ a, b }, index) => {
        if (a.kind !== 'team') return [];
        return b.kind === 'team'
          ? [{ label: `第 ${index + 1} 場`, names: `${teamName(a.teamId)} vs ${teamName(b.teamId)}` }]
          : [{ label: '輪空', names: teamName(a.teamId) }];
      }),
    };
  }

  return {
    settings: [
      ['抽籤順序', '依種子位置安排；未設種子的隊伍抽籤入位'],
      ['輪空', '依標準種子位置決定'],
    ] as const,
    groups: snapshot.order.map((teamId, index) => ({
      label: `籤位 ${index + 1}`,
      names: teamName(teamId),
    })),
  };
}

function formatAuditTime(value: string): string {
  return new Intl.DateTimeFormat('zh-TW', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Taipei',
  }).format(new Date(value));
}

const INITIAL: StageWriteState = { error: null, savedAt: null };

export function StageRedrawDialog({
  tournamentId,
  divisionId,
  stageName,
  data,
  stages,
  published,
  onSuccess,
  guard,
}: {
  tournamentId: string;
  divisionId: string;
  stageName: string;
  data: StageRedrawData | StageSetupDrawData;
  stages: readonly StageRecord[];
  published: boolean;
  onSuccess: (event: StageDrawEvent) => void;
  guard?: StageDrawGuard;
}) {
  const setup = 'beforeSchedule' in data ? data.beforeSchedule : undefined;
  const [open, setOpen] = useState(false);
  const [clearOpen, setClearOpen] = useState(false);
  const [showActionError, setShowActionError] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const disabledReason = guard?.disabledReason;
  const disabled = published || disabledReason !== undefined;
  if (guard && disabled && !submitting) {
    if (open) setOpen(false);
    if (clearOpen) setClearOpen(false);
  }
  const formId = `stage-redraw-${useId().replaceAll(':', '')}`;
  async function submitDraw(
    formData: FormData,
    write: (data: FormData) => Promise<StageWriteState>,
    event: StageDrawEvent,
    close: () => void,
  ): Promise<StageWriteState> {
    let succeeded = false;
    try {
      const result = await write(formData);
      succeeded = result.error === null;
      if (event !== 'clear') setShowActionError(true);
      if (succeeded) {
        close();
        onSuccess(event);
      }
      return result;
    } finally {
      if (guard) {
        guard.finish(succeeded);
        setSubmitting(false);
      }
    }
  }

  const [state, action, pending] = useActionState(
    (_previous: StageWriteState, formData: FormData) => submitDraw(
      formData, setup === undefined ? redrawStage : drawStageAtSetup,
      setup?.drawState === 'none' ? 'draw' : 'redraw', () => setOpen(false),
    ),
    INITIAL,
  );
  const [clearState, clearAction, clearPending] = useActionState(
    (_previous: StageWriteState, formData: FormData) => submitDraw(
      formData, clearStageDraw, 'clear', () => setClearOpen(false),
    ),
    INITIAL,
  );
  function handleSubmit(event: FormEvent<HTMLFormElement>, showError = true) {
    if (disabled || (guard !== undefined && !guard.begin())) {
      event.preventDefault();
      return;
    }
    if (guard) setSubmitting(true);
    if (showError) setShowActionError(true);
  }
  const summary = data.snapshot === null
    ? null
    : drawSummary(
      data.snapshot,
      data.teams,
      (localGroupNo) => groupLetter(stages, data.stageId, localGroupNo),
    );
  const currentSummary = summary ?? { settings: [], groups: [] };
  const versions = redrawVersionLabels(data.drawVersion ?? 0);
  const openDialog = () => {
    if (disabled || (guard && !guard.canOpen())) return;
    setShowActionError(false);
    setOpen(true);
  };
  const closeDialog = () => {
    if (pending) return;
    setOpen(false);
  };

  const historySection = (
    <section className={styles.history} aria-labelledby={`${formId}-history`}>
      <h3 id={`${formId}-history`}>
        抽籤紀錄 <span>只有主辦看得到</span>
      </h3>
      {data.audits.length === 0 ? (
        <p>尚無抽籤紀錄。</p>
      ) : (
        <div className={styles.tableWrap}>
          <table>
            <thead>
              <tr><th>次數</th><th>時間</th><th>操作者</th><th>原因</th></tr>
            </thead>
            <tbody>
              {data.audits.map((audit) => (
                <tr key={audit.id}>
                  <td>{audit.nextVersion === null ? '—' : `第 ${audit.nextVersion} 次`}</td>
                  <td>{formatAuditTime(audit.createdAt)}</td>
                  <td>{audit.actor === null ? '已刪除的帳號' : '主辦帳號'}</td>
                  <td>{audit.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );

  const affectedLabels = data.affectedStages.map((stage) =>
    `階段 ${stage.stageOrder}「${stage.name}」${stage.matchCount} 場`,
  );
  const hiddenFields = (
    <>
      <input type="hidden" name="tournamentId" value={tournamentId} />
      <input type="hidden" name="divisionId" value={divisionId} />
      <input type="hidden" name="stageId" value={data.stageId} />
    </>
  );

  if (setup !== undefined) {
    const drawn = setup.drawState !== 'none';
    const setupRedrawSpec = buildSetupRedrawConfirm({
      stageName,
      currentVersionLabel: versions.current,
      stale: setup.drawState === 'stale',
      staleMessage: STAGE_DRAW_STALE_MESSAGE,
    });
    const clearSpec = buildClearDrawConfirm({ stageName });

    return (
      <>
        <div className={styles.trigger}>
          {!drawn ? (
            <form action={action} onSubmit={handleSubmit}>
              {hiddenFields}
              <Button type="submit" variant="primary" size="sm" iconLeft="shuffle" loading={pending} disabled={disabled}>
                抽籤
              </Button>
            </form>
          ) : (
            <>
              <Button type="button" variant="secondary" size="sm" iconLeft="shuffle" onClick={openDialog} disabled={disabled}>
                重新抽籤
              </Button>
              <Button type="button" variant="ghost" size="sm" iconLeft="x" onClick={() => { if (!guard || guard.canOpen()) setClearOpen(true); }} disabled={disabled}>
                取消抽籤
              </Button>
            </>
          )}
          {published ? <p role="status">已發布，請先取消比賽</p> : disabledReason && <p role="status">{disabledReason}</p>}
          {!drawn && showActionError && <FormError message={state.error} />}
        </div>

        {drawn && (
          <>
            <form id={formId} action={action} className={styles.form} onSubmit={handleSubmit}>
              {hiddenFields}
            </form>
            <ConfirmDialog
              variant="sheet" nativeCheckbox
              open={open}
              level={1}
              title={setupRedrawSpec.title}
              impacts={setupRedrawSpec.impacts}
              confirmType="submit"
              form={formId}
              confirmLabel={setupRedrawSpec.confirmLabel}
              danger
              busy={pending}
              confirmDisabled={disabled}
              error={showActionError ? state.error : null}
              onClose={closeDialog}
            >
              {setup.drawState !== 'stale' && (
                <section className={styles.summaryGrid} aria-label="目前抽籤">
                  <div className={styles.currentDraw}>
                    <h3>{data.format === 'swiss' ? '首輪對戰' : '目前分組'} · {versions.current}</h3>
                    {currentSummary.groups.map((group) => (
                      <div className={styles.drawRow} key={group.label}>
                        <strong>{group.label}</strong>
                        <span>{group.names || '目前沒有隊伍'}</span>
                      </div>
                    ))}
                  </div>
                  <div className={styles.settings}>
                    <h3>沿用目前設定</h3>
                    <dl>
                      {currentSummary.settings.map(([label, value]) => (
                        <div key={label}>
                          <dt>{label}</dt>
                          <dd>{value}</dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                </section>
              )}
              {published && <p className={styles.blockedText}>已發布，請先取消比賽。</p>}
              {historySection}
            </ConfirmDialog>

            <form id={`${formId}-clear`} action={clearAction} className={styles.form} onSubmit={(event) => handleSubmit(event, false)}>
              {hiddenFields}
            </form>
            <ConfirmDialog
              variant="sheet" nativeCheckbox
              open={clearOpen}
              level={1}
              title={clearSpec.title}
              body={clearSpec.body}
              impacts={clearSpec.impacts}
              cancelLabel="返回"
              confirmType="submit"
              form={`${formId}-clear`}
              confirmLabel={clearSpec.confirmLabel}
              danger
              busy={clearPending}
              confirmDisabled={disabled}
              error={clearState.error}
              onClose={() => { if (!clearPending) setClearOpen(false); }}
            />
          </>
        )}
      </>
    );
  }

  const afterSpec = buildAfterScheduleRedrawConfirm({
    stageName,
    affectedLabels,
    affectedMatchCount: data.affectedMatchCount,
    lockedMatchCount: data.lockedMatchCount,
    blockedMatchCount: data.blockedMatchCount,
    nextVersionLabel: versions.next,
  });

  return (
    <>
      <div className={styles.trigger}>
        <Button type="button" variant="secondary" size="sm" iconLeft="shuffle" onClick={openDialog} disabled={disabled}>
          重新抽籤
        </Button>
        {published ? <p role="status">已發布，請先取消比賽</p> : disabledReason && <p role="status">{disabledReason}</p>}
      </div>

      <form
        id={formId}
        action={action}
        className={styles.form}
        onSubmit={handleSubmit}
      >
        {hiddenFields}
      </form>
      <ConfirmDialog
        variant="sheet" nativeCheckbox
        open={open}
        level={3}
        title={afterSpec.title}
        impacts={afterSpec.impacts}
        checkLabel={afterSpec.checkLabel}
        confirmType="submit"
        form={formId}
        reasonName="reason"
        confirmLabel={afterSpec.confirmLabel}
        danger
        busy={pending}
        confirmDisabled={data.blockedMatchCount > 0 || disabled}
        error={showActionError ? state.error : null}
        onClose={closeDialog}
      >
        <section className={styles.summaryGrid} aria-label="目前抽籤">
          <div className={styles.currentDraw}>
            <h3>{data.format === 'swiss' ? '首輪對戰' : '目前分組'} · {versions.current}</h3>
            {currentSummary.groups.map((group) => (
              <div className={styles.drawRow} key={group.label}>
                <strong>{group.label}</strong>
                <span>{group.names || '目前沒有隊伍'}</span>
              </div>
            ))}
          </div>
          <div className={styles.settings}>
            <h3>沿用目前設定</h3>
            <dl>
              {currentSummary.settings.map(([label, value]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
            {data.format === 'round_robin' && (
              <p>要修改設定，請先用「編輯」修改賽制。</p>
            )}
          </div>
        </section>

        {(data.blockedMatchCount > 0 || published) && (
          <div className={styles.blockedNotice} role="alert">
            {data.blockedMatchCount > 0 && (
              <p>受影響階段有 {data.blockedMatchCount.toLocaleString('zh-TW')} 場已有比分、進行中或已結束，無法重新抽籤。</p>
            )}
            {published && <p>已發布，請先取消比賽。</p>}
          </div>
        )}

        {historySection}
      </ConfirmDialog>
    </>
  );
}
