import type { CSSProperties } from "react";
import { PrintPage, PrintTable } from "@/ds";
import { swissRounds } from "@/app/p/[slug]/phone/bracket/swiss-records";
import { shortDateWithWeekday } from "@/lib/divisions/board";
import { paginate, type PrintBlock } from "@/lib/print/paginate";
import { PrintDocument } from "@/lib/print/PrintDocument";
import { rangeText } from "@/lib/print/page-range";
import { truncateTeamName } from "@/lib/print/team-name";
import { calendarDateFromTimestamp } from "@/lib/stages/mapping";
import { formatScheduledTime } from "@/lib/stages/schedule";
import type { MatchRecord } from "@/lib/stages/types";
import type { SwissPairing, SwissRound } from "../model";
import type { PrintSheetProps, PrintSheetOutput } from "./types";
import styles from "./SwissSheet.module.css";

type Round = Parameters<typeof swissRounds>[0][number];
type Card = Round["matches"][number];
type Group = ReturnType<typeof swissRounds>[number]["groups"][number];

const ROW_HEIGHT = 32;
const ROUND_HEADER_HEIGHT = 96;
// The 1058px sheet leaves about 815px below the first heading and 850px on continuations.
const PAGE_BUDGET = { first: 808, continuation: 848 };
const ROWS_PER_GROUP = Math.floor((PAGE_BUDGET.first - ROUND_HEADER_HEIGHT) / ROW_HEIGHT) - 1;

// Chrome print metrics: Saira Bold 16px tabular digits (9.922px), # (11.625px),
// and HH:MM (44.469px). PingFang TC Semibold 14px column headings are 28px.
const DIGIT_W = 10;
const HASH_W = 12;
const CLOCK_W = 45;
const CELL_PAD = 6; // 2px on each side, 1px border, and 1px clearance.
const HEAD_MIN = 28 + CELL_PAD;
const TABLE_W = 690; // 794px portrait canvas less two 48px margins and two 4px borders.
const SCORE_W = 60;
const CROSS_RESERVE = 30; // 26px marker plus a 4px gap in team B.

function roundColumns(round: SwissRound, matchesById: ReadonlyMap<string, MatchRecord>) {
  let matchNoDigits = 2;
  let courtDigits = 2;
  for (const pairing of round.pairings) {
    matchNoDigits = Math.max(matchNoDigits, String(pairing.matchNo ?? "").length);
    courtDigits = Math.max(courtDigits, String(matchesById.get(pairing.id)?.courtNo ?? "").length);
  }
  const matchNoW = Math.max(HEAD_MIN, HASH_W + matchNoDigits * DIGIT_W + CELL_PAD);
  const courtW = Math.max(HEAD_MIN, courtDigits * DIGIT_W + CELL_PAD);
  const timeW = Math.max(HEAD_MIN, CLOCK_W + CELL_PAD);
  const teamAW = Math.floor((TABLE_W - matchNoW - courtW - timeW - SCORE_W - CROSS_RESERVE) / 2);
  return {
    matchNoDigits, courtDigits,
    style: {
      "--swiss-match-no-w": `${matchNoW}px`,
      "--swiss-court-w": `${courtW}px`,
      "--swiss-time-w": `${timeW}px`,
      "--swiss-team-a-w": `${teamAW}px`,
    } as CSSProperties,
  };
}

function groupingCard(pairing: SwissPairing, match: MatchRecord | undefined): Card {
  return {
    index: null,
    scheduledAt: match?.scheduledAt,
    row: {
      id: pairing.id,
      matchNo: pairing.matchNo === null ? null : `#${pairing.matchNo}`,
      label: pairing.label,
      context: "",
      time: pairing.time ?? "",
      court: pairing.court ?? "",
      courtName: pairing.court ?? "",
      courtNo: match?.courtNo ?? null,
      badge: pairing.walkover && (match?.teamAId == null || match?.teamBId == null)
        ? "bye" : match?.status ?? "pending",
      badgeLabel: "",
      conditional: false,
      a: { name: pairing.teamA, hint: null, teamId: match?.teamAId ?? null, winner: pairing.wonA ?? false },
      b: { name: pairing.teamB, hint: null, teamId: match?.teamBId ?? null, winner: pairing.wonB ?? false },
      score: pairing.scoreA != null && pairing.scoreB != null ? pairing.result : null,
    },
  };
}

function roundTime(round: SwissRound, matchesById: ReadonlyMap<string, MatchRecord>) {
  const first = round.pairings.reduce<MatchRecord | undefined>((earliest, pairing) => {
    const match = matchesById.get(pairing.id);
    if (!match?.scheduledAt) return earliest;
    return !earliest?.scheduledAt || Date.parse(match.scheduledAt) < Date.parse(earliest.scheduledAt) ? match : earliest;
  }, undefined);
  if (!first?.scheduledAt) return null;

  const date = calendarDateFromTimestamp(first.scheduledAt);
  return `${shortDateWithWeekday(date)}${formatScheduledTime(first)}`;
}

