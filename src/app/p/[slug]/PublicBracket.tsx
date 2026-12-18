import { DrawScore } from '@/components/DrawScore';
/**
 * 賽程圖, read-only.
 *
 * Three drawings wearing one title, exactly as on the private page — an
 * elimination tree, a round-robin cross table, a list of Swiss rounds — and the
 * choice between them is `buildStageSections`'s, not this file's. Reusing that
 * module is what keeps a spectator's bracket from disagreeing with the
 * director's about who is through.
 *
 * 此 Server Component 組合 SVG／表格與 client 分頁及時間標籤；
 * client 元件會在瀏覽器端處理分頁互動與開賽時間標籤切換。
 *
 * Stages and their groups use the organizer's `StageGroupNav` (#6). A
 * round-robin group offers 圖／表／列表 (`PublicRoundRobinViews`); a single
 * elimination draw shows one round at a time on phones (`KnockoutRounds`) and
 * the full `BracketTree` from 40rem.
 */

import { StartTimingBadge } from '@/components/StartTimingBadge';
import { Badge, Icon } from '@/ds';
import { StatusBadge } from '@/components/StatusBadge';

import {
  buildStageSections,
  type CrossTable,
  type StageSection,
} from '@/app/(app)/t/[id]/bracket/model';
import { matchCourtLabel } from '@participant/model/court-label';
import { CrossTableView } from '@/app/(app)/t/[id]/bracket/CrossTableView';
import { GroupDoubleElimView } from '@/app/(app)/t/[id]/bracket/GroupDoubleElimView';
import { SwissRounds } from '@/app/(app)/t/[id]/bracket/SwissRounds';
import { BracketTree, type BracketMatchNode } from '@/components/BracketTree';
import { ROUND_ROBIN_CYCLES_ENABLED } from "@/lib/engine/round-robin-cycles";
import { rrCellStatus } from "@/components/rr-diagram-model";
import { RRDiagram } from '@/components/RRDiagram';
import { StageGroupNav } from '@/components/StageGroupNav';
import { StageGroupTabs } from '@/components/StageGroupTabs';
import { initialKnockoutRound, knockoutRoundTabs } from '@/lib/public/bracket-view';
import { drawingRoundLabel, firstRoundHasByes as anyFirstRoundByes, lastWinnersRound } from '@/lib/public/bracket-rounds';
import type { StageFormat } from '@/lib/engine';
import { parseBracketKey, type BracketRegion } from '@/lib/stages/bracket';
import { describeStageMatchKey, FORMAT_LABELS, matchNumberLabel } from '@/lib/stages/labels';
import { placementSeedsForStageData } from '@/lib/stages/propagate';
import type { StageEntryRecord } from '@/lib/stages/repository';
import { formatScheduledTime } from '@/lib/stages/schedule';
import type { MatchRecord, StageRecord } from '@/lib/stages/types';
import type { TeamRecord } from '@/lib/teams/repository';
import { KnockoutRounds } from './KnockoutRounds';
import { PublicCrossTable, PublicRoundRobinViews } from './PublicRoundRobin';
import styles from './panels.module.css';

/** What the crimson line means, said rather than left to be inferred. */
function PathLegend({ decidedBy }: { decidedBy: string | null }) {
  return (
    <p className={styles.pathLegend}>
      <span aria-hidden="true" className={styles.pathSwatch} />
      {decidedBy === null ? '目前晉級最遠的隊伍走過的路線' : `${decidedBy}奪冠走過的路線`}
    </p>
  );
}

/** One match on a phone: meta line, then each side with its score. */
/** A first-round side that walks over: the field is not a power of two (#188). */
function firstRoundHasByes(nodes: readonly BracketMatchNode[]): boolean {
  return anyFirstRoundByes(nodes.map((node) => ({ position: parseBracketKey(node.key), empty: node.a.empty || node.b.empty })));
}

