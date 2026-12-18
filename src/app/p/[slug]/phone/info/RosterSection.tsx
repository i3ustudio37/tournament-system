'use client';

import { matchCourtLabel } from '@participant/model/court-label';
import { useEffect, useRef, useState } from 'react';
import type { PublicTournamentV1 } from '@contract/v1';
import { Icon } from '@/ds';
import { buildTeamRecord } from '@participant/model/teamRecord';
import { Badge } from '../now/parts';
import { searchRoster, type RosterDivision, type RosterTeam } from '@participant/model/view';
import { BottomSheet } from '../BottomSheet';
import { Empty } from '../now/parts';
import { Line } from './Line';
import styles from './info.module.css';

function FollowToggle({ name, followed, onToggle }: { name: string; followed: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      className={styles.toggle}
      aria-label={followed ? `取消追蹤 ${name}` : `追蹤 ${name}`}
      aria-pressed={followed}
      data-followed={followed ? '' : undefined}
      onClick={onToggle}
    >
      {followed ? '已追蹤' : '追蹤'}
    </button>
  );
}

function Message({ text }: { text: string | null | undefined }) {
  // 面板裡這一格一直掛著、之後才填文字，讀屏才會唸出來。
  return <p className={styles.message} role="status" aria-live="polite">{text ?? ''}</p>;
}

export function TeamSheet({ team, no = team.teamNo, followed, onToggle, message, onClose, snapshot, onTeam }: {
  snapshot?: PublicTournamentV1;
  onTeam?: (id: string) => void;
  team: RosterTeam;
  /** 標題的編號；預設是隊伍編號，賽程圖用組內的座位號。 */
  no?: number;
  followed: boolean;
  onToggle: () => void;
  message: string | null;
  onClose: () => void;
}) {
  const records = snapshot ? buildTeamRecord(snapshot, team.id) : [];
  return (
    <BottomSheet title={`${no}. ${team.name}`} onClose={onClose}>
      <div className={styles.sheetStack}>
        {team.meta && <p className={styles.note}>{team.meta}</p>}
        <section className={styles.card}>
          {team.org && <Line label="單位" value={team.org} />}
          {team.lines.map((line) => <Line key={line.label} label={line.label} value={line.value} />)}
          {team.lines.length === 0 && <p className={styles.note}>未登記隊職員</p>}
        </section>
        <section className={styles.list} aria-label="比賽紀錄">
          <h3 className={styles.sectionTitle}>比賽紀錄</h3>
          {records.length === 0 && <p className={styles.note}>尚無比賽</p>}
          {records.length > 0 && <div className={styles.recordCard}>{records.map(section => <section key={section.stageId} className={styles.recordStage}>
            <h4 className={styles.recordTitle}>{section.title}</h4>
            {section.matches.map(row => {
              const court = matchCourtLabel(row.match.courtNo, row.match.courtName, row.match.court);
              return <div key={row.match.id} className={styles.recordRow} data-team-record={row.status}>
                <span className={styles.recordLead}>{row.status === 'playing' ? <Badge kind="playing" label="進行中" /> : row.status === 'done' ? <span className={styles.recordResult}>{row.result}</span> : row.match.time}</span>
                <span className={styles.recordMid}>{row.score && <span className={styles.recordScore}>{row.score}</span>}{row.status !== 'done' && court && <span className={styles.recordCourt}>{court}</span>}</span>
                {row.opponent.teamId && onTeam ? <button type="button" className={styles.teamLink} onClick={() => onTeam(row.opponent.teamId!)}>{row.opponent.name}</button> : <span className={styles.recordOpponent}>{row.opponent.name}</span>}
              </div>;
            })}
          </section>)}</div>}
        </section>
        <Message text={message} />
        <FollowToggle name={team.name} followed={followed} onToggle={onToggle} />
      </div>
    </BottomSheet>
  );
}

/**
 * 隊職員名單（同 App `TeamsTab`）：搜尋框、依組別列出的隊伍卡；點隊伍開面板看隊職員，並在面板裡追蹤／取消追蹤。
 * 搜尋框空的時候列出目前組別；有輸入搜尋字時改在全部組別裡找，結果列註明組別。
 */
export function RosterSection({ roster, searchable, followed, onToggle, message, snapshot }: {
  snapshot?: PublicTournamentV1;
  /** 搜尋框是空的時候列出的名單（目前選的組別）。 */
  roster: RosterDivision[];
  /** 有輸入搜尋字時找的名單（全部組別）。 */
  searchable: RosterDivision[];
  followed: ReadonlySet<string>;
  onToggle: (teamId: string) => void;
  /** 追蹤失敗的原因（例如超過上限）。 */
  message: string | null;
}) {
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const returnTo = useRef<string | null>(null);
  const selected = searchable.flatMap((division) => division.teams).find((team) => team.id === selectedId);

  // 關掉面板後焦點回到那一列。要等面板卸載後才移：面板開著時（modal dialog）背景是 inert，焦點移不過去。
  useEffect(() => {
    if (selectedId !== null || returnTo.current === null) return;

    const id = returnTo.current;

    returnTo.current = null;
    [...document.querySelectorAll<HTMLElement>('[data-roster-row]')].find((row) => row.dataset.rosterRow === id)?.focus({ preventScroll: true });
  }, [selectedId]);

  if (searchable.length === 0) return <Empty>尚無隊伍名單。</Empty>;

  const trimmed = query.trim();
  const searching = trimmed !== '';
  const shown = searching ? searchRoster(searchable, query) : roster;

  return (
    <div className={styles.list}>
      <div className={styles.search}>
        <input
          type="text"
          className={styles.searchInput}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜尋隊名或單位"
          aria-label="搜尋隊伍"
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
          inputMode="search"
          enterKeyHint="search"
        />
        {query !== '' && (
          <button type="button" className={styles.clear} aria-label="清除搜尋" onClick={() => setQuery('')}><Icon name="5071-close" size={20} /></button>
        )}
      </div>
      {message && <Message text={message} />}
      {shown.length === 0 && <p className={styles.note}>{searching ? `找不到符合「${trimmed}」的隊伍。` : '尚無隊伍'}</p>}
      {shown.map((division) => (
        <div key={division.key} className={styles.rosterCard} data-roster-group={division.key}>
          {division.teams.map((team) => (
            <button
              key={team.id}
              type="button"
              className={styles.row}
              data-roster-row={team.id}
              data-followed={followed.has(team.id) ? '' : undefined}
              aria-label={`${team.teamNo}. ${team.name}`}
              aria-haspopup="dialog"
              onClick={() => {
                returnTo.current = team.id;
                setSelectedId(team.id);
              }}
            >
              <span className={styles.rowContent}>
                <span className={styles.rowTitle}>{team.teamNo}. {team.name}</span>
                {searching && division.title && <span className={styles.members}>{division.title}</span>}
                {(team.lines.find(line => line.label === '隊員')?.value || team.org) && <span className={`${styles.members} ${styles.ellipsis}`}>{team.lines.find(line => line.label === '隊員')?.value || team.org}</span>}
              </span>
              <Icon name="5071-forward" size={16} color="var(--text-muted)" />
            </button>
          ))}
        </div>
      ))}
      {selected && (
        <TeamSheet
          snapshot={snapshot}
          onTeam={setSelectedId}
          team={selected}
          followed={followed.has(selected.id)}
          onToggle={() => onToggle(selected.id)}
          message={message}
          onClose={() => setSelectedId(null)}
        />
      )}
    </div>
  );
}
