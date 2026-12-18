import { Fragment, type CSSProperties } from 'react';
import { PrintPage, PrintTable } from '@/ds';
import { shortDateWithWeekday } from '@/lib/divisions/board';
import { paginate, type PrintBlock } from '@/lib/print/paginate';
import { rangeText } from '@/lib/print/page-range';
import { PrintDocument } from '@/lib/print/PrintDocument';
import { formatClock } from '@/lib/stages/config';
import { buildTournamentSummary, summaryForWeb, type StageSummary, type SummaryItem } from '@/lib/stages/summary';
import type { StageRecord } from '@/lib/stages/types';
import type { TournamentRenderSnapshot } from '@/lib/organizer-flow-data';
import { summaryStageItems } from './summary-print-items';
import styles from './summary-print.module.css';
import './print.css';

export type SummaryPrintDivision = {
  id: string;
  title: string;
  teamCount: number;
  records: readonly StageRecord[];
};

type Overview = {
  schedule: Pick<TournamentRenderSnapshot['schedule'], 'days' | 'courts'>;
  teamCount: number;
  divisionCount: number;
};

type SummaryPrintProps = {
  eventName: string;
  divisions: readonly SummaryPrintDivision[];
  overview?: Overview;
};

type SummaryBlock = PrintBlock & { key: string } & (
  | { kind: 'overview'; overview: Overview }
  | { kind: 'empty'; division: SummaryPrintDivision }
  | { kind: 'stage'; division: SummaryPrintDivision; summary: StageSummary; items: SummaryItem[] }
  | { kind: 'ranking'; summary: StageSummary }
);

const stageCellPadding = 2;
const stageHeadingPadding = 3;
const stageTableSpacing = {
  '--space-1': `${stageCellPadding}px`,
  '--summary-stage-padding': `${stageHeadingPadding}px`,
} as CSSProperties;

// Column widths reserve room for punctuation and Latin words that wrap early.
function lines(text: string, width: number, asciiWidth = 0.85) {
  return text.split(/\r?\n/).reduce((total, line) => {
    const units = Array.from(line).reduce((count, glyph) => count + (/^[\x00-\x7f]$/.test(glyph) ? asciiWidth : 1), 0);
    return total + Math.max(1, Math.ceil(units / width));
  }, 0);
}

function divisionDetail(division: SummaryPrintDivision) {
  return `${division.teamCount} 隊 · ${division.records.length} 個階段`;
}

function overviewHours(overview: Overview) {
  return overview.schedule.days.map(({ dayOrder, startMinute, endMinute }) =>
    `第 ${dayOrder} 天 ${formatClock(startMinute)}–${endMinute === 1440 ? '24:00' : formatClock(endMinute)}`,
  ).join('、') || '未設定';
}

function buildPages(divisions: readonly SummaryPrintDivision[], eventName: string, documentName: string, overview?: Overview) {
  const blocks: SummaryBlock[] = [];
  if (overview) blocks.push({ kind: 'overview', overview, key: 'overview', height: 80 + lines(overviewHours(overview), 44) * 20 });
  const stageGap = overview ? 12 : 8;
  for (const division of divisions) {
    const records = [...division.records].sort((a, b) => a.stageOrder - b.stageOrder);
    const { stages } = summaryForWeb(buildTournamentSummary(records));
    // Repeat each division heading when its first row on the page is placed.
    const table = overview ? {
      id: division.id,
      headerHeight: division.title ? 24 + 8 + 26 * lines(division.title, 27) : 12,
    } : undefined;
    if (stages.length === 0) {
      blocks.push({ kind: 'empty', division, key: division.id, height: 20 + stageGap, table });
    }
    stages.forEach((summary, index) => {
      const items = summaryStageItems(summary, records[index], records[index - 1], records[index + 1], { forPrint: true });
      // Frame and rule (9px), two padded heading rows, then the 24px body lines.
      const cardHeight = 9 + 4 * stageHeadingPadding + 26 * lines(summary.name, 22) + 24 * lines(summary.formatLine, 40)
        + items.reduce((height, { value }) => height + 1 + 2 * stageCellPadding + 24 * lines(value, 34), 0);
      blocks.push({
        kind: 'stage', key: summary.id, division, summary, items,
        height: cardHeight + stageGap, table,
      });
    });
    if (!overview) {
      for (const summary of stages) {
        if (!summary.tiebreakers?.length) continue;
        const entries = summary.tiebreakers;
        let height = 24 + 23 * lines(rankingTitle(summary), 41)
          + (summary.tiebreakNote ? 21 * lines(summary.tiebreakNote, 45) : 0);
        for (let index = 0; index < entries.length; index += 2) {
          const rowLines = Math.max(lines(entries[index], 16.75, 0.62), lines(entries[index + 1] ?? '', 16.75, 0.62));
          height += 22.4 * rowLines + (index ? 2 : 0);
        }
        blocks.push({ kind: 'ranking', key: `ranking-${summary.id}`, height, summary });
      }
    }
  }
  // Leave room for wrapped headings in the PrintPage content budget.
  const extraTitle = (lines(eventName, 23) - 1) * 33;
  const extraDocumentTitle = (lines(documentName, 31) - 1) * 26;
  return paginate(blocks, overview
    ? { first: 842 - extraTitle, continuation: 878 }
    : { first: 850 - extraTitle - extraDocumentTitle, continuation: 886 - extraDocumentTitle });
}

