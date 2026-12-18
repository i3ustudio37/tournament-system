import type { OverallList } from '@participant/model/view';
import { PublicBoardLink } from '../../PublicBoardLink';
import { FollowMark } from './parts';
import styles from './now.module.css';

/** 全部結束時的總名次摘要（同 App `OverallSummary`），只裁切伺服器提供的名次，不推導排名。 */
export function OverallSummary({
  overall,
  followed,
  fullRankingsHref,
  onTeam,
}: {
  overall: OverallList[];
  followed: ReadonlySet<string>;
  /** 「完整名次」要去的排名分頁；沒有就不顯示按鈕。 */
  fullRankingsHref?: string;
  onTeam?: (id: string, trigger: HTMLButtonElement) => void;
}) {
  return (
    <div className={styles.stack}>
      <h2 className={styles.sectionTitle}>總名次</h2>
      {overall.map((list) => {
        const bands = list.bands.filter((band) => band.startPlace <= (list.awardPlaces ?? 8));
        if (!bands.some((band) => band.teams.length > 0)) return null;

        return (
          <div key={list.key} className={styles.card}>
            <ul className={styles.rows}>
              {list.divisionName && <li className={styles.divisionRow}><h3 className={styles.divisionTitle}>{list.divisionName}</h3></li>}
              {bands.flatMap((band) => band.teams.map((team) => {
                const marked = followed.has(team.teamId);
                const label = `${band.place} ${team.name}${marked ? '（追蹤）' : ''}`;
                const contents = <>
                  <span className={styles.place}>{band.place.replace(/^第 (.*) 名(.*)$/, '$1$2')}</span>
                  <span className={styles.placeTeam}>{team.name}</span>
                  {marked && <FollowMark />}
                </>;

                return (
                  <li key={`${band.key}:${team.teamId}`} className={styles.placeRow} data-followed={marked || undefined}
                    aria-label={onTeam ? undefined : label}>
                    {onTeam ? <button type="button" className={styles.placeButton} aria-label={label} aria-haspopup="dialog"
                      onClick={(event) => onTeam(team.teamId, event.currentTarget)}>{contents}</button> : contents}
                  </li>
                );
              }))}
            </ul>
          </div>
        );
      })}
      {fullRankingsHref && <PublicBoardLink href={fullRankingsHref} className={styles.button}>完整名次</PublicBoardLink>}
    </div>
  );
}
