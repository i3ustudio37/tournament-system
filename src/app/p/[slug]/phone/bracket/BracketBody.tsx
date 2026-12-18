'use client';

import { TeamPanelProvider } from '../info/TeamPanel';

import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import type { PublicTournamentV1 } from '@contract/v1';
import { buildCharts, type StageChart } from '@participant/model/bracket';
import { divisionChipMode, filterByDivision, tabDivision } from '@participant/model/filter';
import { defaultStage } from '@participant/model/roundRobinLayout';
import { roundRobinCycles } from '@participant/model/roundRobinCycles';
import { buildRankDivisions } from '@participant/model/rankView';
import { buildLookup, buildRoster, buildStandings } from '@participant/model/view';
import { useTeamFollows } from '../info/team-follows';
import { Empty } from '../now/parts';
import { usePhoneChrome } from '../PhoneChrome';
import { CapsuleHost } from '../Capsules';
import { DivisionChips, type DivisionHrefs } from '../schedule/DivisionChips';
import { parseStageParam, rememberedStage, rememberStage, withStageParam } from './bracket-param';
import { EliminationBracket } from './EliminationBracket';
import { MobileControls, type BracketControls } from './MobileControls';
import { RoundRobinChart } from './RoundRobinChart';
import { SwissChart } from './SwissChart';
import { useBracketWide } from './useBracketWide';
import styles from './bracket.module.css';

/**
 * 手機寬的「賽程圖」分頁（同 App 賽事頁 bracket 分支）：組別 chip（沒有「全部組別」）、階段選擇，然後是循環賽圖／表、
 * 淘汰賽樹或瑞士制逐輪。沒有輪詢或計時器。階段記在網址 `?stage=`（只改網址、不重新請求頁面；換組別時 chip 連結不帶它，所以會清掉）；
 * 網址沒帶時，換到別的分頁再回來停在剛才看的階段（同 App）。圖／表的選擇記在瀏覽器（同 App 的 key）。
 */
function BracketBodyContent({ snapshot, divisionId = null, divisionHrefs = null, standingsHref }: {
  snapshot: PublicTournamentV1;
  /** 網址選的組別（`null` = 沒選，用第一個組別）。 */
  divisionId?: string | null;
  /** 組別 chip 的網址；沒給就不畫 chip 列。 */
  divisionHrefs?: DivisionHrefs | null;
  /** 排名面板「前往排名分頁」要去的網址。 */
  standingsHref: string;
}) {
  const searchParams = useSearchParams();
  const wide = useBracketWide();
  const { collapsed } = usePhoneChrome();
  const search = searchParams?.toString() ?? '';
  const urlStage = parseStageParam(searchParams?.get('stage'));
  // 選的當下先記在這裡，等 Next 同步完網址再以網址為準。
  const [picked, setPicked] = useState<{ stage: string; from: string } | null>(null);
  const lookup = useMemo(() => buildLookup(snapshot), [snapshot]);
  const currentDivision = tabDivision(snapshot, { tab: 'bracket', divisionId, info: 'format' });
  const tournament = snapshot.tournament.code;
  const requested = picked !== null && picked.from === search ? picked.stage : urlStage ?? rememberedStage(tournament, currentDivision);
  const shown = useMemo(() => filterByDivision(snapshot, currentDivision), [snapshot, currentDivision]);
  const charts = useMemo<StageChart[]>(
    () => buildCharts(shown, lookup).map((chart) => ({ ...chart, title: shown.stages.find((stage) => stage.id === chart.key)?.name ?? chart.title })),
    [shown, lookup],
  );
  const roster = useMemo(() => buildRoster(shown, lookup).flatMap((division) => division.teams), [shown, lookup]);
  const standings = useMemo(() => buildStandings(shown, lookup), [shown, lookup]);
  const ranks = useMemo(() => buildRankDivisions(shown), [shown]);
  const { followed, toggle } = useTeamFollows(snapshot);
  const chart = charts.find((item) => item.key === requested) ?? charts.find((item) => item.key === defaultStage(charts));
  const chartKey = chart?.key ?? null;

  useEffect(() => {
    if (chartKey !== null) rememberStage(tournament, currentDivision, chartKey);
  }, [tournament, currentDivision, chartKey]);

  const chips = divisionChipMode('bracket', 'format') !== 'none' && divisionHrefs !== null;
  // 循環賽圖、淘汰賽樹撐滿可視高度（整頁不捲動）；瑞士制、空狀態照內容長。
  const fill = chart !== undefined && (chart.kind === 'round_robin' ? chart.groups.length > 0 : chart.kind === 'swiss' ? chart.rounds.length > 0 : chart.sections.length > 0);

  function select(stage: string) {
    const href = withStageParam(`${window.location.pathname}${window.location.search}`, stage);

    // 傳 null：帶 Next 自己的 state 時 Next 不會同步 useSearchParams。
    window.history.replaceState(null, '', `${href}${window.location.hash}`);
    setPicked({ stage, from: search });
  }

  const stageControl = null;
  const renderControls = chart === undefined ? undefined : (controls: BracketControls) =>
    <MobileControls key={chart.key} charts={charts} chart={chart} onStageChange={select} wide={wide} followed={followed} floating={!wide && collapsed} {...controls} />;

  return (
    <div className={styles.body} data-phone-bracket data-wide={wide || undefined} data-mobile={wide ? undefined : ''} data-collapsed={(!wide && collapsed) || undefined} data-fill={fill ? '' : undefined}>
      <CapsuleHost>
      {chips && <DivisionChips edgeHint dots snapshot={snapshot} divisionId={currentDivision} hrefs={divisionHrefs} includeAll={false} carryInfo />}
      {chart === undefined
        ? <Empty>賽程圖尚未產生。</Empty>
        : chart.kind === 'round_robin' && chart.groups.length > 0
          ? <RoundRobinChart snapshot={snapshot} key={`${currentDivision ?? 'all'}:${chart.key}`} groups={chart.groups} cycles={roundRobinCycles(shown, lookup, chart) ?? undefined} wide={wide} stageControl={stageControl} renderControls={renderControls} followed={followed} roster={roster} standings={standings} standingsHref={standingsHref} onToggleTeam={toggle} />
          : (
            <>
              {chart.kind !== 'swiss' && (chart.kind !== 'elimination' || chart.sections.length === 0) ? renderControls?.({}) : null}
              {chart.kind === 'round_robin' || (chart.kind === 'elimination' && chart.sections.length === 0)
                ? <Empty>賽程圖尚未產生。</Empty>
                : chart.kind === 'elimination'
                  ? <EliminationBracket key={`${currentDivision ?? 'all'}:${chart.key}`} chart={chart} wide={wide} followed={followed} renderControls={renderControls} controlsFloating={!wide && collapsed} multiStage={charts.length > 1}
                      bronzeId={shown.matches.find((match) => match.stageId === chart.key && match.matchKey === 'pl:p3-4')?.id}
                      rankGroups={ranks.flatMap((division) => division.stages).find((stage) => stage.id === chart.key)?.groups} />
                  : <SwissChart key={`${currentDivision ?? 'all'}:${chart.key}`} rounds={chart.rounds} followed={followed} renderControls={renderControls!} wide={wide}
                        table={standings.find((table) => table.key === `${chart.key}:all`) ?? standings.find((table) => table.key.startsWith(`${chart.key}:`))} />}
            </>
          )}
      </CapsuleHost>
    </div>
  );
}

export function BracketBody(props: Parameters<typeof BracketBodyContent>[0]) {
  return <TeamPanelProvider snapshot={props.snapshot}><BracketBodyContent {...props} /></TeamPanelProvider>;
}
