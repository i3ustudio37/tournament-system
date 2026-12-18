'use client';

/**
 * Records the finishing order of a tie.
 *
 * A tie that outlasted every tiebreaker and decides advancement (or the last
 * stage's placing) is settled off the schedule and the organizer writes down
 * the finishing order here. New rules specify the method, and the panel
 * defaults to `playoff` for legacy rules. The record only ever
 * orders exactly that set of teams; if a score correction changes the tie,
 * the record stops applying and is listed as unused, to be deleted.
 *
 * Writes are frozen once advancement out of the stage has been submitted;
 * the RPC refuses regardless.
 */

import { useActionState, useState } from 'react';
import { Badge, Button, Icon } from '@/ds';

import { teamSetKey } from '@/lib/stages/tie-prompt';
import { TIE_RESOLUTION_ERRORS } from '@/lib/stages/tie-resolution-records';
import { Callout } from '@/components/Callout';
import {
  deleteTieResolution,
  recordTieResolution,
  type TieResolutionState,
} from './tie-actions';
import styles from './standings.module.css';

const INITIAL: TieResolutionState = { error: null, savedAt: null };

export interface TiePanelTie {
  rank: number;
  teams: { teamId: string; name: string }[];
}

export interface TiePanelRecord {
  id: string;
  names: string[];
  method: 'playoff' | 'lot';
  note: string | null;
  used: boolean;
}

interface Scope {
  tournamentId: string;
  divisionId: string;
  stageId: string;
  groupNo: number | null;
}

function ScopeFields({ scope, revision }: { scope: Scope; revision: number }) {
  return (
    <>
      <input type="hidden" name="tournamentId" value={scope.tournamentId} />
      <input type="hidden" name="divisionId" value={scope.divisionId} />
      <input type="hidden" name="stageId" value={scope.stageId} />
      <input type="hidden" name="groupNo" value={scope.groupNo ?? ''} />
      <input type="hidden" name="scope" value="group" />
      <input type="hidden" name="schedule_revision" value={revision} />
    </>
  );
}

function RecordForm({ scope, tie, revision, method }: {
  scope: Scope; tie: TiePanelTie; revision: number; method: TiePanelRecord['method'];
}) {
  const [state, action, pending] = useActionState(recordTieResolution, INITIAL);
  const [openedAt, setOpenedAt] = useState<number | null>(null);
  const [order, setOrder] = useState(tie.teams.map((team) => team.teamId));
  const distinct = new Set(order).size === order.length;
  const label = tie.teams.map((team) => team.name).join('、');
  const result = method === 'lot' ? '抽籤結果' : '加賽結果';

  if (openedAt === null) {
    return (
      <div className={styles.tieRow}>
        <span>第 {tie.rank} 名並列：{label}</span>
        <Button type="button" variant="secondary" size="sm" onClick={() => setOpenedAt(revision)}>
          記錄{result}
        </Button>
      </div>
    );
  }

  return (
    <form action={action} className={styles.tieForm} aria-label={`記錄第 ${tie.rank} 名並列的${result}`}>
      <ScopeFields scope={scope} revision={openedAt} />
      <input type="hidden" name="method" value={method} />
      <p className={styles.note}>第 {tie.rank} 名並列：{label}</p>
      <ol className={styles.tieOrder}>
        {order.map((teamId, index) => (
          <li key={index}>
            <label>
              <span>第 {tie.rank + index} 名</span>
              <select
                name="order"
                value={teamId}
                onChange={(event) => {
                  const next = [...order];
                  next[index] = event.target.value;
                  setOrder(next);
                }}
              >
                {tie.teams.map((team) => (
                  <option key={team.teamId} value={team.teamId}>{team.name}</option>
                ))}
              </select>
            </label>
          </li>
        ))}
      </ol>
      <label className={styles.tieNote}>
        <span>備註（選填，最多 200 字）</span>
        <input type="text" name="note" maxLength={200} placeholder={method === 'playoff' ? '例如：加賽 13：9' : undefined} />
      </label>
      {!distinct && <p className={styles.fieldError} role="alert">每個名次請選一支不同的隊伍。</p>}
      {state.error && <p className={styles.fieldError} role="alert">{state.error}</p>}
      <div className={styles.tieActions}>
        <Button type="button" variant="ghost" size="sm" onClick={() => setOpenedAt(null)}>取消</Button>
        <Button type="submit" variant="primary" size="sm" disabled={pending || !distinct}>
          {pending ? '儲存中…' : `儲存${result}`}
        </Button>
      </div>
    </form>
  );
}

function DeleteForm({ scope, record, revision, end }: {
  scope: Scope; record: TiePanelRecord; revision: number; end: TiePanelRecord['method'] | null;
}) {
  const [state, action, pending] = useActionState(deleteTieResolution, INITIAL);
  return (
    <form action={action} className={styles.tieRow}>
      <ScopeFields scope={scope} revision={revision} />
      <input type="hidden" name="resolutionId" value={record.id} />
      <span>
        <Badge tone="neutral" variant="outline" size="sm">{record.method === 'playoff' ? '加賽' : '抽籤'}</Badge>{' '}
        {record.names.join(' → ')}
        {record.note && <span className={styles.note}>（{record.note}）</span>}
        {!record.used && <span className={styles.note}>
          {end === 'lot'
            ? '：這筆抽籤結果目前沒有用到（並列的隊伍已經不同），可以刪除。'
            : '：這筆加賽結果目前沒有用到（並列的隊伍已經不同），可以刪除。'}
        </span>}
      </span>
      <Button type="submit" variant="ghost" size="sm" disabled={pending}>
        <Icon name="trash" size={14} /> 刪除
      </Button>
      {state.error && <p className={styles.fieldError} role="alert">{state.error}</p>}
    </form>
  );
}

export function TieResolutionPanel({
  scope,
  ties,
  records,
  frozen,
  revision,
  end = null,
}: {
  scope: Scope;
  ties: TiePanelTie[];
  records: TiePanelRecord[];
  /** Advancement out of this stage was submitted: show, do not offer writes. */
  frozen: boolean;
  revision: number | null;
  end?: TiePanelRecord['method'] | null;
}) {
  if (ties.length === 0 && records.length === 0) return null;
  const title = end === 'lot' ? '抽籤結果' : '加賽結果';
  return (
    <section className={`${styles.tiePanel} no-print`} aria-label={title}>
      <h5 className={styles.blockTitle}>{title}</h5>
      {frozen ? (
        <Callout tone="info" title="晉級已送出" body={end === 'lot'
          ? '晉級送出後無法再新增或刪除抽籤結果。'
          : '晉級送出後無法再新增或刪除加賽結果。'} />
      ) : revision === null ? (
        <Callout tone="info" title={TIE_RESOLUTION_ERRORS.stale_revision} />
      ) : (
        ties.map((tie) => <RecordForm key={`${tie.rank}:${teamSetKey(tie.teams.map((team) => team.teamId))}`} scope={scope} tie={tie} revision={revision} method={end ?? 'playoff'} />)
      )}
      {records.map((record) =>
        frozen || revision === null ? (
          <p key={record.id} className={styles.note}>
            {record.method === 'playoff' ? '加賽' : '抽籤'}：{record.names.join(' → ')}
            {record.note ? `（${record.note}）` : ''}
          </p>
        ) : (
          <DeleteForm key={record.id} scope={scope} record={record} revision={revision} end={end} />
        ),
      )}
    </section>
  );
}
