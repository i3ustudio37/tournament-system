import type { PublicTournamentV1 } from '@contract/v1';
import { useState } from 'react';
import { NOW_NEXT_TITLE, nextMatchLineContext, type NowMatchRow, type NowRounds } from '@participant/model/now';
import type { OverallList, RosterTeam } from '@participant/model/view';
import { TeamSheet } from '../info/RosterSection';
import { useRestoreFocus } from '../bracket/useRestoreFocus';
import { MatchLine } from './MatchLine';
import { OverallSummary } from './OverallSummary';
import { Empty, PendingSwissList } from './parts';
import styles from './now.module.css';

const EMPTY: ReadonlySet<string> = new Set();

/** 現在：進行中、瑞士待配對及接下來已排定的場次（同 App `NowTab`）。 */
export function NowTab({
  snapshot,
  rounds,
  feedback,
  overall = [],
  followed = EMPTY,
  fullRankingsHref,
  roster = [],
  onToggleTeam,
}: {
  snapshot?: PublicTournamentV1;
  rounds: NowRounds;
  feedback?: { ids: ReadonlySet<string>; generation: number };
  roster?: RosterTeam[];
  onToggleTeam?: (id: string) => string | null;
  overall?: OverallList[];
  followed?: ReadonlySet<string>;
  /** 「完整名次」要去的排名分頁網址。 */
  fullRankingsHref?: string;
}) {
  const [teamId, setTeamId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const team = roster.find((item) => item.id === teamId);
  const remember = useRestoreFocus(team !== undefined);
  const showTeam = (id: string, trigger?: HTMLButtonElement) => {
    remember(trigger);
    setMessage(null);
    setTeamId(id);
  };
  const teamSheet = team && onToggleTeam && <TeamSheet snapshot={snapshot} onTeam={setTeamId} team={team}
    followed={followed.has(team.id)} onToggle={() => setMessage(onToggleTeam(team.id))} message={message} onClose={() => setTeamId(null)} />;
  const pendingSwiss = rounds.pendingSwiss ?? [];
  if (rounds.state === 'complete') {
    return overall.some((list) => list.bands.some((band) => band.teams.length > 0))
      ? <><OverallSummary overall={overall} followed={followed} fullRankingsHref={fullRankingsHref}
        onTeam={onToggleTeam ? showTeam : undefined} />{teamSheet}</>
      : <Empty>全部比賽已結束。到「排名」分頁查看排名與最終名次。</Empty>;
  }
  if (rounds.state === 'empty') return <Empty>賽程尚未公布。</Empty>;
  if (rounds.state === 'waiting' && pendingSwiss.length === 0) {
    return <Empty>目前沒有進行中或已就緒的場次。主辦單位更新賽程或前一場結束後，這裡會顯示最新場次。</Empty>;
  }

  const matchSection = (title: string, rows: NowMatchRow[], upcoming = false) => rows.length > 0 && (
    <section className={styles.section}>
      <div className={styles.heading}>
        <h2 className={styles.title}>{title}</h2>
        {upcoming && rounds.nextWhen && <span className={styles.when}>{rounds.nextWhen}</span>}
      </div>
      <div className={styles.group}>
        {rows.map((row, index) => (
          <MatchLine generation={feedback?.ids.has(row.id) ? feedback.generation : undefined} key={row.id} row={row} context={upcoming ? nextMatchLineContext(row, rounds.nextSlot) : row.lineContext} onTeam={onToggleTeam ? showTeam : undefined} followed={followed} first={index === 0} />
        ))}
      </div>
    </section>
  );

  return (
    <div className={styles.list}>
      {matchSection('進行中', rounds.now)}
      <PendingSwissList rounds={pendingSwiss} />
      {matchSection(NOW_NEXT_TITLE, rounds.next, true)}
      {teamSheet}
    </div>
  );
}
