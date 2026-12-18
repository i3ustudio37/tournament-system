'use client';

import { matchCourtLabel } from '@participant/model/court-label';
import { StartTimingBadge, type StartTimingBadgeProps } from '@/components/StartTimingBadge';
import { useState } from 'react';
import { Icon } from '@/ds';
import { StatusBadge } from '@/components/StatusBadge';
import type { StatusKey } from '@/lib/ui/status';
import {
  findPublicTeams,
  fixturesForPublicTeam,
  nextPublicTeamFixture,
} from '@/lib/public/team-finder';
import { useBoardFollows } from './BoardFollows';
import styles from './board.module.css';

export interface FinderTeam {
  id: string;
  name: string;
  org: string | null;
  division: string;
}

export interface FinderFixture {
  id: string;
  teamAId: string | null;
  teamBId: string | null;
  teamA: string;
  teamB: string;
  status: string;
  statusKey: StatusKey;
  scoreA: number | null;
  scoreB: number | null;
  court: number | null;
  courtName?: string | null;
  time: string | null;
  timing?: 'early' | 'late' | 'overdue' | null;
  overdueWindow?: StartTimingBadgeProps['overdueWindow'];
  actualClock?: string | null;
  label: string;
  /** `場次 14`, for the followed-team card. Null when the match has no number. */
  matchNoLabel?: string | null;
  day: number | null;
  walkover: boolean;
}

/** `場次 14 · 約 10:50 · 場地 3`, the line a followed-team card leads with. */
function nextFixtureLine(fixture: FinderFixture, multiDay: boolean): string {
  const time = fixture.time === null
    ? '時間待定'
    : multiDay && fixture.day !== null ? `第 ${fixture.day} 天 ${fixture.time}` : fixture.time;

  return [
    fixture.statusKey === 'live' ? '進行中' : null,
    fixture.matchNoLabel ?? fixture.label,
    time,
    matchCourtLabel(fixture.court, fixture.courtName, '場地待定'),
  ].filter((part): part is string => part !== null).join(' · ');
}

/**
 * 隊伍追蹤（#123）：觀眾可追蹤這場賽事的多支隊伍，瀏覽器會記住。
 *
 * 每支追蹤的隊伍在「現在」分頁頂端有一張深色卡片（下一場），所有分頁以藍底標示
 * （`MyTeamHighlight`）；下面一律保留搜尋，可再追蹤其他隊。舊「我的隊伍」的選擇
 * 已自動轉成追蹤（`@/lib/public/follows`）。
 */
export function TeamFinder({
  teams,
  fixtures,
  multiDay = false,
}: {
  teams: readonly FinderTeam[];
  fixtures: readonly FinderFixture[];
  multiDay?: boolean;
}) {
  const { followedIds, follow, unfollow, notice } = useBoardFollows();
  const [search, setSearch] = useState('');
  const followed = followedIds
    .map((id) => teams.find((team) => team.id === id))
    .filter((team): team is FinderTeam => team !== undefined);
  const candidates = findPublicTeams(teams, search);

  return (
    <section id="public-my-team" className={`no-print ${styles.myTeam}`} aria-label="追蹤的隊伍">
      {followed.map((team) => (
        <FollowedTeamCard key={team.id} team={team} fixtures={fixtures} multiDay={multiDay} onUnfollow={() => unfollow(team.id)} />
      ))}
      <div className={`${styles.teamFinder} ${followed.length === 0 ? styles.teamFinderIdle : ''}`}>
        <label className={styles.finderLabel} htmlFor="public-team-search"><Icon name="5071-star" size={20} />{followed.length === 0 ? '追蹤隊伍' : '再追蹤其他隊伍'}</label>
        <p className={styles.finderHint}>可追蹤多隊；每個分頁都會以藍底標示，首頁「我的賽況」也會列出。只存在這個瀏覽器。</p>
        <input
          id="public-team-search"
          className={styles.finderInput}
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="輸入隊名或單位"
          autoComplete="off"
          aria-label="以隊名或單位搜尋"
        />
        {notice !== null && <p className={styles.finderHint} role="status">{notice}</p>}
        {search.trim().length > 0 && (
          <div className={styles.finderCandidates} aria-live="polite">
            {candidates.length === 0 ? (
              <p className={styles.muted}>找不到符合「{search.trim()}」的隊伍，請試試隊名或單位。</p>
            ) : (
              candidates.map((team) => {
                const isFollowed = followedIds.includes(team.id);
                return (
                  <button
                    type="button"
                    key={team.id}
                    className={styles.finderCandidate}
                    aria-pressed={isFollowed}
                    onClick={() => {
                      if (isFollowed) unfollow(team.id);
                      else { follow(team.id); setSearch(''); }
                    }}
                  >
                    <strong>{isFollowed && <Icon name="5071-star-filled" size={16} color="var(--info)" />}{team.name}</strong>
                    <span>{team.division}{team.org ? ` · ${team.org}` : ''}{isFollowed ? ' · 已追蹤，點一下取消' : ''}</span>
                  </button>
                );
              })
            )}
          </div>
        )}
      </div>
    </section>
  );
}