function scheduledInstant({ row, scheduledAt }: Card) {
  return row.badge !== "bye" && scheduledAt ? Date.parse(scheduledAt) : Infinity;
}

type RoundGroupBlock = PrintBlock & { round: Round; time: string | null; group: Group | null; key: string };

function makePages(
  source: readonly SwissRound[], matchesById: ReadonlyMap<string, MatchRecord>,
  pairings: ReadonlyMap<string, SwissPairing>,
) {
  const rounds = swissRounds(source.map(round => ({
    key: String(round.roundNo),
    title: `第 ${round.roundNo} 輪`,
    matches: round.pairings.map(pairing => groupingCard(pairing, matchesById.get(pairing.id))),
  })));

  const blocks = rounds.flatMap(({ round, groups }, roundIndex): RoundGroupBlock[] => {
    const time = roundTime(source[roundIndex], matchesById);
    if (groups.length === 0) return [{ round, time, group: null, height: 54, key: round.key }];

    const totalHeight = ROUND_HEADER_HEIGHT + (round.matches.length + groups.length) * ROW_HEIGHT;
    return groups.flatMap(group => {
      const sortedMatches = [...group.matches].sort((left, right) => {
        const leftTime = scheduledInstant(left.card);
        const rightTime = scheduledInstant(right.card);
        if (leftTime !== rightTime) return leftTime - rightTime;

        const leftNumber = pairings.get(left.card.row.id)?.matchNo ?? Number.MAX_SAFE_INTEGER;
        const rightNumber = pairings.get(right.card.row.id)?.matchNo ?? Number.MAX_SAFE_INTEGER;
        return leftNumber - rightNumber;
      });
      const chunks: RoundGroupBlock[] = [];
      for (let start = 0; start < sortedMatches.length; start += ROWS_PER_GROUP) {
        const matches = sortedMatches.slice(start, start + ROWS_PER_GROUP);
        chunks.push({
          round, time, group: { ...group, matches },
          key: `${round.key}:${group.key}:${start}`,
          height: ROW_HEIGHT * (matches.length + 1),
          table: { id: round.key, headerHeight: ROUND_HEADER_HEIGHT },
          keepTogether: totalHeight <= PAGE_BUDGET.first ? round.key : undefined,
        });
      }
      return chunks;
    });
  });

  return paginate(blocks, PAGE_BUDGET).map(page => {
    const tables = new Map<string, RoundGroupBlock[]>();
    for (const { block } of page) {
      const table = tables.get(block.round.key) ?? [];
      table.push(block);
      tables.set(block.round.key, table);
    }
    return [...tables.values()];
  });
}

function swissRange(tables: RoundGroupBlock[][], pairings: ReadonlyMap<string, SwissPairing>) {
  const numbers = tables.flatMap(blocks => blocks.flatMap(block => (block.group?.matches ?? []).flatMap(match => {
    const matchNo = pairings.get(match.card.row.id)?.matchNo;
    return matchNo == null ? [] : [matchNo];
  })));
  const rounds = `第 ${rangeText(tables[0][0].round.key, tables[tables.length - 1][0].round.key)} 輪`;
  return numbers.length ? `${rounds} · 場次 ${rangeText(Math.min(...numbers), Math.max(...numbers))}` : rounds;
}

type TableRow = { key: string; group: Group } | Group["matches"][number];
type TimeCell = { label: string; span: number };

function timeCellsFor(rows: readonly TableRow[], pairings: ReadonlyMap<string, SwissPairing>) {
  const cells = new Map<number, TimeCell>();
  const covered = new Set<number>();
  const separators = new Set<number>();
  let current: { start: number; instant: number; cell: TimeCell } | undefined;

  rows.forEach((entry, index) => {
    if ("group" in entry) return;
    const { row, scheduledAt } = entry.card;
    const time = pairings.get(row.id)?.time;
    const label = row.badge === "bye" ? "—" : (time ?? "時間未定");
    const instant = row.badge !== "bye" && time && scheduledAt ? Date.parse(scheduledAt) : NaN;
    if (current && current.instant === instant) {
      // A record heading between these matches also occupies a table row.
      for (let i = current.start + current.cell.span; i <= index; i++) covered.add(i);
      current.cell.span = index - current.start + 1;
      if (label.startsWith("約")) current.cell.label = label;
    } else {
      if (current && Number.isFinite(instant)) {
        // Put the separator on the first row after this slot, including a record heading.
        separators.add(current.start + current.cell.span);
      }
      const cell = { label, span: 1 };
      cells.set(index, cell);
      current = Number.isFinite(instant) ? { start: index, instant, cell } : undefined;
    }
  });

  return { cells, covered, separators };
}

