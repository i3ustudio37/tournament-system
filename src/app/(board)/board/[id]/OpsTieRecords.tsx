'use client';

import { useContext, useEffect, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Button, Callout, Icon, Input, SegmentedControl, Select } from '@/ds';
import type { OpsView, StageListRow } from '@/lib/board/ops-model';
import { TIE_RESOLUTION_ERRORS } from '@/lib/stages/tie-resolution-records';
import { teamSetKey } from '@/lib/stages/tie-prompt';
import { opsActions, opsScope, type OpsActions } from './OpsActions';
import { BoardActionDialog } from './BoardActionDialog';
import { useOwnChange } from './OwnChanges';
import { BoardLoadFailed, useBoardMutation } from './useBoardMutation';
import boardStyles from './board.module.css';
import styles from './ops.module.css';
import tieStyles from './ops-ties.module.css';

type Advance = NonNullable<OpsView['advancement']>[string];
type Tie = Advance['ties'][number];
type TieMethod = Advance['records'][number]['method'];
type RankTable = OpsView['standings'][string]['tables'][number];
type TieEntry = { tie: Tie; method: TieMethod; order: string[]; note: string; saved: boolean };
type TieDraft = Pick<TieEntry, 'method' | 'order' | 'note'> & { revision: number; rank: number };
type TieEditor = {
  active: string;
  drafts: Record<string, TieDraft>;
  revision: number;
  invalidSelection: boolean;
};
type RefreshGate = { revision: number; closeOnArrival: boolean };

function savedEntries(records: Advance['records'], table: RankTable | undefined): TieEntry[] {
  if (!table?.usedTieKeys?.length) return [];
  const used = new Set(table.usedTieKeys);
  return records.flatMap((record) => {
    if (!used.has(teamSetKey(record.teamIds))) return [];
    const rows = table.rows.filter((row) => record.teamIds.includes(row.teamId));
    if (rows.length !== record.teamIds.length) return [];
    return [{
      tie: { rank: Math.min(...rows.map((row) => row.rank)), teamIds: rows.map((row) => row.teamId), groupNo: record.groupNo },
      method: record.method, order: record.teamIds, note: record.note ?? '', saved: true,
    }];
  });
}

