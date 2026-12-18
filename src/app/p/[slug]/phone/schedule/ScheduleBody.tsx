'use client';

import { useState } from 'react';
import type { PublicTournamentV1 } from '@contract/v1';
import { buildRoster } from '@participant/model/view';
import { Button, Icon } from '@/ds';
import { TeamSheet } from '../info/RosterSection';
import { matchDisplay, SCHEDULE_DISPLAY } from '../match-display';
import { useMatchFeedback } from '../useMatchFeedback';
import { useTeamFollows } from '../info/team-follows';
import { MatchLine } from '../now/MatchLine';
import { Empty } from '../now/parts';
import { DivisionChips, type DivisionHrefs } from './DivisionChips';
import { MobileSchedule } from './MobileSchedule';
import { useScheduleView } from './useScheduleView';
import { WideMatchRow } from './WideMatchRow';
import { useScheduleWidth } from './useScheduleWidth';
import styles from './schedule.module.css';

/**
 * 手機寬的「賽程」分頁（同 App `ScheduleTab`）：篩選列與依時間分段的精簡列表。
 * 沒有輪詢或計時器；篩選存在瀏覽器，快照更新（重新整理資料）時整頁照新資料重算。
 */
export function ScheduleBody({ snapshot, divisionId = null, divisionHrefs = null }: {
  snapshot: PublicTournamentV1;
  divisionId?: string | null;
  /** 手機版有提供組別導覽時顯示 chip 列，賽程連結由目前網址組成。 */
  divisionHrefs?: DivisionHrefs | null;
}) {
  const { toggle } = useTeamFollows(snapshot);
  const [teamId, setTeamId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const teamQuery = query.trim();
  const team = buildRoster(snapshot).flatMap((d) => d.teams).find((item) => item.id === teamId);
  const showTeam = (id: string) => { setMessage(null); setTeamId(id); };
  const view = useScheduleView(snapshot, divisionHrefs === null ? divisionId : null, teamQuery);
  const feedback = useMatchFeedback(snapshot, view.sections.flatMap(section => section.data.map(row => ({
    id: row.id, value: { ...matchDisplay(row, row.lineContext, SCHEDULE_DISPLAY), time: section.title },
  }))));
  const width = useScheduleWidth();
  const wide = width !== null && width >= 1;
  const sections = view.sections.length === 0
    ? <div className={styles.empty}><Empty>{teamQuery !== '' ? `找不到符合「${teamQuery}」的場次。` : view.empty}</Empty></div>
    : view.sections.map((section, sectionIndex) => {
      const rows = (wideRows: boolean) => section.data.map((row, index) => wideRows
        ? <WideMatchRow key={row.id} generation={feedback.ids.has(row.id) ? feedback.generation : undefined} row={row} followed={view.followed} first={index === 0} onTeam={showTeam} />
        : <MatchLine key={row.id} generation={feedback.ids.has(row.id) ? feedback.generation : undefined} row={row} onTeam={showTeam} context={row.lineContext} followed={view.followed} first={index === 0}
            {...SCHEDULE_DISPLAY} />);
      return (
        <section key={section.key} data-schedule-section={sectionIndex}>
          <div className={styles.sectionHeader}>
            <h2 className={styles.sectionTitle}>{section.title}</h2>
            {/\d{2}:\d{2}/.test(section.title) && (
              <span className={styles.sectionNote}>以現場叫場為準</span>
            )}
          </div>
          <div className={styles.group}>
            {width === null ? <>
              <div className={styles.compactRows} data-schedule-rows="compact">{rows(false)}</div>
              <div className={styles.wideRows} data-schedule-rows="wide">{rows(true)}</div>
            </> : rows(wide)}
          </div>
        </section>
      );
    });

  return (
    <div className={styles.body} data-phone-schedule data-wide={wide || undefined}>
      {divisionHrefs !== null && <DivisionChips edgeHint dots snapshot={snapshot} multi={{ ids: view.divisionIds, link: view.divisionLink }} />}
      <MobileSchedule key={wide ? 'wide' : 'mobile'} snapshot={snapshot} view={view} wide={wide}>
        <div className={styles.search}>
          <input
            type="text"
            className={styles.searchInput}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜尋隊名或單位"
            aria-label="搜尋場次"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            inputMode="search"
            enterKeyHint="search"
          />
          {query !== '' && (
            <Button variant="ghost" className={styles.clear} style={{ padding: 0, border: 0, font: 'inherit', letterSpacing: 'normal' }} aria-label="清除搜尋" onClick={() => setQuery('')}><Icon name="5071-close" size={20} /></Button>
          )}
        </div>
        {sections}
      </MobileSchedule>
      {team && <TeamSheet snapshot={snapshot} onTeam={setTeamId} team={team} followed={view.followed.has(team.id)} onToggle={() => setMessage(toggle(team.id))} message={message} onClose={() => setTeamId(null)} />}
    </div>
  );
}
