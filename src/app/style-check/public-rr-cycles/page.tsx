import { buildStageSections, type CrossTable } from '@/app/(app)/t/[id]/bracket/model';
import { RRDiagram } from '@/components/RRDiagram';
import { PublicCrossTable, PublicRoundRobinViews } from '@/app/p/[slug]/PublicRoundRobin';
import { PhoneBoard } from '@/app/p/[slug]/phone/PhoneBoard';
import { PhoneLiveProvider } from '@/app/p/[slug]/phone/live-context';
import phoneStyles from '@/app/p/[slug]/phone/phone.module.css';
import { toBoardPublicSnapshot } from '@/lib/board/public-shape';
import { buildOpsView } from '@/lib/board/ops-model';
import { roundRobinCycleFixture } from '../organizer-v2/round-robin-cycles/fixture';
import { BoardSpecimen } from './BoardSpecimen';
import styles from './specimen.module.css';

const path = '/style-check/public-rr-cycles';

export default async function PublicRoundRobinSpecimen({ searchParams }: {
  searchParams: Promise<{ surface?: string; cycles?: string; phase?: string; teams?: string }>;
}) {
  const { surface, cycles, phase, teams } = await searchParams;
  const count = cycles === '4' ? 4 : cycles === '3' ? 3 : cycles === '1' ? 1 : 2;
  const allDone = phase === 'all-done' || count === 4;
  const { snapshot, ops, stage, rounds } = roundRobinCycleFixture(teams === '6' ? 6 : count === 4 ? 4 : 3, 1, 'all-done');
  const matchesByCycle = Array.from({ length: count }, (_, cycle) => snapshot.matches.map((match, index) => {
    const playing = !allDone && cycle === 1 && index === 0;
    const done = allDone || cycle === 0;
    const swap = cycle % 2 === 1;
    return {
      ...match,
      id: `${match.id}-cycle-${cycle + 1}`,
      matchKey: match.matchKey.replace(/:r\d+:/, `:r${match.roundNo + cycle * rounds}:`),
      roundNo: match.roundNo + cycle * rounds,
      matchNo: cycle * snapshot.matches.length + index + 1,
      teamAId: swap ? match.teamBId : match.teamAId,
      teamBId: swap ? match.teamAId : match.teamBId,
      status: done ? 'done' as const : playing ? 'playing' as const : 'pending' as const,
      scoreA: done ? 13 : playing ? 6 : null,
      scoreB: done ? cycle + 3 : playing ? 4 : null,
    };
  }));
  const defaultCycle = allDone ? count : Math.min(2, count);

  if (surface === 'phone' || surface === 'board') {
    const source = { ...snapshot, matches: matchesByCycle.flat() };
    const cycleById = new Map(matchesByCycle.flatMap((matches, cycle) => matches.map(match => [match.id, cycle + 1] as const)));
    const base = toBoardPublicSnapshot(source, ops);
    const wire = count === 1 ? base : {
      ...base,
      stages: base.stages.map(stage => ({ ...stage, cycles: count })),
      matches: base.matches.map(match => ({ ...match, cycleNo: cycleById.get(match.id) })),
    };
    if (surface === 'board') {
      const chart = buildOpsView(source, ops, undefined, wire).charts?.[0];
      return <main data-public-rr-specimen className={`${styles.specimen} ${styles.board}`}><BoardSpecimen chart={chart} /></main>;
    }
    return <main data-public-rr-specimen className={`${styles.specimen} ${styles.phone} public-board ${phoneStyles.on}`}>
      <PhoneLiveProvider>
        <PhoneBoard snapshot={wire} view="bracket" hrefs={{ now: path, schedule: path, bracket: path, standings: path, info: path }} />
      </PhoneLiveProvider>
    </main>;
  }

  const tables = matchesByCycle.flatMap(matches => buildStageSections({
    stages: [stage], matches, teamNames: new Map(snapshot.teams.map(team => [team.id, team.name])),
    teamOrder: snapshot.teams.map(team => team.id),
  }).flatMap(section => section.kind === 'round_robin' ? section.tables : []));
  const table: CrossTable = count === 1 ? tables[0] : { ...tables[0], cycleCells: tables.map(entry => entry.cells) };
  return <main data-public-rr-specimen className={`${styles.specimen} ${styles.desktop}`}>
    <PublicRoundRobinViews basePath={path} teamCount={table.entrants.length} ariaLabel="賽程圖顯示方式"
      defaultCycle={defaultCycle}
      cycleDiagrams={table.cycleCells?.map((cells, index) => <RRDiagram key={index} table={{ ...table, cells }} stageName={stage.name} />)}
      diagram={<RRDiagram table={table} stageName={stage.name} />} list={null} table={<PublicCrossTable desktop table={table} stageName={stage.name} pointsToWin={stage.config.pointsToWin} />} />
  </main>;
}