/** One match on a phone. `roundName` is the tab's name for its round, when the stage is single elimination. */
function BracketMatchCard({ node, matches, stages, stageId, roundName }: {
  node: BracketMatchNode;
  matches: readonly MatchRecord[];
  stages: readonly StageRecord[];
  stageId: string;
  roundName?: string;
}) {
  const match = matches.find((item) => item.stageId === stageId && item.matchKey === node.key);
  const index = parseBracketKey(node.key)?.index;
  const matchPlace = roundName !== undefined && index !== undefined ? `${roundName} 第 ${index} 場` : describeStageMatchKey(node.key, stages, stageId);
  const matchMeta = [matchNumberLabel(match?.matchNo ?? node.matchNo), matchPlace, node.court, match ? formatScheduledTime(match) : null].filter(Boolean).join(' · ');
  const decided = node.a.won || node.b.won;
  return <div className={styles.bracketMatch} data-my-team-row>
    <div className={styles.bracketMeta}>
      {matchMeta}
      {node.actualClock != null && <span data-start-timing style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-1)' }}><Icon name="play" size={12} />實際 {node.actualClock}</span>}
      {match?.status === 'playing' && !node.voided && <StatusBadge status="live" />}
      <StartTimingBadge timing={decided ? null : node.timing ?? null} overdueWindow={node.overdueWindow ?? null} />
      {node.conditional && !node.voided ? ' · 若需要才打' : ''}
    </div>
    {[node.a, node.b].map((side, index) => <div key={index} className={`${styles.bracketSide} ${side.won ? styles.bracketWinner : ''} ${decided && !side.won ? styles.bracketLoser : ''} ${side.empty ? styles.bracketEmpty : ''}`}>
      <span data-team-id={side.teamId}>{side.won && <span className={styles.bracketWin}>✓勝 </span>}{side.name}</span><strong>{side.score ?? '—'}</strong>
    </div>)}
  </div>;
}

/** Double elimination on a phone: every round stacked, as before. */
function StackedRounds({ format, nodes, matches, stages, stageId }: {
  format: StageFormat;
  nodes: readonly BracketMatchNode[];
  matches: readonly MatchRecord[];
  stages: readonly StageRecord[];
  stageId: string;
}) {
  const lastRound = lastWinnersRound(nodes.map((node) => parseBracketKey(node.key)));
  const byes = firstRoundHasByes(nodes);
  return <>
    {Array.from(new Set(nodes.map((node) => {
      const position = parseBracketKey(node.key);
      if (!position) return null;
      return `${position.region}:${position.round}`;
    }).filter((key): key is string => key !== null))).sort((a, b) => {
      const [regionA, roundA] = a.split(':');
      const [regionB, roundB] = b.split(':');
      const order = ['winners', 'losers', 'grand_final', 'placement'];
      return order.indexOf(regionA) - order.indexOf(regionB) || Number(roundA) - Number(roundB);
    }).map((group) => {
      const [region, round] = group.split(':');
      const label = drawingRoundLabel(format, { region: region as BracketRegion, round: Number(round) }, lastRound, byes);
      return <section key={group} className={styles.mobileRound}>
        <h4 className={styles.label}>{label}</h4>
        {nodes.filter((node) => {
          const position = parseBracketKey(node.key);
          return position?.region === region && String(position.round) === round;
        }).sort((a, b) => (parseBracketKey(a.key)?.index ?? 0) - (parseBracketKey(b.key)?.index ?? 0)).map((node) =>
          <BracketMatchCard key={node.key} node={node} matches={matches} stages={stages} stageId={stageId} roundName={format === 'single_elim' ? label : undefined} />)}
      </section>;
    })}
  </>;
}