export function OpsTieRecords({ ops, selected, tournamentId, revision, offline, actions = opsActions, groupNo, stageRecords = false, buttonOnly = false, recordsOnly = false }: {
  ops: OpsView; selected: StageListRow; tournamentId: string; revision: number; offline: boolean; actions?: OpsActions; groupNo?: number; stageRecords?: boolean; buttonOnly?: boolean; recordsOnly?: boolean;
}) {
  const state = ops.advancement?.[selected.stageId];
  const [editing, setEditing] = useState<TieEditor | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [conflictRevision, setConflictRevision] = useState<number | null>(null);
  const [deleted, setDeleted] = useState<Advance['records'][number] | null>(null);
  const [saved, setSaved] = useState<RefreshGate | null>(null);
  const [refreshRequested, setRefreshRequested] = useState(false);
  const [refreshing, startRefresh] = useTransition();
  const step = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const loadFailed = useContext(BoardLoadFailed);
  const registerOwn = useOwnChange();
  const router = useRouter();
  const { pending, run: mutate } = useBoardMutation(() => router.refresh());

  const frozen = selected.submitted || state?.step === 'done';
  const standings = ops.standings[selected.stageId];
  const tables = standings?.tables ?? [];
  const tieEnd = standings?.tieEnd ?? null;
  const tableGroups = tables.map(t => t.confirmation?.groupNo ?? t.manual?.groupNo ?? (tables.length === 1 ? 0 : undefined));
  const table = tables[tableGroups.indexOf(groupNo)];
  const ties = state?.ties.filter(t => (t.groupNo ?? 0) === groupNo) ?? [];
  const records = state?.records.filter(r => stageRecords ? r.scope === 'cross_group' || !tableGroups.includes(r.groupNo ?? 0) : r.scope === 'group' && (r.groupNo ?? 0) === groupNo) ?? [];
  const resolved = recordsOnly || stageRecords ? [] : savedEntries(records, table);
  const entries = [...resolved, ...ties.map((tie): TieEntry => ({
    tie, method: tieEnd ?? 'playoff', order: tie.teamIds, note: '', saved: false,
  }))].sort((a, b) => a.tie.rank - b.tie.rank);
  const keyOf = (tie: Tie) => JSON.stringify([selected.stageId, 'group', tie.groupNo || null, teamSetKey(tie.teamIds)]);
  const active = editing?.active;
  const sourceEntry = entries.find(({ tie }) => keyOf(tie) === active);
  const draft = active === undefined ? undefined : editing?.drafts[active];
  const usableDraft = !frozen && !sourceEntry?.saved && sourceEntry?.tie.rank === draft?.rank ? draft : undefined;
  const entry = sourceEntry && (usableDraft ? { ...sourceEntry, ...usableDraft } : sourceEntry);
  const missing = editing !== null && !sourceEntry;
  const invalidated = Boolean(editing?.invalidSelection || (draft && !usableDraft && !sourceEntry?.saved));
  const draftIsStale = usableDraft !== undefined && usableDraft.revision !== revision;
  const busy = pending || refreshing;
  const disabled = offline || loadFailed || busy || saved !== null || frozen;
  const stale = conflictRevision !== null || draftIsStale || invalidated || missing;
  const message = frozen && (editing || error) ? TIE_RESOLUTION_ERRORS.advancement_submitted
    : stale ? TIE_RESOLUTION_ERRORS.stale_revision : error;
  const canOpen = !recordsOnly && !stageRecords && !frozen && (ties.length > 0 || resolved.length > 1);
  const multiple = entries.length > 1;
  const group = table?.group ? `${table.group} 組 ` : '';
  const rankTitle = multiple || !entry ? '名次並列' : `第 ${entry.tie.rank} 名並列`;
  const title = tieEnd === null ? `${group}${rankTitle}` : `${group}${rankTitle} · ${resultLabel(tieEnd)}`;
  const visibleRecords = pending && deleted && !records.some(({ id }) => id === deleted.id) ? [...records, deleted] : records;

  useEffect(() => { step.current?.focus(); }, [active, entry?.saved]);
  useEffect(() => {
    if (active !== undefined || !trigger.current) return;
    if (!trigger.current.isConnected || trigger.current.matches(':disabled')) {
      document.getElementById('ops-rank')?.focus();
    }
    trigger.current = null;
  }, [active]);

  // Keep the view mounted while a refresh removes or freezes the selected tie.
  // Invalid drafts are discarded even if a later payload restores an older tie.
  let nextEditing = editing;
  if (editing && editing.revision !== revision && !loadFailed) {
    const drafts = Object.fromEntries(Object.entries(editing.drafts).filter(([key, value]) =>
      !frozen && entries.some(({ tie, saved }) => !saved && keyOf(tie) === key && tie.rank === value.rank),
    ));
    nextEditing = { ...editing, drafts, revision, invalidSelection: invalidated || missing };
  }

  if (saved && !loadFailed && revision >= saved.revision) {
    setSaved(null);
    if (nextEditing) {
      const next = entries.find((item) => !item.saved) ?? sourceEntry ?? entries.at(-1);
      if (saved.closeOnArrival) nextEditing = null;
      else if (next) nextEditing = { ...nextEditing, active: keyOf(next.tie), invalidSelection: false };
    }
  }

  if (refreshRequested && !refreshing && !loadFailed &&
      (conflictRevision === null || revision > conflictRevision)) {
    setRefreshRequested(false);
    setConflictRevision(null);
    setError(null);
    if (nextEditing) {
      const next = sourceEntry ?? entries.find((item) => !item.saved) ?? entries.at(-1);
      if (next) nextEditing = {
        ...nextEditing,
        active: keyOf(next.tie),
        invalidSelection: false,
        drafts: Object.fromEntries(Object.entries(nextEditing.drafts).map(([key, value]) => [key, { ...value, revision }])),
      };
    }
  }
  if (nextEditing !== editing) setEditing(nextEditing);

  function refresh() {
    startRefresh(() => {
      router.refresh();
      setRefreshRequested(true);
    });
  }
  function close() {
    setEditing(null);
    setConflictRevision(null);
    setError(null);
  }
  function openEditor(element: HTMLElement) {
    const first = entries.find((item) => !item.saved) ?? entries.at(-1);
    if (!first) return;
    trigger.current = element;
    setEditing({ active: keyOf(first.tie), drafts: {}, revision, invalidSelection: false });
    setError(null);
  }
  function run(action: OpsActions['recordTieResolution'], form: FormData, expectedRevision: number, closeOnArrival = false) {
    mutate(async () => {
      setError(null);
      setDeleted(records.find((record) => record.id === form.get('resolutionId')) ?? null);
      const done = registerOwn([], true);
      try {
        const result = await action({ error: null, savedAt: null }, form);
        setError(result.error);
        if (result.code === 'stale_revision') setConflictRevision(expectedRevision);
        if (result.error !== null || result.savedAt === null || result.revision === undefined) return false;
        setSaved({ revision: result.revision, closeOnArrival });
        return true;
      } finally { done(); }
    }, () => {}, () => setError('無法儲存，請稍後再試。'));
  }
  function updateEntry(update: Partial<TieDraft>) {
    if (!editing || !entry || disabled || stale || entry.saved) return;
    const { tie, method, order, note } = entry;
    setEditing({
      ...editing, drafts: { ...editing.drafts, [editing.active]: { method, order, note, revision, rank: tie.rank, ...update } },
    });
  }
  function submit(entry: TieEntry) {
    if (disabled || stale || entry.saved) return;
    const expectedRevision = usableDraft?.revision ?? revision;
    const form = opsScope(tournamentId, selected, expectedRevision);
    form.set('note', entry.note);
    form.set('scope', 'group');
    form.set('groupNo', entry.tie.groupNo ? String(entry.tie.groupNo) : '');
    form.set('method', tieEnd ?? entry.method);
    entry.order.forEach((id) => form.append('order', id));
    run(actions.recordTieResolution, form, expectedRevision, !multiple);
  }
  function remove(resolutionId: string) {
    if (disabled || stale) return;
    const form = opsScope(tournamentId, selected, revision);
    form.set('resolutionId', resolutionId);
    run(actions.deleteTieResolution, form, revision);
  }

  const refreshButton = (stale || saved !== null) && !frozen
    ? <Button type="button" variant="secondary" size="sm" className={message ? undefined : tieStyles.refresh} disabled={busy} onClick={refresh}>重新整理</Button> : null;
  const feedback = message ? (
    <Callout className={`${boardStyles.tieCallout} ${tieStyles.callout}`} tone={refreshButton ? 'warning' : 'danger'} role="alert" body={message} action={refreshButton} />
  ) : refreshButton;
  return <>
    {canOpen && <Button variant="secondary" size="sm" disabled={offline || loadFailed || busy || saved !== null} onClick={(event) => openEditor(event.currentTarget)}>名次並列</Button>}
    {!buttonOnly && visibleRecords.map(record => <div key={record.id} className={styles.record}>
      <span>{record.method === 'lot' ? '抽籤' : '加賽'}：{record.teamIds.map(id => state?.names[id]).join(' → ')}{record.note && `（${record.note}）`}</span>
      {!frozen && <Button variant="secondary" size="sm" loading={pending && deleted?.id === record.id} disabled={disabled || stale} onClick={() => remove(record.id)}>刪除</Button>}
    </div>)}
    {!editing && feedback}
    {editing && <BoardActionDialog open title={title} pending={busy} compactClose footerCompact closeLabel="關閉" onClose={close} className={multiple ? tieStyles.multiDialog : undefined} footer={<>
      <Button type="button" variant="secondary" disabled={busy} onClick={close}>{multiple ? '關閉' : '取消'}</Button>
      {!multiple && entry && <Button type="submit" form={tieFormId(entry.tie)} variant="primary" loading={pending} disabled={disabled || stale || entry.saved}>確定</Button>}
    </>}>
      <div className={multiple ? tieStyles.workspace : undefined}>
        {multiple && <nav className={tieStyles.steps} aria-label="並列名次">
          <div className={tieStyles.progress} role="status">已處理 <b>{entries.filter((entry) => entry.saved).length}/{entries.length}</b></div>
          {entries.map(({ tie, saved }) => {
            const key = keyOf(tie);
            return <button key={key} type="button" ref={key === active ? step : undefined}
              aria-current={key === active ? 'step' : undefined}
              className={tieStyles.step} disabled={busy}
              onClick={() => { setEditing({ ...editing, active: key, invalidSelection: false }); setError(null); }}>
              <span className={tieStyles.mark} data-saved={saved} aria-hidden="true">{saved && <Icon name="check" size={14} strokeWidth={2.5} />}</span>
              <span>第 {tie.rank}–{tie.rank + tie.teamIds.length - 1} 名</span>
              {saved && <span className={styles.srOnly}>已處理</span>}
            </button>;
          })}
        </nav>}
        <div className={multiple ? tieStyles.editor : undefined}>
          {entry && state && <TieForm entry={entry} names={state.names} rows={table?.rows ?? []} chooseMethod={tieEnd === null}
            multiple={multiple} pending={pending} disabled={disabled || stale || entry.saved}
            onChange={updateEntry} onSubmit={() => submit(entry)} />}
          {feedback}
        </div>
      </div>
    </BoardActionDialog>}
  </>;
}