function FollowedTeamCard({
  team,
  fixtures,
  multiDay,
  onUnfollow,
}: {
  team: FinderTeam;
  fixtures: readonly FinderFixture[];
  multiDay: boolean;
  onUnfollow: () => void;
}) {
  const teamFixtures = fixturesForPublicTeam(fixtures, team.id);
  const next = nextPublicTeamFixture(fixtures, team.id);
  const opponent = next === null ? null : next.teamAId === team.id ? next.teamB : next.teamA;

  return (
    <div className={styles.myTeamItem}>
      <div className={styles.myTeamCard}>
        <div className={styles.myTeamTopline}>
          <span className={styles.myTeamEyebrow}><Icon name="5071-star-filled" size={16} color="var(--info)" />追蹤 · {team.division}</span>
          <button type="button" className={styles.myTeamChange} onClick={onUnfollow} aria-label={`取消追蹤 ${team.name}`}>取消追蹤</button>
        </div>
        <p className={styles.myTeamName}>{team.name}</p>
        {next === null || opponent === null ? (
          <p className={styles.myTeamNext}>目前沒有待賽的場次。</p>
        ) : (
          <p className={styles.myTeamNext}>
            <span>{nextFixtureLine(next, multiDay)}</span>
            <span className={styles.myTeamOpponent}>
              {next.statusKey === 'live' && next.scoreA !== null && next.scoreB !== null
                ? <strong className="tnum">{next.teamAId === team.id ? `${next.scoreA} : ${next.scoreB}` : `${next.scoreB} : ${next.scoreA}`} </strong>
                : null}
              vs {opponent}
            </span>
          </p>
        )}
      </div>
      <details className={styles.myTeamFixtures}>
        <summary>該隊所有場次（{teamFixtures.length}）</summary>
        {teamFixtures.length === 0 ? (
          <p className={styles.muted}>這支隊伍目前沒有已排定的場次。</p>
        ) : (
          <ol className={styles.teamFixtures}>
            {teamFixtures.map((fixture) => (
              <li key={fixture.id} className={styles.teamFixture}>
                <div className={styles.matchTopline}>
                  <span className={styles.fixtureDay}>{fixture.day === null ? '日期待定' : `第 ${fixture.day} 天`} · {fixture.time ?? '時間待定'}</span>
                  <span className={styles.matchDetails}><StatusBadge status={fixture.statusKey} label={fixture.statusKey === "done" ? "已完賽" : undefined} /><StartTimingBadge timing={fixture.statusKey === 'done' ? null : fixture.timing ?? null} overdueWindow={fixture.overdueWindow ?? null} /></span>
                </div>
                {fixture.actualClock != null && <span data-start-timing className={styles.matchTime}><Icon name="play" size={12} />實際 {fixture.actualClock}</span>}
                <span className={styles.fixtureLabel}>{fixture.label}</span>
                <strong title={fixture.walkover ? team.name : `${fixture.teamA} vs ${fixture.teamB}`}>{fixture.walkover ? `${team.name} · 輪空` : `${fixture.teamA} vs ${fixture.teamB}`}</strong>
                {fixture.scoreA !== null && fixture.scoreB !== null && <span className={styles.fixtureScore}>{fixture.scoreA} : {fixture.scoreB}</span>}
                <span className={styles.muted}>{fixture.walkover ? '不佔用場地' : matchCourtLabel(fixture.court, fixture.courtName, '場地待定')}</span>
              </li>
            ))}
          </ol>
        )}
      </details>
    </div>
  );
}
