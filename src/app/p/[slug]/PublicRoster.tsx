'use client';

import { Fragment, useId, useState } from 'react';

import { Icon } from '@/ds';
import { rosterStaffLines, searchRoster } from '@/lib/public/info';
import { teamMembers, type TeamStaff } from '@/lib/teams/staff';

import { PublicBoardLink } from './PublicBoardLink';
import styles from './board.module.css';

export interface PublicRosterTeam extends TeamStaff {
  id: string;
  name: string;
  org: string | null;
  /** Shown as a heading when the roster lists more than one division. */
  divisionName: string | null;
}

export interface PublicRosterDivisionPill {
  label: string;
  href: string;
  active: boolean;
}

/**
 * 隊職員名單: the selected division's teams (`d`), searchable by team name,
 * organisation or any staff or member name. A card opens to its 領隊、管理、
 * 教練、隊員, leaving out whatever was not filled in; a search that matched a
 * person opens the card by itself so the name is in view.
 *
 * The team name carries `data-team-id` and the card `data-my-team-row`, so
 * `MyTeamHighlight` marks the visitor's team like every other tab.
 *
 * From 64rem there is room for every column, so the same teams are shown as one
 * table instead (單位、隊伍名稱、領隊、管理、教練、隊員; — for a name not given)
 * and nothing needs opening. Both are rendered; the stylesheet picks one.
 */
export function PublicRoster({ teams, divisionPills, groupByDivision }: {
  teams: readonly PublicRosterTeam[];
  divisionPills: readonly PublicRosterDivisionPill[];
  groupByDivision: boolean;
}) {
  const id = useId();
  const [search, setSearch] = useState('');
  // Cards the visitor toggled, overriding the default for the current search.
  const [toggled, setToggled] = useState<ReadonlyMap<string, boolean>>(new Map());
  const hits = searchRoster(teams, search);
  const searching = search.trim().length > 0;

  const updateSearch = (value: string) => {
    setSearch(value);
    setToggled(new Map());
  };

  return (
    <div className={styles.roster}>
      <label className={styles.rosterSearch}>
        <Icon name="5071-search" size={20} />
        <span className="sr-only">搜尋隊伍、單位或姓名</span>
        <input
          type="search"
          value={search}
          placeholder="搜尋隊伍、單位或姓名"
          onChange={(event) => updateSearch(event.target.value)}
          aria-describedby={`${id}-count`}
        />
      </label>

      {divisionPills.length > 0 && (
        <nav className={styles.rosterDivisions} aria-label="組別">
          {divisionPills.map((pill) => (
            <PublicBoardLink
              key={pill.href}
              href={pill.href}
              className={styles.rosterDivision}
              aria-current={pill.active ? 'page' : undefined}
              scroll={false}
            >
              {pill.label}
            </PublicBoardLink>
          ))}
        </nav>
      )}

      <p id={`${id}-count`} className={styles.rosterCount} aria-live="polite">
        {searching ? `找到 ${hits.length} 隊` : `共 ${teams.length} 隊`}
      </p>

      {teams.length === 0 && <p className={styles.rosterEmpty}>尚無隊伍。</p>}
      {teams.length > 0 && searching && hits.length === 0 && (
        <p className={styles.rosterEmpty}>找不到符合「{search.trim()}」的隊伍、單位或姓名。</p>
      )}

      <div className={styles.rosterList}>
        {hits.map(({ team, staffMatch }, index) => {
          const open = toggled.get(team.id) ?? staffMatch;
          const lines = rosterStaffLines(team);
          const detailId = `${id}-team-${index}`;
          const heading = groupByDivision && team.divisionName !== null
            && team.divisionName !== hits[index - 1]?.team.divisionName;

          return (
            <div key={team.id} className={styles.rosterGroupItem}>
              {heading && <h3 className={styles.rosterDivisionTitle}>{team.divisionName}</h3>}
              <section className={styles.rosterCard} data-my-team-row>
                <button
                  type="button"
                  className={styles.rosterToggle}
                  aria-expanded={open}
                  aria-controls={detailId}
                  onClick={() => setToggled((current) => new Map(current).set(team.id, !open))}
                >
                  <span className={styles.rosterTitle}>
                    <span className={styles.rosterName}><span data-team-id={team.id}>{team.name}</span></span>
                    {team.org !== null && <span className={styles.rosterOrg}>{team.org}</span>}
                  </span>
                  <Icon name={open ? '5071-chevron-up' : '5071-chevron-down'} size={18} color="var(--text-muted)" />
                </button>
                <div id={detailId} hidden={!open} className={styles.rosterDetail}>
                  {lines.length === 0 ? (
                    <p className={styles.rosterEmpty}>主辦單位尚未提供這一隊的隊職員名單。</p>
                  ) : (
                    <dl className={styles.rosterStaff}>
                      {lines.map((line) => (
                        <div key={line.label}>
                          <dt>{line.label}</dt>
                          <dd>{line.value}</dd>
                        </div>
                      ))}
                    </dl>
                  )}
                </div>
              </section>
            </div>
          );
        })}
      </div>

      {hits.length > 0 && (
        <div className={styles.rosterTableWrap} data-region-scroll role="region" aria-label="完整隊職員名單，可左右捲動" tabIndex={0}>
          <table className={styles.rosterTable}>
            <caption className="sr-only">隊職員名單</caption>
            <thead>
              <tr>
                <th scope="col">單位</th>
                <th scope="col">隊伍名稱</th>
                <th scope="col">領隊</th>
                <th scope="col">管理</th>
                <th scope="col">教練</th>
                <th scope="col">隊員</th>
              </tr>
            </thead>
            <tbody>
              {hits.map(({ team }, index) => {
                const heading = groupByDivision && team.divisionName !== null
                  && team.divisionName !== hits[index - 1]?.team.divisionName;
                const members = teamMembers(team);

                return (
                  <Fragment key={team.id}>
                    {heading && <tr className={styles.rosterTableGroup}><th colSpan={6}>{team.divisionName}</th></tr>}
                    <tr data-my-team-row>
                      <td>{team.org ?? '—'}</td>
                      <th scope="row"><span data-team-id={team.id}>{team.name}</span></th>
                      <td>{team.leader ?? '—'}</td>
                      <td>{team.manager ?? '—'}</td>
                      <td>{team.coach ?? '—'}</td>
                      <td>{members.length === 0 ? '—' : members.join('、')}</td>
                    </tr>
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