const tieFormId = (tie: Tie) => `tie-${tie.teamIds.join('-')}`;
const methods = [{ value: 'playoff', label: '加賽' }, { value: 'lot', label: '抽籤' }] as const;
const resultLabel = (method: TieMethod) => method === 'lot' ? '抽籤結果' : '加賽結果';

function TieForm({ entry, names, rows, chooseMethod, multiple, pending, disabled, onChange, onSubmit }: {
  entry: TieEntry; names: Advance['names']; rows: RankTable['rows']; multiple: boolean; pending: boolean; disabled: boolean;
  chooseMethod: boolean;
  onChange: (update: Partial<TieEntry>) => void; onSubmit: () => void;
}) {
  const { tie, method, order, note } = entry;
  const options = tie.teamIds.map((id) => ({ value: id, label: names[id] }));
  return <form id={tieFormId(tie)} className={tieStyles.form} onSubmit={(event) => {
    event.preventDefault();
    if (!disabled) onSubmit();
  }}>
    <ul className={`${styles.ql} ${tieStyles.teams}`}>{tie.teamIds.map((id) => {
      const row = rows.find((row) => row.teamId === id);
      return <li key={id}><b>{tie.rank}</b><span>{names[id]}</span>
        {row && <small>{row.won}-{row.lost}・{row.pointsDiff > 0 ? '+' : ''}{row.pointsDiff}</small>}</li>;
    })}</ul>
    {chooseMethod && <>
      <SegmentedControl className={tieStyles.methods} role="group" aria-label="並列紀錄方式" size="sm" tone="ink" staticIndicator
        disabled={disabled} value={method} options={[...methods]}
        onChange={(value) => onChange({ method: value === 'lot' ? 'lot' : 'playoff' })} />
      <h4 className={tieStyles.result}>{resultLabel(method)}</h4>
    </>}
    <fieldset disabled={disabled} className={tieStyles.ranks}>{order.map((id, index) => (
      <label key={index} className={tieStyles.rank}><span>第 {tie.rank + index} 名</span>
        <Select name="order" disabled={disabled} options={options} value={id}
          onChange={(event) => onChange({ order: order.map((value, i) => i === index ? event.target.value : value === event.target.value ? id : value) })} /></label>
    ))}</fieldset>
    <label className={tieStyles.note}>備註（選填，最多 200 字）
      <Input name="note" value={note} disabled={disabled} maxLength={200} onChange={(event) => onChange({ note: event.target.value })} />
    </label>
    {multiple && <Button type="submit" className={tieStyles.submit} variant="primary" disabled={disabled} loading={pending}>確定</Button>}
  </form>;
}
export type { Advance };