function StageBody({ section, matches, stages, basePath, viewer, formatCourt }: {
  section: StageSection; matches: readonly MatchRecord[]; stages: readonly StageRecord[];
  basePath: string; viewer: boolean; formatCourt: (courtNo: number) => string;
}) {
  switch (section.kind) {
    case 'elimination': {
      const rounds = section.stage.format === 'single_elim' ? knockoutRoundTabs(section.nodes) : [];
      const lastRound = lastWinnersRound(section.nodes.map((node) => parseBracketKey(node.key)));
      const byes = firstRoundHasByes(section.nodes);
      return (
        <>
          {section.champion !== null && (
            <p className={styles.champion}>
              <Icon name="5071-crown" size={18} color="var(--champion-gold)" />
              {section.stage.name}冠軍 · {section.champion.name}
            </p>
          )}
          {section.decided && <PathLegend decidedBy={section.champion?.name ?? null} />}
          <div className={`${styles.wideContent} ${styles.desktopBracket} ${viewer ? styles.viewerTree : ''}`} data-region-scroll={viewer || undefined} role={viewer ? 'region' : undefined} aria-label={viewer ? `${section.stage.name} 完整賽程圖，可左右及上下捲動` : undefined} tabIndex={viewer ? 0 : undefined}>
            {viewer && <p className={styles.meta}>可左右與上下捲動查看完整賽程圖。</p>}
            <BracketTree
              scroll={viewer ? 'external' : 'contained'}
              matches={section.nodes}
              caption={`${section.stage.name} 賽程圖`}
              roundHeading={section.stage.format === 'single_elim'
                ? (position) => drawingRoundLabel('single_elim', position, lastRound, byes)
                : undefined}
              regionNames={section.stage.format === 'group_double_elim' ? { winners: '勝部', losers: '敗部' } : undefined}
              footnote={
                section.stage.format === 'double_elim'
                  ? '敗部每一輪的其中一邊，由勝部同一階段落敗的隊伍遞補；勝部與敗部的冠軍在總決賽相遇。'
                  : undefined
              }
            />
          </div>
          <div className={styles.mobileBracket} aria-label={`${section.stage.name} 依輪次排列的對戰`}>
            {rounds.length > 0
              ? <KnockoutRounds ariaLabel={`${section.stage.name} 輪次`} initial={initialKnockoutRound(rounds)}
                rounds={rounds.map((round) => ({
                  id: round.id,
                  label: round.label,
                  summary: `${round.label} · ${round.nodes.length} 場`,
                  content: round.nodes.map((node) =>
                    <BracketMatchCard key={node.key} node={node} matches={matches} stages={stages} stageId={section.stage.id} roundName={round.label} />),
                }))} />
              : <StackedRounds format={section.stage.format} nodes={section.nodes} matches={matches} stages={stages} stageId={section.stage.id} />}
          </div>
        </>
      );
    }

    case 'round_robin': {
      const cycleCount = section.tables[0]?.cycleCells?.length ?? 0;
      const playable = Array.from({ length: cycleCount }, (_, index) =>
        section.tables.flatMap(({ cycleCells }) => [...(cycleCells?.[index]?.values() ?? [])]
          .flatMap(row => [...row.values()].map(rrCellStatus)).filter(status => status !== 'nop')));
      const live = playable.findIndex(cycle => cycle.includes('live'));
      const unfinished = playable.findIndex(cycle => cycle.length === 0 || cycle.includes('sched'));
      const defaultCycle = live >= 0 ? live + 1 : unfinished >= 0 ? unfinished + 1 : cycleCount;
      return (
        <div className={styles.roundRobin}>
          <p className={styles.meta}>
            「—」表示尚未比賽。可切換連線圖、交叉表或逐隊列表。
          </p>
          <StageGroupTabs
            stageId={section.stage.id}
            ariaLabel={`${section.stage.name}各組對戰表`}
            groups={section.tables.map((table) => ({ groupNo: table.groupNo, label: table.label }))}
          >
            {section.tables.map((table) => (
              <section
                key={table.groupNo}
                className={`board-block ${styles.block}`}
              >
                <h4 className={styles.label}>
                  {table.label} 組 · {table.entrants.length} 隊
                </h4>
                <PublicRoundRobinViews
                  basePath={basePath}
                  teamCount={table.entrants.length}
                  ariaLabel={`${section.stage.name} ${table.label} 組循環賽檢視`}
                  cycleDiagrams={table.cycleCells?.map((cells, index) => <RRDiagram key={index} table={{ ...table, cells }} stageName={section.stage.name} />)}
                  defaultCycle={defaultCycle}
                  diagram={<RRDiagram table={table} stageName={section.stage.name} />}
                  table={<>
                    <div className={`${styles.wideContent} ${styles.desktopCrossTable}`}>
                      {table.cycleCells
                        ? <PublicCrossTable table={table} stageName={section.stage.name} pointsToWin={section.stage.config.pointsToWin} desktop />
                        : <CrossTableView table={table} scrollLabel={viewer ? `${table.label} 組交叉表，可左右捲動` : undefined} />}
                    </div>
                    <PublicCrossTable table={table} stageName={section.stage.name} pointsToWin={section.stage.config.pointsToWin} />
                  </>}
                  list={<div className={styles.crossTeamList}>
                    {table.entrants.map((entrant) => <details key={entrant.id} className={styles.crossTeam}>
                      <summary data-my-team-row><strong data-team-id={entrant.id}>{entrant.name}</strong><span>查看對戰<Icon name="5071-chevron-down" size={16} /></span></summary>
                      <ul>{table.entrants.filter((opponent) => opponent.id !== entrant.id).map((opponent) => {
                        const cell = table.cells.get(entrant.id)?.get(opponent.id);
                        const matchLabel = cell === undefined ? null : matchNumberLabel(cell.matchNo);
                        return <li key={opponent.id} className={cell?.status === 'live' ? 'bocce-live-cell' : undefined} data-my-team-row><span data-team-id={opponent.id}>{opponent.name}</span><strong style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 'var(--space-1)' }}>{cell?.status === 'done' && cell.outcome === 'draw' ? <>{matchLabel && `${matchLabel} · `}<DrawScore score={cell.text} draw /></> : [matchLabel, cell?.text ?? '—'].filter(Boolean).join(' · ')}{cell?.status === 'live' && <StatusBadge status="live" />}<StartTimingBadge timing={cell?.timing ?? null} overdueWindow={cell?.overdueWindow ?? null} /></strong></li>;
                      })}</ul>
                    </details>)}
                  </div>}
                />
              </section>
            ))}
          </StageGroupTabs>
        </div>
      );

    }
    case 'group_double_elim':
      return (
        <GroupDoubleElimView
          viewer={viewer}
          stageId={section.stage.id}
          groups={section.groups}
          stageName={section.stage.name}
          matches={matches.filter((match) => match.stageId === section.stage.id)}
          formatCourt={formatCourt}
        />
      );

    case 'swiss':
      return <SwissRounds viewer={viewer} rounds={section.rounds} />;

    case 'empty':
      return <p className={styles.meta}>這個階段尚未產生賽程。</p>;
  }
}

