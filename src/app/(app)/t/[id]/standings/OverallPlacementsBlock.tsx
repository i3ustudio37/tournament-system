/**
 * 總名次 (#19 B6): a division's overall placements under `bands-v1`.
 *
 * A Server Component. Places come from `deriveOverallPlacements`: the last
 * stage's result, then earlier stages by where teams went out, tied in bands.
 * Disqualified teams (取消資格) have no place and are listed last. With a 頒獎名額
 * the bands that start after it are shown as 僅供參考 (docs/overall-dq-award-plan.md).
 *
 * `teamNames` must not already carry the 取消資格 tag: this block adds it.
 */

import { Badge } from '@/ds';

import { adjustmentTagText } from '@/lib/public/advancement-adjustments';
import type { OverallPlacements } from '@/lib/stages/overall';
import {
  OVERALL_DISQUALIFIED_PLACE,
  OVERALL_REFERENCE_ONLY,
  overallView,
} from '@/lib/stages/overall-view';
import styles from './standings.module.css';

export function OverallPlacementsBlock({
  overall,
  teamNames,
  title = '總名次',
  awardPlaces = null,
}: {
  overall: OverallPlacements;
  teamNames: ReadonlyMap<string, string>;
  title?: string;
  /** 頒獎名額 X of the division; `null` shows no award line. */
  awardPlaces?: number | null;
}) {
  const { bands, disqualified, awardLine } = overallView(overall, awardPlaces);
  const nameOf = (teamId: string) => teamNames.get(teamId) ?? '（已刪除的隊伍）';

  return (
    <section className={`standings-block ${styles.block}`} aria-label={title}>
      <h4 className={styles.blockTitle}>{title}</h4>
      {bands.length === 0 && disqualified.length === 0 ? (
        // Nothing to list yet: one line says when there will be (#187).
        <p className={styles.note}>總名次：各階段打完並送出晉級後產生</p>
      ) : <>
      {!overall.complete && (
        <p className={`standings-provisional ${styles.provisional}`}>
          仍有階段尚未完賽，或晉級尚未送出。下方僅列出已確定的名次。其他名次待定。
        </p>
      )}
      {awardLine !== null && <p className={styles.awardLine}>{awardLine}</p>}
      <ol className={styles.overallList}>
          {bands.map((band) => (
            <li key={band.label} className={band.awarded ? undefined : styles.overallReference}>
              <span className={styles.overallPlace}>{band.label}</span>
              <span>{band.teamIds.map(nameOf).join('、')}</span>
              {!band.awarded && <Badge tone="neutral" variant="outline" size="sm">{OVERALL_REFERENCE_ONLY}</Badge>}
            </li>
          ))}
          {disqualified.map((teamId) => (
            <li key={`dq-${teamId}`} className={styles.overallDisqualified}>
              <span className={styles.overallPlace}>{OVERALL_DISQUALIFIED_PLACE}</span>
              <span>{nameOf(teamId)}</span>
              <Badge tone="neutral" variant="outline" size="sm">{adjustmentTagText('disqualified')}</Badge>
            </li>
          ))}
      </ol>
      <p className={styles.note}>
        名次範圍內依比賽決定；範圍外與沒有晉級的隊伍，依在哪一個階段、哪一輪被淘汰分段並列。
      </p>
      </>}
    </section>
  );
}
