'use client';

import { useMemo } from 'react';
import type { PublicTournamentV1 } from '@contract/v1';
import { formatDay } from '@participant/model/format';
import { selectNowRounds, type NowMatchRow } from '@participant/model/now';
import { buildLookup, buildOverall, buildRoster } from '@participant/model/view';
import { latestRecentAnnouncement, parseAnnouncements } from '@participant/push/announcements';
import { useClientNowMs } from '../device';
import { usePhoneChrome } from '../PhoneChrome';
import { NowAnnouncement } from './NowAnnouncement';
import { matchDisplay } from '../match-display';
import { useMatchFeedback } from '../useMatchFeedback';
import { useTeamFollows } from '../info/team-follows';
import { NowTab } from './NowTab';
import styles from './now.module.css';

/** Preserve the existing feedback comparison when only the header format changes. */
function nextFeedbackTime(rounds: ReturnType<typeof selectNowRounds>, multiDay: boolean): string {
  const first = rounds.next.reduce<NowMatchRow | undefined>((earliest, row) => {
    if (!earliest) return row;
    const courtOrder = (row.courtNo ?? Infinity) - (earliest.courtNo ?? Infinity);
    return (courtOrder || row.id.localeCompare(earliest.id)) < 0 ? row : earliest;
  }, undefined);
  const slot = rounds.nextSlot;
  return [
    slot?.dayOrder === undefined ? null : `第 ${slot.dayOrder} 天`,
    slot && multiDay ? formatDay(slot.date) : null,
    first?.time,
  ].filter(Boolean).join(' · ');
}

/**
 * 手機寬的「現在」分頁（同 App 賽事頁 now 分支）：公告卡＋NowTab。預覽模式也照樣顯示公告卡。
 * 沒有計時器：公告卡以 render 當下的裝置時間判斷 24 小時，快照更新重新 render 時重新判斷。
 */
export function NowBody({ snapshot, standingsHref }: { snapshot: PublicTournamentV1; standingsHref: string }) {
  const { followed, toggle } = useTeamFollows(snapshot);
  const { openSettings } = usePhoneChrome();
  const now = useClientNowMs(snapshot.readAt);
  const lookup = useMemo(() => buildLookup(snapshot), [snapshot]);
  const rounds = useMemo(() => selectNowRounds(snapshot, lookup, followed), [snapshot, lookup, followed]);
  const feedbackTime = nextFeedbackTime(rounds, snapshot.schedule.days.length > 1);
  const feedback = useMatchFeedback(snapshot, [
    ...rounds.now.map(row => ({ id: row.id, value: matchDisplay(row, row.lineContext) })),
    ...rounds.next.map(row => ({ id: row.id, value: { ...matchDisplay(row, row.lineContext), time: feedbackTime } })),
  ]);
  const overall = useMemo(() => buildOverall(snapshot, lookup), [snapshot, lookup]);
  const announcement = latestRecentAnnouncement(parseAnnouncements(snapshot), now);

  return (
    <div className={styles.body} data-phone-now>
      {announcement && <NowAnnouncement code={snapshot.tournament.code} item={announcement} onOpen={openSettings} />}
      <NowTab snapshot={snapshot} feedback={feedback} roster={buildRoster(snapshot, lookup).flatMap((d) => d.teams)} onToggleTeam={toggle} rounds={rounds} overall={overall} followed={followed} fullRankingsHref={standingsHref} />
    </div>
  );
}