function RoundTimeCell({ label, span }: TimeCell) {
  const estimate = label.startsWith("約 ");
  const unscheduled = label === "時間未定";
  const multiline = estimate || unscheduled;
  return (
    <td className={styles.time} rowSpan={span > 1 ? span : undefined}
      data-compact={multiline && span === 1 ? "" : undefined}>
      {multiline ? <>
        <span className={styles.timeQualifier}>{estimate ? "約" : "時間"}</span>
        <span className={estimate ? styles.timeClock : styles.timeQualifier}>{estimate ? label.slice(2) : "未定"}</span>
      </> : label}
    </td>
  );
}

function RoundTable({ blocks, pairings, columns }: {
  blocks: RoundGroupBlock[];
  pairings: ReadonlyMap<string, SwissPairing>;
  columns: ReturnType<typeof roundColumns>;
}) {
  const { round, time } = blocks[0];
  if (round.matches.length === 0) {
    return (
      <section className={styles.pending}>
        <h3 className={styles.roundHeading}>{round.title} <span>尚未抽籤</span></h3>
        <p>等待前一輪結果後配對</p>
      </section>
    );
  }

  // A rowspan cannot cross tbody boundaries. Build one body for this round on this page.
  const rows = blocks.flatMap(({ key, group }): TableRow[] => group ? [{ key, group }, ...group.matches] : []);
  const { cells, covered, separators } = timeCellsFor(rows, pairings);
  return (
    <PrintTable className={styles.table}
      style={columns.style} data-swiss-match-no-digits={columns.matchNoDigits} data-swiss-court-digits={columns.courtDigits}
      heading={<span className={styles.roundHeading}>{round.title}{time && <time>{time}</time>}</span>}
      header={<tr>
        <th scope="col" className={styles.matchNo}>場次</th>
        <th scope="col" className={styles.time}>時間</th>
        <th scope="col" className={styles.court}>場地</th>
        <th scope="col">隊伍 A</th>
        <th scope="col">隊伍 B</th>
        <th scope="col" className={styles.score}>成績</th>
      </tr>}>
      <tbody>
        {rows.map((entry, index) => {
          const separator = separators.has(index) ? "" : undefined;
          if ("group" in entry) {
            const { group, key } = entry;
            return (
              <tr key={key} className={styles.group} data-print-separator={separator}>
                <td aria-hidden="true" />
                {!covered.has(index) && <td aria-hidden="true" />}
                <th colSpan={4} scope="row">
                  <span className={styles.groupLabel}>
                    <span>{group.won} 勝 {group.lost} 敗</span>
                    <span>{group.teamCount} 隊</span>
                  </span>
                </th>
              </tr>
            );
          }
          const { card: { row }, crossGroup } = entry;
          const pairing = pairings.get(row.id);
          const cell = cells.get(index);
          return (
            <tr key={row.id} data-swiss-match={row.id} data-print-separator={separator}>
              <td className={styles.matchNo}>{row.matchNo}</td>
              {cell && <RoundTimeCell {...cell} />}
              <td className={styles.court}>{row.courtNo}</td>
              <td><span className={styles.team}><span data-winner={row.a.winner || undefined}>{truncateTeamName(row.a.name)}</span></span></td>
              <td><span className={styles.team}><span data-winner={row.b.winner || undefined}>{truncateTeamName(row.b.name)}</span>
                {crossGroup && <span className={styles.cross}>跨組</span>}</span></td>
              <td className={styles.score}>{row.badge === "bye" ? "—" : row.score && <>
                <span data-winner={row.a.winner || undefined}>{pairing?.scoreA}</span>
                {" : "}
                <span data-winner={row.b.winner || undefined}>{pairing?.scoreB}</span>
              </>}</td>
            </tr>
          );
        })}
      </tbody>
    </PrintTable>
  );
}

export function renderSwissSheet({
  section, stageMatches, tournamentName, divisionName,
}: PrintSheetProps<"swiss">): PrintSheetOutput {
  const pairings = new Map(section.rounds.flatMap(round => round.pairings.map(pairing => [pairing.id, pairing] as const)));
  const matchesById = new Map(stageMatches.map(match => [match.id, match]));
  const columnsByRound = Object.fromEntries(section.rounds.map(round => [String(round.roundNo), roundColumns(round, matchesById)]));
  const pages = makePages(section.rounds, matchesById, pairings);
  const teamCount = new Set(stageMatches.flatMap(match => [match.teamAId, match.teamBId]).filter(id => id !== null)).size;
  return {
    legacy: false,
    content: (
      <PrintDocument key={section.stage.id}>
        {pages.map((tables, index) => (
          <PrintPage key={index} eventName={tournamentName} documentName={`瑞士制對戰表 · ${divisionName}`}
            detail={`${teamCount} 隊 · ${section.rounds.length} 輪`} range={swissRange(tables, pairings)}>
            <div className={styles.rounds}>
              {tables.map(blocks => <RoundTable key={blocks[0].key} blocks={blocks} pairings={pairings}
                columns={columnsByRound[blocks[0].round.key]} />)}
            </div>
          </PrintPage>
        ))}
      </PrintDocument>
    ),
  };
}
