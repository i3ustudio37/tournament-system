'use client';

import { useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/ds';
import { SwissRankHeading } from '@/components/SwissRankHeading';
import { swissRankColumns } from '@participant/model/rankColumns';
import { useBoardPortrait } from './charts/useBoardPortrait';
import type { StandingsView } from '@/lib/board/ops-model';
import { setGroupManualRanking, clearGroupManualRanking } from './manual-ranking-actions';
import { useOwnChange } from './OwnChanges';
import { useBoardMutation } from './useBoardMutation';
import styles from './ops.module.css';
import feedback from './board.module.css';

type RankTable = StandingsView['tables'][number];
type ManualScope = { tournamentId: string; stageId: string; revision: number; offline: boolean };
function RankGroup({ standings, table, confirmation, records, scope }: { standings: StandingsView; table: RankTable; confirmation?: ReactNode; records?: ReactNode; scope?: ManualScope }) {
  const [clearing, setClearing] = useState(false);
  const [order, setOrder] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();
  const { pending, run } = useBoardMutation(() => router.refresh());
  const registerOwn = useOwnChange();
  const manual = table.manual;
  const editable = Boolean(scope && manual?.complete && !manual.submitted);
  const disabled = scope?.offline || pending;
  const wide = !useBoardPortrait();
  const swiss = standings.swissCriteria && swissRankColumns(table.rows, standings.swissCriteria, wide);
  const rows = order ? order.flatMap(id => table.rows.filter(row => row.teamId === id)) : table.rows;
  function move(index: number, direction: number) {
    if (!order) return;
    const next = [...order];
    [next[index], next[index + direction]] = [next[index + direction], next[index]];
    setOrder(next);
  }
  function save(clear: boolean) {
    if (!scope || !manual || !editable || disabled) return;
    run(async () => {
      setClearing(clear);
      const done = registerOwn([], true);
      try {
        const form = new FormData();
        form.set('tournamentId', scope.tournamentId); form.set('stageId', scope.stageId);
        form.set('schedule_revision', String(scope.revision)); form.set('groupNo', String(manual.groupNo));
        order?.forEach(id => form.append('teamId', id));
        const result = await (clear ? clearGroupManualRanking : setGroupManualRanking)(null, form);
        setError(result.error);
        if (result.error !== null) router.refresh();
        return result.error === null;
      } finally { done(); }
    }, () => setOrder(null), () => setError('無法儲存，請稍後再試。'));
  }
  const rankingTable = <table className={styles.rk} data-swiss-rank={Boolean(swiss) || undefined}><thead><tr><th>名次</th><th>隊名</th>{swiss ? swiss.columns.map(column =>
      <th className={styles.n} key={column.label} aria-label={column.accessibleLabel} style={{ minWidth: column.width }}>{column.label}</th>
    ) : standings.kind !== 'placements' && <><th className={styles.n}>{standings.allowDraws ? '勝負和' : '勝負'}</th>{standings.showPoints && <th className={styles.n}>積分</th>}<th className={styles.n}>得失分</th></>}{order && <th className={styles.moveCell} />}</tr></thead>
      <tbody>{rows.map((row, index) => <tr key={row.teamId} className={`${table.advanceCount !== null && index < table.advanceCount ? styles.in : ''} ${table.advanceCount !== null && index + 1 === table.advanceCount ? styles.ln : ''}`}>
        <td className={styles.rk1}>{order ? index + 1 : row.rank}</td><td className={styles.tm}>{row.name}{!order && row.tied && <span className={styles.tie}>並列</span>}</td>
        {swiss ? swiss.columns.map(column => <td className={styles.n} key={column.label}>{column.value(row)}</td>)
          : standings.kind !== 'placements' && <><td className={styles.n}>{row.won}-{row.lost}{standings.allowDraws ? `-${row.drawn}` : ''}</td>{standings.showPoints && <td className={styles.n}>{row.points}</td>}<td className={styles.n}>{row.pointsDiff > 0 ? '+' : ''}{row.pointsDiff}</td></>}
        {order && <td className={styles.moveCell}><span className={styles.rankControls}><Button variant="secondary" size="sm" disabled={disabled || index === 0} onClick={() => move(index, -1)}>上移</Button><Button variant="secondary" size="sm" disabled={disabled || index === rows.length - 1} onClick={() => move(index, 1)}>下移</Button></span></td>}
      </tr>)}</tbody></table>;
  return <div className={styles.rankGroup}>
    {(table.group !== null || confirmation || scope && manual) && <h3>{table.group}{manual?.applied && <span className={styles.manualTag}>已手動調整</span>}
      {order === null && confirmation}
      {editable && order === null && <span className={styles.rankControls}>
        <Button variant="secondary" size="sm" disabled={disabled} onClick={() => { setError(null); setOrder(table.rows.map(row => row.teamId)); }}>調整名次</Button>
        {(manual?.applied || pending && clearing) && <Button variant="secondary" size="sm" loading={pending} disabled={disabled} onClick={() => save(true)}>還原自動名次</Button>}
      </span>}
    </h3>}
    {table.advanceCount !== null && <div className={styles.lnlab}>前 {table.advanceCount} 名晉級</div>}
    {swiss && <SwissRankHeading rank={swiss} />}
    {swiss ? <div className={styles.rankScroll} tabIndex={0}>{rankingTable}</div> : rankingTable}
    {order && <div className={styles.rankControls}><Button variant="primary" size="md" loading={pending} disabled={disabled} onClick={() => save(false)}>儲存</Button><Button variant="secondary" size="sm" disabled={pending} onClick={() => { setOrder(null); setError(null); }}>取消</Button></div>}
    {error && <p className={feedback.callError} role="alert">{error}</p>}
    {records}
    {table.notes.map(note => <div key={note} className={styles.note}>{note}</div>)}
  </div>;
}
export function OpsRank({ standings, confirmation, records, manualScope }: { standings?: StandingsView | null; confirmation?: (table: RankTable) => ReactNode; records?: (table: RankTable) => ReactNode; manualScope?: ManualScope }) {
  return <div className={styles.rankGrid}>{standings?.tables.map((table, index) => <RankGroup key={table.group ?? index} standings={standings} table={table} confirmation={confirmation?.(table)} records={records?.(table)} scope={manualScope} />)}</div>;
}