function OverviewBlock({ overview }: { overview: Overview }) {
  const firstDay = overview.schedule.days[0];
  const stats = [
    [overview.schedule.days.length, '天', firstDay
      ? `比賽日 · 首日 ${shortDateWithWeekday(firstDay.date)} ${formatClock(firstDay.startMinute)}`
      : '比賽日 · 首日尚未設定'],
    [overview.schedule.courts.length, '面', '場地'],
    [overview.divisionCount, '組', '組別'],
    [overview.teamCount, '隊', '隊伍'],
  ] as const;

  return (
    <div className={styles.overview}>
      <div className={styles.stats}>
        {stats.map(([count, unit, label]) => (
          <div key={unit} className={styles.stat}>
            <b>{count}<small>{unit}</small></b>
            <span>{label}</span>
          </div>
        ))}
      </div>
      <div className={styles.meta}>{overviewHours(overview)}</div>
    </div>
  );
}

function StageCard({ summary, items }: { summary: StageSummary; items: SummaryItem[] }) {
  return (
    <PrintTable className={styles.stageTable} aria-label={summary.name} style={stageTableSpacing}>
      <colgroup><col className={styles.keyColumn} /><col /></colgroup>
      <tbody>
        <tr>
          <td className={styles.stageHeading} colSpan={2}>
            <div>
              <small>階段 {summary.stageOrder}</small>
              <b>{summary.name}</b>
              <span>{summary.displayFormatLabel}</span>
            </div>
          </td>
        </tr>
        <tr><td className={styles.stageLine} colSpan={2}>{summary.formatLine}</td></tr>
        {items.map(({ label, value }) => (
          <tr key={label}>
            <th scope="row">{label}</th>
            <td>{value}</td>
          </tr>
        ))}
      </tbody>
    </PrintTable>
  );
}

function rankingTitle(summary: StageSummary) {
  return `排名與同分處理 · 「${summary.name}」`;
}

function Ranking({ summary }: { summary: StageSummary }) {
  return (
    <section className={styles.ranking}>
      <b>{rankingTitle(summary)}</b>
      <ol>
        {summary.tiebreakers?.map((entry, index) => (
          <li key={entry}><small>第 {index + 1} 順位</small><span>{entry}</span></li>
        ))}
      </ol>
      {summary.tiebreakNote && <p className={styles.meta}>{summary.tiebreakNote}</p>}
    </section>
  );
}

export function SummaryPrint({ eventName, divisions, overview }: SummaryPrintProps) {
  const single = overview ? undefined : divisions[0];
  const name = single ? `賽制摘要 · ${single.title}` : '賽制摘要';
  const detail = overview ? `${overview.divisionCount} 個組別` : single && divisionDetail(single);
  const pages = buildPages(divisions, eventName, name, overview);
  const divisionOrder = new Map(divisions.map((division, index) => [division.id, index + 1]));

  return (
    <div data-summary-document="">
      <PrintDocument>
        {(pages.length ? pages : [[]]).map((page, pageIndex) => (
          <PrintPage
            key={page[0]?.block.key ?? 'empty'}
            eventName={eventName}
            documentName={name}
            detail={detail}
            range={summaryRange(page.map(({ block }) => block), divisionOrder, Boolean(overview))}
            data-print-continuation={pageIndex > 0 || undefined}
            className={overview ? styles.fullPage : styles.divisionPage}
          >
            <div className={styles.blocks}>
              {page.map(({ block, showHeader }) => {
                if (block.kind === 'overview') return <OverviewBlock key={block.key} overview={block.overview} />;
                if (block.kind === 'ranking') return <Ranking key={block.key} summary={block.summary} />;
                return (
                  <Fragment key={block.key}>
                    {showHeader && block.division.title && (
                      <header className={styles.division}>
                        <b>{block.division.title}</b>
                        <span className={styles.meta}>{divisionDetail(block.division)}</span>
                      </header>
                    )}
                    {block.kind === 'stage'
                      ? <StageCard summary={block.summary} items={block.items} />
                      : <p className={styles.meta}>尚無階段</p>}
                  </Fragment>
                );
              })}
            </div>
          </PrintPage>
        ))}
      </PrintDocument>
    </div>
  );
}

function summaryRange(blocks: SummaryBlock[], divisionOrder: ReadonlyMap<string, number>, hasOverview: boolean) {
  if (hasOverview) {
    const items = blocks.flatMap(block => 'division' in block ? [divisionOrder.get(block.division.id)!] : []);
    if (!items.length) return '賽事總覽';
    const label = `組別 ${rangeText(items[0], items[items.length - 1])}`;
    return blocks[0]?.kind === 'overview' ? `賽事總覽、${label}` : label;
  }
  const stages = blocks.flatMap(block => 'summary' in block ? [block.summary.stageOrder] : []);
  return stages.length ? `階段 ${rangeText(Math.min(...stages), Math.max(...stages))}` : undefined;
}