export interface PublicBracketProps {
  viewer?: boolean;
  now?: Date | null;
  /** The board's path, which keys the remembered 圖／表／列表 choice. */
  basePath: string;
  stages: readonly StageRecord[];
  matches: readonly MatchRecord[];
  teams: readonly TeamRecord[];
  entries: readonly StageEntryRecord[];
  courtNames?: ReadonlyMap<number, string | null>;
}

/** The shared bracket model also supplies organizer and print views. */
function withPublicCourts(section: StageSection, labels: ReadonlyMap<string, string>): StageSection {
  const withCourt = <T extends { court?: string }>(item: T): T => {
    const court = item.court === undefined ? undefined : labels.get(item.court);
    return court === undefined ? item : { ...item, court };
  };
  const mapCells = (grid: CrossTable['cells']): CrossTable['cells'] =>
    new Map(Array.from(grid, ([team, row]) => [team, new Map(Array.from(row, ([opponent, cell]) => [opponent, withCourt(cell)]))]));
  switch (section.kind) {
    case 'elimination':
      return { ...section, nodes: section.nodes.map(withCourt) };
    case 'group_double_elim':
      return { ...section, groups: section.groups.map((group) => ({ ...group, nodes: group.nodes.map(withCourt) })) };
    case 'swiss':
      return { ...section, rounds: section.rounds.map((round) => ({ ...round, pairings: round.pairings.map(withCourt) })) };
    case 'round_robin':
      return { ...section, tables: section.tables.map((table) => ({ ...table, cells: mapCells(table.cells), cycleCells: table.cycleCells?.map(mapCells) })) };
    case 'empty':
      return section;
  }
}

export function PublicBracket(props: PublicBracketProps) {
  if (props.matches.length === 0) {
    return <p className={styles.meta}>賽程尚未產生，因此尚無對戰圖。</p>;
  }

  const formatCourt = (courtNo: number) => matchCourtLabel(courtNo, props.courtNames?.get(courtNo), '');
  const courtLabels = new Map<string, string>();
  for (const { courtNo } of props.matches) {
    if (courtNo !== null) courtLabels.set(`場地 ${courtNo}`, formatCourt(courtNo));
  }
  const sections = buildStageSections({
    stages: props.stages,
    matches: props.matches,
    teamNames: new Map(props.teams.map((team) => [team.id, team.name])),
    teamOrder: props.teams.map((team) => team.id),
    placementSeedsByStage: placementSeedsForStageData(props.entries, props.teams),
  }, props.now ?? null, { includeRoundRobinCycles: ROUND_ROBIN_CYCLES_ENABLED }).map((section) => withPublicCourts(section, courtLabels));

  return (
    <div className={styles.panel}>
      <StageGroupNav stages={sections.map((section) => ({
        id: section.stage.id,
        label: `${section.stage.name} · ${FORMAT_LABELS[section.stage.format]}`,
        groups: section.kind === 'round_robin'
          ? section.tables.map((table) => ({ groupNo: table.groupNo, label: table.label }))
          : section.kind === 'group_double_elim'
            ? section.groups.map((group) => ({ groupNo: group.groupNo, label: group.label }))
            : [],
      }))}>
        {sections.map((section) => (
          <section
            key={section.stage.id}
            className={`board-stage ${styles.stage}`}
          >
            <div className={styles.stageHeader}>
              <h3 className={styles.stageTitle}>{section.stage.name}</h3>
              <Badge tone="neutral">{FORMAT_LABELS[section.stage.format]}</Badge>
            </div>

            <StageBody viewer={props.viewer ?? false} section={section} matches={props.matches} stages={props.stages} basePath={props.basePath} formatCourt={formatCourt} />
          </section>
        ))}
      </StageGroupNav>
    </div>
  );
}
