import type { PublicTournamentV1 } from '@contract/v1';
import { allFinished } from '@participant/model/now';
import { parseAnnouncements } from '@participant/push/announcements';
import { BOARD_TABS } from '@participant/model/filter';
import type { PublicBoardView } from '@/lib/public/board';
import type { DivisionHrefs } from './schedule/DivisionChips';
import { PhoneChrome } from './PhoneChrome';
import { PhoneHeader } from './PhoneHeader';
import { PhoneTabNavigation } from './PhoneTabNavigation';
import { PhoneTabBody } from './PhoneTabBody';
import type { StandingsQuery } from './standings-target';

/**
 * 所有螢幕寬度共用的賽事頁外框，移植自 App 的賽事頁：標題列、底部分頁列、浮動鈴鐺、
 * 設定頁。資料是伺服器產生的公開快照（和 App 讀到的同一份）；
 * 輪詢、離線快照與追蹤 provider 整頁只有 `PublicBoard` 掛的那一份。
 */
export function PhoneBoard({
  snapshot,
  view,
  hrefs,
  divisionId = null,
  divisionHrefs = null,
  infoDivisionHrefs = null,
  bracketDivisionHrefs = null,
  standingsQuery,
  rulesHref = null,
  introPath = null,
}: {
  snapshot: PublicTournamentV1;
  view: PublicBoardView;
  /** 每個分頁的網址（保留組別與比賽日）。 */
  hrefs: Record<PublicBoardView, string>;
  /** 網址選的組別（`null` = 全部組別）。 */
  divisionId?: string | null;
  /** 賽程分頁組別 chip 的網址（保留比賽日）。 */
  divisionHrefs?: DivisionHrefs | null;
  /** 資訊分頁組別 chip 的網址。 */
  infoDivisionHrefs?: DivisionHrefs | null;
  /** 賽程圖分頁組別 chip 的網址（沒有「全部組別」）。 */
  bracketDivisionHrefs?: DivisionHrefs | null;
  standingsQuery?: StandingsQuery;
  /** 資訊分頁「列印／PDF」連到的規程頁（`/p/<code>/rules`）。 */
  rulesHref?: string | null;
  introPath?: string | null;
}) {
  const { code, name } = snapshot.tournament;
  const tabs = BOARD_TABS.map(({ value, label }) => ({ value, label, href: hrefs[value] }));

  return (
    <PhoneChrome view={view} code={code} announcements={parseAnnouncements(snapshot)}>
      <PhoneHeader
        code={code}
        name={name}
        readAt={snapshot.readAt}
        timeZone={snapshot.timeZone}
        finished={allFinished(snapshot.matches, snapshot.results.standings)}
      />
      <PhoneTabNavigation tabs={tabs} view={view}>
        <PhoneTabBody view={view} snapshot={snapshot} hrefs={hrefs} divisionId={divisionId} divisionHrefs={divisionHrefs} infoDivisionHrefs={infoDivisionHrefs} bracketDivisionHrefs={bracketDivisionHrefs} standingsQuery={standingsQuery} rulesHref={rulesHref} introPath={introPath} />
      </PhoneTabNavigation>
    </PhoneChrome>
  );
}
