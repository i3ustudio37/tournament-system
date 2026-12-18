'use client';

import { useOwnChange } from './OwnChanges';

import { useId, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Button, Input, Checkbox, Icon } from '@/ds';
import { infoStatusText, type InfoView } from '@/lib/board/info-model';
import { groupOperationsByDate, operationFilters, toggleOperationFilter, filterOperations, operationText, type OperationLogData, type OperationFilter } from '@/lib/board/operation-log';
import type { previewWithdrawTeam } from './actions';
import { BoardActionDialog as Dialog } from './BoardActionDialog';
import { InfoFormat } from './InfoFormat';
import { PrintAwardsSheet } from './PrintAwardsSheet';
import { useBoardMutation } from './useBoardMutation';
import { MOVED_ERROR } from '@/app/(app)/t/[id]/scoring/messages';
import styles from './info.module.css';
import boardStyles from './board.module.css';

function reload() { window.location.reload(); }

export function InfoTab({ animateEntry = false, tournamentId, tournamentName, info, division, initialTeam, initialView, operationLog, withdrawalAvailable = true, onRefresh }: { animateEntry?: boolean; tournamentId?: string; tournamentName?: string; info?: InfoView; division: string; initialTeam?: string; initialView?: 'team' | 'awards'; operationLog?: OperationLogData; withdrawalAvailable?: boolean; onRefresh?: () => void }) {
  const registerOwn = useOwnChange();
  const query = useSearchParams();
  const requested = query.get('view') ?? initialView;
  const view = requested === 'log' && operationLog?.available ? 'log' : requested === 'format' || requested === 'awards' ? requested : 'team';
  const [filters, setFilters] = useState<OperationFilter[]>([]);
  const teamId = query.get('team') ?? initialTeam ?? '';
  const [search, setSearch] = useState('');
  const [browseDivision, setBrowseDivision] = useState<string>();
  const [collapsedSearchGroups, setCollapsedSearchGroups] = useState<ReadonlySet<string>>(new Set());
  const teamQuery = search.toLocaleLowerCase();
  const page = info?.pages[teamId];
  const selected = page && (!division || page.divisionId === division) ? page : null;
  const teamGroups = info?.teams.filter((group) => !division || group.divisionId === division) ?? [];
  const currentGroup = teamGroups.find((group) => group.divisionId === (selected?.divisionId ?? browseDivision)) ?? teamGroups[0];
  const teamListId = useId();
  const awardsTitleId = useId();
  const awards = info?.awards.filter((card) => !division || card.divisionId === division) ?? [];
  const visibleGroups = teamQuery ? teamGroups : currentGroup ? [currentGroup] : [];
  function selectGroup(group: (typeof teamGroups)[number]) {
    setBrowseDivision(group.divisionId);
    setSearch('');
    if (selected && selected.divisionId !== group.divisionId) navigate('team');
  }
  const [preview, setPreview] = useState<(Awaited<ReturnType<typeof previewWithdrawTeam>> & {ok:true}) | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const { pending, run } = useBoardMutation(onRefresh ?? reload);
  const [previewing, setPreviewing] = useState(false);
  const previewLock = useRef(false);
  const headingRef = useRef<HTMLElement>(null);
  const [error, setError] = useState<string | null>(null);
  const busy = previewing || pending;
  const failed = () => setError('無法儲存，請稍後再試。');
  function closeWithdrawal() {
    setPreview(null);
    setError(null);
    const trigger = headingRef.current?.querySelector('button');
    if (trigger) requestAnimationFrame(() => { if (trigger.isConnected && !trigger.disabled) trigger.focus(); });
  }
  async function openWithdrawal() {
    if (!tournamentId || !selected || busy || previewLock.current) return;
    previewLock.current = true;
    setPreviewing(true); setConfirmed(false); setError(null);
    try {
      const { previewWithdrawTeam } = await import('./actions');
      const result = await previewWithdrawTeam(tournamentId, selected.id);
      if (result.ok) setPreview(result); else failed();
    } catch { failed(); }
    finally { previewLock.current = false; setPreviewing(false); }
  }
  function submitWithdrawal() {
    if (!tournamentId || !selected || !preview || !confirmed || busy) return;
    run(async () => {
      setError(null);
      const completeOwn = registerOwn([], true);
      try {
        const { withdrawTeam, previewWithdrawTeam } = await import('./actions');
        const result = await withdrawTeam(tournamentId, selected.id, preview.revision);
        if (result.ok) return true;
        if (result.code === 'stale_revision') {
          setConfirmed(false);
          setError(MOVED_ERROR);
          const refreshed = await previewWithdrawTeam(tournamentId, selected.id);
          if (refreshed.ok) setPreview(refreshed);
        } else failed();
        return false;
      } finally { completeOwn(); }
    }, () => setPreview(null), failed);
  }
  function reinstate() {
    if (!tournamentId || !selected || busy) return;
    run(async () => {
      setError(null);
      const completeOwn = registerOwn([], true);
      try {
        const { reinstateTeam } = await import('./actions');
        const result = await reinstateTeam(tournamentId, selected.id);
        if (!result.ok) failed();
        return result.ok;
      } finally { completeOwn(); }
    }, () => {}, failed);
  }
  function navigate(view: 'team' | 'awards' | 'format' | 'log', team?: string) {
    const url = new URL(window.location.href); url.searchParams.set('tab', 'info'); url.searchParams.set('view', view);
    if (team) url.searchParams.set('team', team); else if (initialTeam && view === 'team') url.searchParams.set('team', ''); else url.searchParams.delete('team');
    window.history.replaceState(null, '', url);
  }
  return <section className={`${styles.info} ${animateEntry ? boardStyles.tabContent : ''}`} aria-label="資訊" data-info-view={view}>
    <nav className={`${styles.tabs} no-print`} aria-label="資訊分頁">
      <button aria-current={view === 'team' ? 'page' : undefined} className={view === 'team' ? styles.on : ''} onClick={() => navigate('team', teamId)}>隊伍</button>
      <button aria-current={view === 'awards' ? 'page' : undefined} className={view === 'awards' ? styles.on : ''} onClick={() => navigate('awards')}>成績總表</button>
      <button aria-current={view === 'format' ? 'page' : undefined} className={view === 'format' ? styles.on : ''} onClick={() => navigate('format')}>賽制</button>
      <button disabled={!operationLog?.available} aria-current={view === 'log' ? 'page' : undefined} className={view === 'log' ? styles.on : ''} onClick={() => navigate('log')}>操作紀錄</button>
    </nav>
    <div className={styles.infoBody} data-view={view}>
    {view === 'log' ? <div className={styles.logPage}>
      <div className={styles.logFilters}>{operationFilters.map((filter) => <button key={filter} aria-pressed={filter === '全部' ? filters.length === 0 : filters.includes(filter)} onClick={() => setFilters(toggleOperationFilter(filters, filter))}>{filter}</button>)}</div>
      <div className={styles.logList}>{groupOperationsByDate(filterOperations(operationLog?.rows ?? [], filters, division)).map((group) => <section key={group.day} aria-label={group.label}>
        <h3 className={styles.section}><time dateTime={group.day}>{group.label}</time></h3>
        <ul>{group.rows.map((row) => { const text = operationText(row); return <li key={row.id}><time dateTime={row.created_at}>{text.time}</time><span>{text.action}</span><span>{text.object}</span><span>{text.detail}</span></li>; })}</ul>
      </section>)}{operationLog?.truncated && <p>更早的紀錄未顯示</p>}</div>
    </div> : view === 'team' ? <>
      <nav className={styles.teamGroups} aria-label="組別">
        {teamGroups.map((group) => <button type="button" key={group.divisionId} aria-controls={teamListId} aria-current={!teamQuery && currentGroup === group ? 'true' : undefined} onClick={() => selectGroup(group)}><span>{group.divisionName}</span></button>)}
      </nav>
      <div className={styles.teamPage} data-first-group={!teamQuery && currentGroup === teamGroups[0] || undefined}>
      <aside className={styles.list} id={teamListId}>
        <Input aria-label="資訊頁找隊伍" placeholder="找隊伍" iconLeft="search" size="md" value={search} onChange={(event) => {
          setSearch(event.target.value);
          setCollapsedSearchGroups(new Set());
        }} />
        <div className={styles.teamScroll}>{visibleGroups.map((group) => {
          const teams = teamQuery ? group.teams.filter((team) => team.name.toLocaleLowerCase().includes(teamQuery)) : group.teams;
          if (teamQuery && teams.length === 0) return null;
          const expanded = !teamQuery || !collapsedSearchGroups.has(group.divisionId);
          const listId = `info-teams-${group.divisionId}`;
          return <div key={group.divisionId}>
            {teamQuery && <button type="button" className={styles.teamGroup} aria-expanded={expanded} aria-controls={listId} onClick={() => {
              setCollapsedSearchGroups((current) => {
                const next = new Set(current);
                if (expanded) next.add(group.divisionId);
                else next.delete(group.divisionId);
                return next;
              });
            }}>{group.divisionName}<Icon name="chevron-down" size={20} className={boardStyles.timeChevron} /></button>}
            <div id={listId} hidden={!expanded}>
              {teams.map((team) => <button key={team.id} aria-pressed={selected?.id === team.id} className={selected?.id === team.id ? styles.chosen : ''} onClick={() => { setBrowseDivision(group.divisionId); navigate('team', team.id); }}><span className={styles.teamName}>{team.name}</span>{team.withdrawn && <span className={styles.withdrawn}>已退賽</span>}</button>)}
            </div>
          </div>;
        })}</div>
      </aside>
      <section className={styles.teamContent} data-team-selected={Boolean(selected) || undefined} aria-label="隊伍內容">
      {selected && <article className={styles.detail}>
        <header ref={headingRef} className={styles.heading}><div><h2>{selected.name}{selected.withdrawn && <span className={styles.withdrawn}>已退賽</span>}</h2><div>{selected.label}</div></div><Button variant={selected.withdrawn ? "secondary" : "danger"} size="md" disabled={!tournamentId || !withdrawalAvailable || busy} loading={selected.withdrawn ? pending : previewing} onClick={selected.withdrawn ? reinstate : openWithdrawal}>{selected.withdrawn ? '取消退賽' : '整隊退賽'}</Button></header>
        {error && !preview && <p role="alert" className={boardStyles.callError}>{error}</p>}
        <div className={styles.stats}>
          <div className={styles.stat}><span>戰績</span><div><b>{selected.record.won}</b>勝 {selected.record.drawn > 0 && <><b>{selected.record.drawn}</b>和 </>}<b>{selected.record.lost}</b>負</div></div>
          <div className={styles.stat}><span>得失分</span><div><b>{selected.pointsFor}</b>：<b>{selected.pointsAgainst}</b></div></div>
          <div className={styles.stat}><span>下一場</span>{selected.next ? <div className={styles.next}><span>#{selected.next.matchNo}</span><strong>對 {selected.next.opponentName}</strong><small>{infoStatusText[selected.next.state]}</small></div> : <div><b className={styles.nextNone}>—</b></div>}</div>
        </div>
        <div className={styles.section}>所有場次</div>
        <div className={styles.matches}>{selected.matches.map((match) => <div key={match.matchId} className={styles.match}>
          <span className={styles.number}>#{match.matchNo}</span><span className={styles.meta}>{match.stageLabel}</span><span className={styles.opponent}>對 {match.opponentName}</span>
          {match.score ? <><span className={styles.score}><b className={match.result === '負' ? styles.loser : ''}>{match.score.own}</b>:<b className={match.result === '勝' ? styles.loser : ''}>{match.score.other}</b></span><span className={`${styles.badge} ${match.result === '勝' ? styles.done : ''}`}>{match.result}</span></> : <><span className={styles.pending}>{infoStatusText[match.state]}</span><span /></>}
        </div>)}</div>
      </article>}
      </section>
    </div></> : view === 'format' ? info?.format && <InfoFormat format={info.format} division={division} /> : <div className={styles.awardsPage}>
      <div className={`${styles.toolbar} no-print`}><Button variant="secondary" size="sm" iconLeft="printer" onClick={() => window.print()}>列印</Button></div>
      <h2 className="sr-only no-print" id={awardsTitleId}>{tournamentName}{tournamentName && '　'}成績總表</h2>
      <div className={`${styles.awards} no-print`} role="region" aria-labelledby={awardsTitleId} data-awards>{awards.map((card) => <article className={styles.award} key={card.divisionId}>
        <header><h3>{card.divisionName}</h3>{card.awardPlaces != null && <span className={styles.awardPlaces}>取 {card.awardPlaces} 名頒獎</span>}<span className={`${styles.badge} ${card.state === 'done' ? styles.done : styles.playing}`}>{card.state === 'done' ? '已完成' : '進行中'}</span></header>
        {card.state === 'done' && <ol>{card.rows.filter((row) => row.place <= Math.min(card.awardPlaces ?? 8, 8)).map((row, index) => <li key={`${row.place}-${index}`}><b>{row.place}</b><span className={row.teamName === '—' ? styles.loser : ''}>{row.teamName}</span></li>)}</ol>}
      </article>)}</div>
      <PrintAwardsSheet tournamentName={tournamentName ?? ''} cards={awards} />
    </div>}
    </div>
    <Dialog className={styles.withdrawDialog} open={preview !== null} pending={busy} compactClose footerCompact closeLabel="關閉" closeDisabled={busy} onClose={closeWithdrawal} title={`${selected?.name ?? ''}整隊退賽`} width={560}
      footer={<><Button variant="secondary" disabled={busy} onClick={closeWithdrawal}>取消</Button><Button disabled={!confirmed || busy} loading={pending} onClick={submitWithdrawal}>確定退賽</Button></>}>
      {error && preview && <p role="alert" className={boardStyles.callError}>{error}</p>}
      <ul className={styles.withdrawList}>{preview?.matches.map((match, index) => {
        const { forfeitWinScore: win, forfeitLoseScore: lose = 0 } = match;
        return <li key={`${match.matchNo}-${index}`}><span>#{match.matchNo}</span><strong>{match.opponent}</strong><b>{match.opponentWins === false ? `${lose}：${win}` : `${win}：${lose}`}</b></li>;
      })}</ul>
      <p className={styles.withdrawNote}>之後排到這隊的場次會自動判對手勝</p>
      <div className={`${boardStyles.check} ${styles.confirm}`}><input type="checkbox" aria-label="我確定" checked={confirmed} disabled={busy} onChange={(event) => setConfirmed(event.target.checked)} /><span className={`${boardStyles.checkBox} ${styles.confirmBox}`} aria-hidden="true"><Checkbox checked={confirmed} disabled={busy} /></span><span>我確定</span></div>
    </Dialog>
  </section>;
}
