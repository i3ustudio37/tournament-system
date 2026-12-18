/**
 * Overall placements as shown (web, 總名次): bands, the 頒獎名額 line and the
 * 僅供參考 split (docs/overall-dq-award-plan.md §2.2). Pure.
 *
 * With `awardPlaces = X`, a band is awarded when its first place is at most X;
 * a tied band that straddles X counts as awarded as a whole (plan §6 Q1).
 * Without X every band is awarded and no line is shown. Disqualified teams
 * have no place and are never awarded.
 */

import { overallPlaceLabel, type OverallPlacements } from './overall';

export interface OverallBandView {
  label: string;
  /** The band's first place. */
  place: number;
  teamIds: string[];
  tied: boolean;
  /** False only when X is set and the band starts after it. */
  awarded: boolean;
}

export interface OverallView {
  bands: OverallBandView[];
  /** Disqualified teams of the division, sorted by name; shown last, without a place. */
  disqualified: string[];
  /** 「取 X 名頒獎，其餘名次僅供參考」, or `null` when X is not set. */
  awardLine: string | null;
}

export const OVERALL_REFERENCE_ONLY = '僅供參考';
export const OVERALL_DISQUALIFIED_PLACE = '取消資格';

export function awardPlacesLine(awardPlaces: number): string {
  return `取 ${awardPlaces} 名頒獎，其餘名次僅供參考`;
}

export function overallView(overall: OverallPlacements, awardPlaces?: number | null): OverallView {
  const x = awardPlaces ?? null;
  const bands: OverallBandView[] = [];
  for (const place of overall.places) {
    const label = overallPlaceLabel(place);
    const last = bands.at(-1);
    if (last && last.label === label) {
      last.teamIds.push(place.teamId);
    } else {
      bands.push({
        label,
        place: place.place,
        teamIds: [place.teamId],
        tied: place.bandEnd !== null,
        awarded: x === null || place.place <= x,
      });
    }
  }
  return {
    bands,
    disqualified: [...overall.disqualified],
    awardLine: x === null ? null : awardPlacesLine(x),
  };
}
