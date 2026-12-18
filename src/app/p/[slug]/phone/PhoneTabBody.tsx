import type { PublicTournamentV1 } from '@contract/v1';
import type { PublicBoardView } from '@/lib/public/board';
import { BracketBody } from './bracket/BracketBody';
import { InfoBody } from './info/InfoBody';
import { NowBody } from './now/NowBody';
import type { DivisionHrefs } from './schedule/DivisionChips';
import { ScheduleBody } from './schedule/ScheduleBody';
import { StandingsBody } from './standings/StandingsBody';
import { standingsTarget, type StandingsQuery } from './standings-target';

interface PhoneTabBodyProps {
  snapshot: PublicTournamentV1;
  /** 每個分頁的網址（保留組別與比賽日）。 */
  hrefs: Record<PublicBoardView, string>;
  /** 網址選的組別（`null` = 全部組別）。 */
  divisionId?: string | null;
  /** 賽程分頁的組別 chip 網址。 */
  divisionHrefs?: DivisionHrefs | null;
  /** 資訊分頁的組別 chip 網址（沒有「全部組別」）。 */
  infoDivisionHrefs?: DivisionHrefs | null;
  /** 賽程圖分頁的組別 chip 網址（沒有「全部組別」）。 */
  bracketDivisionHrefs?: DivisionHrefs | null;
  standingsQuery?: StandingsQuery;
  /** 資訊分頁「列印／PDF」連到的規程頁。 */
  rulesHref?: string | null;
  introPath?: string | null;
}

/**
 * 手機寬的分頁內容。已移植的分頁在這裡畫新內容，舊版面同一分頁的內容區用 CSS 藏起來；
 * 還沒移植的分頁這裡什麼都不畫，沿用舊版面的內容區，所以不會有兩份內容。
 *
 * 之後每一片只改自己那個分頁的一行：把 `null` 換成新元件，並在舊版面把該分頁的內容區藏起來。
 */
const PHONE_TAB_BODIES: Record<PublicBoardView, ((props: PhoneTabBodyProps) => React.ReactNode) | null> = {
  now: ({ snapshot, hrefs }) => <NowBody snapshot={snapshot} standingsHref={hrefs.standings} />,
  schedule: ({ snapshot, divisionId, divisionHrefs }) => <ScheduleBody snapshot={snapshot} divisionId={divisionId} divisionHrefs={divisionHrefs} />,
  bracket: ({ snapshot, hrefs, divisionId, bracketDivisionHrefs }) => <BracketBody snapshot={snapshot} divisionId={divisionId} divisionHrefs={bracketDivisionHrefs} standingsHref={hrefs.standings} />,
  standings: ({ snapshot, divisionId = null, standingsQuery }) => (
    <StandingsBody snapshot={snapshot} divisionId={divisionId} target={standingsTarget(snapshot, divisionId, standingsQuery)} />
  ),
  info: ({ snapshot, divisionId, infoDivisionHrefs, rulesHref, introPath }) => <InfoBody snapshot={snapshot} divisionId={divisionId} divisionHrefs={infoDivisionHrefs} rulesHref={rulesHref} introPath={introPath} />,
};

export function PhoneTabBody({ view, ...props }: PhoneTabBodyProps & { view: PublicBoardView }) {
  return PHONE_TAB_BODIES[view]?.(props) ?? null;
}
