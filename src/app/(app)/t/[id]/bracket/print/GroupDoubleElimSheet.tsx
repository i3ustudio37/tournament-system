import type { BracketSide } from "@/components/BracketTree";
import { MatchBox, PlaceBox, PrintPage } from "@/ds";
import { PrintDocument } from "@/lib/print/PrintDocument";
import { rangeText } from "@/lib/print/page-range";
import { formatScheduledTime } from "@/lib/stages/schedule";
import type { MatchRecord } from "@/lib/stages/types";
import {
  buildGroupDoubleElimPrintDiagram, groupDoubleElimPrintPages,
} from "../group-double-elim-print-model";
import type { GroupEliminationBracket } from "../model";
import type { PrintSheetProps, PrintSheetOutput } from "./types";
import styles from "./GroupDoubleElimSheet.module.css";

const GROUP_WIDTH = 494;
const GROUP_HEIGHT = 292;
const PAGE_WIDTH = 1027;
const MATCH_HALF_HEIGHT = 27;
const PLACE_HALF_HEIGHT = 17;

function printMatchTeam(team: BracketSide, seeds: ReadonlyMap<string, number>) {
  if (!team.teamId && team.name !== "輪空" && team.name !== "不用打") return null;
  return {
    name: team.name,
    seed: team.teamId ? seeds.get(team.teamId) : null,
    score: team.score,
    winner: team.won,
  };
}

function PrintableGroupBracket({ group, matchesByKey, columns, rows }: {
  group: GroupEliminationBracket;
  matchesByKey: ReadonlyMap<string, MatchRecord>;
  columns: 1 | 2;
  rows: 1 | 2;
}) {
  const diagram = buildGroupDoubleElimPrintDiagram(group);
  const scale = Math.min(1, (columns === 2 ? GROUP_WIDTH : PAGE_WIDTH) / diagram.width,
    GROUP_HEIGHT * (rows === 1 ? 2 : 1) / diagram.height);

  return (
    <section className={styles.group} data-print-group={group.label} style={{ height: diagram.height * scale }}>
      <div className={styles.diagram} style={{ width: diagram.width, height: diagram.height, transform: `scale(${scale})` }}>
        <header className={styles.groupHeader}>
          <h3>{group.label} 組</h3>
          {diagram.headingsTop.map(({ x, label }) => (
            <span className={styles.heading} key={x} style={{ left: x }}>{label}</span>
          ))}
        </header>
        <svg className={styles.paths} aria-hidden="true">
          {diagram.paths.map((path, index) => <path key={index} d={path} />)}
        </svg>
        {diagram.headings.map(({ x, y, label }) => (
          <span key={`${x}:${y}`} className={styles.heading} style={{ left: x, top: y }}>{label}</span>
        ))}
        {diagram.matches.map(({ node, x, y }) => {
          const match = matchesByKey.get(node.key);
          const metadata = [
            node.matchNo === null ? null : `#${node.matchNo}`,
            match && formatScheduledTime(match),
            match?.courtNo == null ? null : `場地 ${match.courtNo}`,
          ].filter(Boolean).join(" · ");
          return (
            <div key={node.key} className={styles.match} data-group-match={node.key} style={{ left: x, top: y - MATCH_HALF_HEIGHT }}>
              <span className={styles.metadata}>{metadata}</span>
              <MatchBox className={styles.matchBox} teams={[printMatchTeam(node.a, diagram.seedByTeam), printMatchTeam(node.b, diagram.seedByTeam)]} />
              {diagram.dropped[node.key] && <span className={styles.source}>{diagram.dropped[node.key]}</span>}
            </div>
          );
        })}
        {diagram.places.map(({ x, y, label, name }) => (
          <PlaceBox key={label} className={styles.place} style={{ left: x, top: y - PLACE_HALF_HEIGHT }}
            label={<span className={styles.metadata}>{label}</span>}>
            {name}
          </PlaceBox>
        ))}
      </div>
    </section>
  );
}

export function renderGroupDoubleElimSheet({
  section, stageMatches, tournamentName, divisionName,
}: PrintSheetProps<"group_double_elim">): PrintSheetOutput {
  const pages = groupDoubleElimPrintPages(section.groups);
  const matchesByKey = new Map(stageMatches.map(match => [match.matchKey, match]));
  const entrantCounts = new Set(section.groups.map(group => group.entrantCount));
  const entrants = section.groups[0]?.entrantCount ?? 0;
  const advance = section.groups[0]?.advanceCount ?? 0;
  const groupCount = `${section.groups.length} 組` + (entrantCounts.size === 1 && entrants > 0 ? ` × ${entrants} 隊` : "");
  const detail = [section.stage.name, groupCount, advance > 0 ? `每組前 ${advance} 名晉級` : null, "不打冠軍賽"]
    .filter(Boolean).join(" · ");
  const columns = section.groups.every(group => group.nodes.length <= 5) ? 2 : 1;

  return {
    legacy: false,
    content: (
      <PrintDocument key={section.stage.id} orientation="landscape">
        {pages.map((groups, index) => (
          <PrintPage key={index} className={styles.page} eventName={tournamentName}
            documentName={`小組雙敗淘汰賽程圖 · ${divisionName}`} detail={detail}
            range={groups.length ? `${rangeText(groups[0].label, groups[groups.length - 1].label)} 組` : undefined}>
            <div className={styles.grid} data-columns={columns}>
              {groups.map(group => (
                <PrintableGroupBracket key={group.groupNo} group={group} matchesByKey={matchesByKey} columns={columns}
                  rows={groups.length > columns ? 2 : 1} />
              ))}
            </div>
          </PrintPage>
        ))}
      </PrintDocument>
    ),
  };
}
