'use client';

import { useSearchParams } from 'next/navigation';
import { Button, Callout, Icon } from '@/ds';
import { OpsTieRecords } from './OpsTieRecords';
import boardStyles from './board.module.css';
import { useContext, useId, useState } from 'react';
import { OpsRank } from './OpsRank';
import { Advancement, GroupConfirmation, DrawRoundDialog, WithdrawSwissRoundDialog, type OpsActions } from './OpsActions';
import { BoardLoadFailed } from './useBoardMutation';
import { needsSwissRedraw, type OpsView, type StageListRow } from '@/lib/board/ops-model';
import styles from './ops.module.css';
import { StageChart, type ChartInitialUi } from './charts/StageChart';

export type OpsTabView = 'rank' | 'chart' | 'adv' | 'draw';

export function opsTabs(selected: Pick<StageListRow, 'format' | 'nextStageId'>): [OpsTabView, string][] {
  return [['chart', '賽程圖'], ...(selected.format === 'swiss' ? [['draw', '抽下一輪'] as [OpsTabView, string]] : []), ['rank', '排名'], ...(selected.nextStageId !== null ? [['adv', '晉級'] as [OpsTabView, string]] : [])];
}
function Progress({ played, total, state, submitted }: Pick<StageListRow, 'played' | 'total'> & { state?: StageListRow['state']; submitted?: boolean }) {
  const value = total > 0 ? Math.round(played / total * 100) : 0;
  return <span className={`${styles.pb} ${state === 'done' ? styles.ok : ''} ${submitted ? styles.dn : ''}`} role="progressbar" aria-label="已打場次" aria-valuenow={value} aria-valuemin={0} aria-valuemax={100}><i style={{ transform: `scaleX(${value / 100})` }} /></span>;
}
export function OpsTab({ offline = false, animateEntry = false, ops, initialStage, initialView, chartUi, onMatch, onDrawNext, tournamentId = "", revision = 0, actions }: { offline?: boolean; animateEntry?: boolean; tournamentId?: string; revision?: number; actions?: OpsActions; chartUi?: ChartInitialUi; ops?: OpsView; initialStage?: string; initialView?: OpsTabView; onMatch: (id: string) => void; onDrawNext?: (stageId: string, round: number) => void }) {
  const query = useSearchParams();
  const loadFailed = useContext(BoardLoadFailed);
  const withdrawalReasonId = useId();
  const [drawing, setDrawing] = useState<number | null>(null);
  const [withdrawing, setWithdrawing] = useState<{ stageId: string; round: number; revision: number } | null>(null);
  const stages = ops?.list.stages ?? [];
  const selected = stages.find((row) => row.stageId === (query.get('stage') ?? initialStage)) ?? stages[0];
  const requested = query.get('view') ?? initialView;
  const view: OpsTabView = requested === 'rank' || requested === 'adv' && selected?.nextStageId !== null || requested === 'draw' && selected?.format === 'swiss' ? requested : 'chart';
  function select(stageId: string, nextView: OpsTabView) {
    setDrawing(null);
    setWithdrawing(null);
    const url = new URL(window.location.href);
    url.searchParams.set('tab', 'ops'); url.searchParams.set('stage', stageId); url.searchParams.set('view', nextView);
    window.history.replaceState(null, '', url);
  }
  const [motion, setMotion] = useState(false);
  const [seenView, setSeenView] = useState(view);
  if (seenView !== view) { setSeenView(view); setMotion(true); }
  const advancement = selected ? ops?.advancement?.[selected.stageId] : undefined;
  const standings = selected ? ops?.standings[selected.stageId] : null;
  const withdrawal = selected ? ops?.swissWithdrawals?.[selected.stageId] : null;
  const redrawPending = needsSwissRedraw(withdrawal);
  const withdrawalReason = offline || loadFailed ? '離線中' : withdrawal?.reason ?? null;
  const confirmGroups = standings?.tables.flatMap((table) => table.confirmation ? [table.confirmation] : []) ?? [];
  const confirmedCount = confirmGroups.filter(group => group.confirmed).length;
  const confirmationProgress = confirmGroups[0]?.groupNo === 0
    ? confirmedCount > 0 ? '已確認' : '未確認'
    : `已確認 ${confirmedCount}／${confirmGroups.length} 組`;
  return <section className={`${styles.opg} ${animateEntry ? boardStyles.tabContent : ''}`} aria-label="賽務">
    <nav className={styles.stl} aria-label="階段">
      <div className={styles.tot}><span className={styles.g}>今天</span><span className={styles.n}>{ops?.list.today.played ?? 0}/{ops?.list.today.total ?? 0}</span><Progress played={ops?.list.today.played ?? 0} total={ops?.list.today.total ?? 0} /></div>
      {stages.map((row) => <button key={row.stageId} className={`${styles.li} ${row.submitted ? styles.dn : ''} ${row.stageId === selected?.stageId ? styles.on : ''}`} aria-current={row.stageId === selected?.stageId ? 'true' : undefined} aria-label={`${row.divisionName} ${row.stageName}，${row.played}/${row.total}`} onClick={() => select(row.stageId, 'chart')}>
        <span className={styles.g}>{row.submitted && <Icon name="check" size={16} className={styles.stageCheck} />}{!row.submitted && row.pending && <i className={styles.rd} aria-label="待處理" />}{row.divisionName}</span><span className={styles.sn}>{row.stageName}</span><span className={styles.n}>{row.played}/{row.total}</span><Progress {...row} />
      </button>)}
    </nav>
    <div className={styles.opsBlock}><div className={styles.opm}>{selected && <>
      <div className={styles.dtb} role="tablist" aria-label="賽務內容">{opsTabs(selected).map(([key, label]) => {
        const pending = selected.pending && (key === 'draw' && (redrawPending || selected.nextRound !== null)
          || key === 'rank' && selected.awaitingFinalConfirmation
          || key === 'adv' && !redrawPending && selected.nextRound === null);
        const done = key === 'rank' && !selected.awaitingFinalConfirmation && confirmGroups.length > 0 && confirmedCount === confirmGroups.length
          || key === 'adv' && selected.submitted;
        return <button key={key} id={`ops-${key}`} role="tab" aria-selected={view === key} aria-controls="ops-content" className={view === key ? styles.on : ''} onClick={() => select(selected.stageId, key)}><span>{label}</span>
          {done ? <Icon name="check" size={16} className={styles.stageCheck} /> : pending && <i className={styles.rd} aria-label="待處理" />}
        </button>;
      })}</div>
      <div className={styles.opsContent}>
      {redrawPending && !loadFailed && <Callout className={`${boardStyles.tieCallout} ${styles.swissPairingNote}`} tone="warning" role="status"
        body={`前輪比分已更正，第 ${withdrawal.round} 輪對戰與新成績不符。請撤回第 ${withdrawal.round} 輪後重新抽籤。`} />}
      {view === 'adv' && ops && <Advancement offline={offline} key={selected.stageId} animateEntry={motion} ops={ops} selected={selected} tournamentId={tournamentId} revision={revision} onRank={() => select(selected.stageId, 'rank')} actions={actions} />}
      {view !== 'adv' && <div key={view} className={`${styles.opb} ${motion ? boardStyles.tabContent : ''} ${view === 'chart' ? styles.chartBody : ''}`} role="tabpanel" id="ops-content" aria-labelledby={`ops-${view}`}>
        {view === 'chart' && <StageChart initialUi={chartUi} key={selected.stageId} chart={ops?.charts?.find((chart) => chart.key === selected.stageId)} rankGroups={ops?.rankGroups?.[selected.stageId]} bronzeId={ops?.bronzeIds?.[selected.stageId]} standings={standings ?? undefined} onMatch={onMatch} nextRound={selected.nextRound} onDrawNext={(round) => { setDrawing(round); onDrawNext?.(selected.stageId, round); }} />}
        {view === 'draw' && <ul className={styles.rds}>{ops?.rounds?.[selected.stageId]?.map((round, i, rounds) => {
          const next = round.state === 'undrawn' && (i === 0 || rounds[i - 1].state !== 'undrawn');
          const canShowWithdrawal = withdrawal && (next || round.round === withdrawal.round && !rounds.some((item) => item.state === 'undrawn'));
          const drawButton = next && <Button variant="primary" size="md" disabled={offline || !round.canDraw}
            onClick={() => setDrawing(round.round)}>抽第 {round.round} 輪</Button>;
          return <li key={round.round} data-state={round.state} data-next={next || undefined}>
            <b>第 {round.round} 輪</b><span>{round.state === 'done' ? `已打完 ${round.played}/${round.total}` : round.state === 'playing' ? `進行中 ${round.played}/${round.total}` : '未抽'}</span>
            {canShowWithdrawal ? <div className={styles.swissRoundActions}>
              {drawButton}
              <Button variant="secondary" size="md" disabled={withdrawalReason !== null}
                aria-describedby={withdrawalReason === null ? undefined : withdrawalReasonId}
                onClick={() => setWithdrawing({ stageId: selected.stageId, round: withdrawal.round, revision })}>
                撤回第 {withdrawal.round} 輪
              </Button>
              {withdrawalReason && <small id={withdrawalReasonId}>{withdrawalReason}</small>}
            </div> : drawButton}
          </li>;
        })}</ul>}
        {view === 'rank' && ops && <><OpsRank key={`rank-${selected.stageId}`} manualScope={{ tournamentId, stageId: selected.stageId, revision, offline }} standings={standings} confirmation={(table) => {
          const groupNo = table.confirmation?.groupNo ?? table.manual?.groupNo ?? (standings?.tables.length === 1 ? 0 : undefined);
          const hasTies = advancement?.ties.some(tie => (tie.groupNo ?? 0) === groupNo);
          const tieEditor = groupNo !== undefined && (selected.format === 'round_robin' || selected.format === 'swiss');
          if (!table.manual && !table.confirmation?.complete && !tieEditor) return null;
          return <>
            {table.confirmation && (table.confirmation.complete || hasTies) && <GroupConfirmation group={table.confirmation} tournamentId={tournamentId} selected={selected} revision={revision} offline={offline} />}
            {tieEditor && <OpsTieRecords buttonOnly ops={ops} selected={selected} tournamentId={tournamentId} revision={revision} offline={offline} actions={actions} groupNo={groupNo} />}
          </>;
        }} records={(table) => <OpsTieRecords recordsOnly ops={ops} selected={selected} tournamentId={tournamentId} revision={revision} offline={offline} actions={actions} groupNo={table.confirmation?.groupNo ?? table.manual?.groupNo ?? (standings?.tables.length === 1 ? 0 : undefined)} />} /><OpsTieRecords key={`stage-records-${selected.stageId}`} stageRecords ops={ops} selected={selected} tournamentId={tournamentId} revision={revision} offline={offline} actions={actions} /></>}

      </div>}
      {view === 'rank' && selected.nextStageId !== null && <div className={styles.opf}><span />{confirmGroups.length > 0 && <span className={styles.confirmProgress}>{confirmationProgress}</span>}<Button variant="primary" size="md" disabled={advancement?.step !== 'submit' || !!advancement.confirmationError} onClick={() => select(selected.stageId, 'adv')}>下一步</Button></div>}
      </div>
      {drawing !== null && <DrawRoundDialog key={`${selected.stageId}-${drawing}`} round={drawing} selected={selected} tournamentId={tournamentId} revision={revision} offline={offline} actions={actions} onClose={() => setDrawing(null)} onSuccess={() => select(selected.stageId, 'chart')} />}
      {withdrawing?.stageId === selected.stageId && <WithdrawSwissRoundDialog
        round={withdrawing.round} selected={selected} tournamentId={tournamentId} revision={withdrawing.revision} actions={actions}
        reason={withdrawal?.round === withdrawing.round ? withdrawalReason : '只能撤回最新一輪'} onClose={() => setWithdrawing(null)} />}
    </>}</div></div>
  </section>;
}
