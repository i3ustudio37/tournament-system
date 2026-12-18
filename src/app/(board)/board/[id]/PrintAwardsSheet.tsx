import { PrintPage, PrintTable } from '@/ds';
import type { AwardCard } from '@/lib/board/info-model';
import { PrintDocument } from '@/lib/print/PrintDocument';
import { paginate } from '@/lib/print/paginate';
import { rangeText } from '@/lib/print/page-range';
import { truncateTeamName } from '@/lib/print/team-name';
import styles from './info.module.css';

const rowHeight = 32;
const cardHeadingHeight = 100;
// Reserve space for the note below the grid within the first sheet's content row.
const pageBudget = 770;
const rowsPerCard = Math.floor((pageBudget - cardHeadingHeight) / rowHeight);
const defaultRankLimit = 8;

const headers = <tr><th scope="col">名次</th><th scope="col">隊伍</th></tr>;

function printCards(cards: readonly AwardCard[]) {
  return cards.flatMap((card, divisionIndex) => {
    const rankLimit = card.awardPlaces ?? defaultRankLimit;
    const rows = card.state === 'done'
      ? card.rows.filter(row => row.place <= rankLimit)
      : Array.from({ length: rankLimit }, (_, index) => ({ place: index + 1, teamName: '' }));
    return Array.from({ length: Math.max(1, Math.ceil(rows.length / rowsPerCard)) }, (_, index) => ({
      ...card,
      divisionOrder: divisionIndex + 1,
      key: `${card.divisionId}-${index}`,
      rows: rows.slice(index * rowsPerCard, (index + 1) * rowsPerCard),
    }));
  });
}

export function PrintAwardsSheet({ tournamentName, cards }: {
  tournamentName: string;
  cards: readonly AwardCard[];
}) {
  const tables = printCards(cards);
  const blocks = Array.from({ length: Math.ceil(tables.length / 2) }, (_, index) => {
    const group = tables.slice(index * 2, index * 2 + 2);
    return { group, height: cardHeadingHeight + Math.max(...group.map(card => card.rows.length)) * rowHeight };
  });
  const pages = blocks.length === 0 ? [[]] : paginate(blocks, { first: pageBudget, continuation: pageBudget });

  return <PrintDocument>
    {pages.map((page, index) => <PrintPage key={index} eventName={tournamentName}
      documentName="成績總表" detail={`${cards.length} 個組別`}
      range={awardsRange(page.flatMap(({ block }) => block.group))}>
      <div className={styles.awardsPrintGrid}>
        {page.flatMap(({ block }) => block.group.map(card => <section key={card.key}
          className={styles.awardsPrintCard} data-print-award={card.divisionId}>
          <header>
            <h3>{card.divisionName}</h3>
            <span>
              {card.awardPlaces != null && `取 ${card.awardPlaces} 名頒獎 · `}
              {card.state === 'done' ? '已完成' : '進行中'}
            </span>
          </header>
          <PrintTable className={styles.awardsPrintTable} header={headers}>
            <tbody>{card.rows.map(({ place, teamName }, rowIndex) => <tr key={rowIndex}>
              <td>{place}</td>
              <td><span title={teamName || undefined}>{truncateTeamName(teamName)}</span></td>
            </tr>)}</tbody>
          </PrintTable>
        </section>))}
      </div>
      <p className={styles.awardsPrintNote}>進行中的組別名次留白，賽後由工作人員手寫。</p>
    </PrintPage>)}
  </PrintDocument>;
}

function awardsRange(cards: ReturnType<typeof printCards>) {
  const first = cards[0];
  const last = cards.at(-1);
  if (!first || !last) return undefined;
  const divisions = `組別 ${rangeText(first.divisionOrder, last.divisionOrder)}`;
  const firstPlace = first.rows[0]?.place;
  const lastPlace = last.rows.at(-1)?.place;
  return first.divisionOrder === last.divisionOrder && firstPlace != null && lastPlace != null
    ? `${divisions} · 第 ${rangeText(firstPlace, lastPlace)} 名`
    : divisions;
}
