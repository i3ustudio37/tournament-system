'use client';

import type { PublicTournamentV1 } from '@contract/v1';
import { roundRobinGroupTitle, roundRobinGroupWatermark } from '@participant/model/roundRobinWatermark';
import { ChartPageDots } from './ChartPageDots';
import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type UIEvent } from 'react';
import type { RoundRobinCycles } from '@participant/model/roundRobinCycles';
import { cycleLabel } from '@/app/(app)/t/[id]/bracket/RoundRobinCycleScore';
import type { RoundRobinGroup } from '@participant/model/bracket';
import type { RosterTeam, StandingsTable } from '@participant/model/view';
import { TeamSheet } from '../info/RosterSection';
import { Segmented } from '../Capsules';
import { standingsTargetHref } from '../standings-target';
import { useElementHeight } from '../standings/RankCard';
import { Action } from './Action';
import { Fullscreen } from './Fullscreen';
import type { BracketControls } from './MobileControls';
import { useStoredMode, writeMode, type RoundRobinMode } from './mode-store';
import { RoundRobinDiagram, RoundRobinLegend } from './RoundRobinDiagram';
import { MatchPanel, RankPanel } from './RoundRobinPanels';
import { cycleRowHeight, RoundRobinTable, roundRobinFullLayout } from './RoundRobinTable';
import { useRestoreFocus } from './useRestoreFocus';
import styles from './bracket.module.css';

/** 翻頁時兩張卡片之間的間距（同 App `GAP`）。 */
const GAP = 12;

type Ordered = RoundRobinGroup & { chip: string | null };

function Hint() {
  return <div className={styles.hint}><p>隊伍較多，請切換到「表」</p></div>;
}

/** 一組一張卡：頂列「排名」「全螢幕」，內容是圖或表；表放不下時底部漸層，點它開全螢幕。 */
function GroupCard({ group, mode, followed, onRank, onFull, onMatch, onTeam, cycleGroups, diagramGroup, onPair }: {
  group: Ordered;
  mode: RoundRobinMode;
  cycleGroups?: RoundRobinGroup[];
  diagramGroup?: RoundRobinGroup;
  onPair: (row: number, column: number, trigger: HTMLElement) => void;
  followed: ReadonlySet<string>;
  onRank: (key: string, trigger: HTMLElement) => void;
  onFull: (key: string, trigger: HTMLElement) => void;
  onMatch: (matchId: string) => void;
  onTeam: (teamId: string) => void;
}) {
  const body = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLDivElement>(null);
  const legendSlot = useRef<HTMLDivElement>(null);
  const [legendBelow, setLegendBelow] = useState(true);
  const height = useElementHeight(body);
  const overflowing = mode === 'table' && height !== null && 32 + group.teams.length * (cycleGroups ? cycleRowHeight(cycleGroups.length) : 44) > height;
  const title = roundRobinGroupTitle(group);
  const showDiagram = mode === 'diagram' && group.teams.length < 6;
  const label = !(showDiagram && roundRobinGroupWatermark(group)) && (group.chip || showDiagram)
    ? (showDiagram ? title : group.chip ? `${group.chip} 組` : group.title)
    : null;
  const hasInlineLegend = showDiagram && !label;

  useLayoutEffect(() => {
    const header = head.current;
    // 量圖例本身的寬度，換到下一列後也能用同一個尺寸判斷是否放得回去。
    const legend = legendSlot.current?.firstElementChild;
    const rank = header?.firstElementChild, full = header?.lastElementChild;
    if (!hasInlineLegend || !header || !legend || !rank || !full) return;
    const measure = () => {
      const gap = Number.parseFloat(getComputedStyle(header).columnGap) || 0;
      const requiredWidth = rank.getBoundingClientRect().width + legend.getBoundingClientRect().width + full.getBoundingClientRect().width + 2 * gap;
      setLegendBelow(requiredWidth > header.getBoundingClientRect().width);
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    for (const element of [header, rank, legend, full]) observer?.observe(element);
    window.addEventListener('resize', measure);
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure); };
  }, [hasInlineLegend]);

  return (
    <section className={styles.card} aria-label={title} data-rr-card={group.key}>
      <div ref={head} className={hasInlineLegend ? `${styles.cardHead} ${styles.compactDiagramHead}` : styles.cardHead} data-legend-below={hasInlineLegend && legendBelow || undefined}>
        <Action label="排名" onClick={(event) => onRank(group.key, event.currentTarget)} />
        {label ? <h2 className={styles.groupTitle}>{label}</h2> : hasInlineLegend && <div ref={legendSlot} className={styles.compactLegendSlot} data-rr-header-legend><RoundRobinLegend /></div>}
        {(mode === 'table' || group.teams.length < 6) && <Action label="全螢幕" onClick={(event) => onFull(group.key, event.currentTarget)} />}
      </div>
      {label && showDiagram && <div className={styles.compactLegendFallback} data-rr-header-legend><RoundRobinLegend /></div>}
      <div ref={body} className={styles.cardBody}>
        {mode === 'diagram'
          ? group.teams.length >= 6 ? <Hint /> : <RoundRobinDiagram group={diagramGroup ?? group} followed={followed} onMatch={onMatch} onTeam={onTeam} legend={false} />
          : <RoundRobinTable group={group} followed={followed} full={false} compact cycles={cycleGroups} onPair={onPair} onMatch={onMatch} onTeam={onTeam} />}
        {overflowing && <button type="button" className={styles.fade} aria-label="展開完整表格" onClick={(event) => onFull(group.key, event.currentTarget)} />}
      </div>
    </section>
  );
}

/** 寬版循環卡先保留完整表格，比較兩種排法後選較大的正方形圖，至少300。 */
export function wideRoundRobinCardLayout({ width, height, nameWidth, cellWidth, teams, headerHeight = 32, rowHeight = 44, gap = 24 }: {
  width: number; height: number; nameWidth: number; cellWidth: number; teams: number;
  headerHeight?: number; rowHeight?: number; gap?: number;
}) {
  const tableMinWidth = nameWidth + cellWidth * teams;
  const tableHeight = headerHeight + rowHeight * teams;
  const side = Math.min(Math.max(0, width - tableMinWidth - gap), Math.max(0, height));
  const vertical = Math.min(width, height - tableHeight - gap);
  const stacked = vertical > side;
  const diagramSize = Math.max(300, stacked ? vertical : side);
  const tableWidth = stacked ? width : width - diagramSize - gap;
  return { stacked, diagramSize, tableMinWidth, tableWidth, contentHeight: stacked ? diagramSize + gap + tableHeight : Math.max(diagramSize, tableHeight),
    table: { nameWidth, cellWidth: (tableWidth - nameWidth) / Math.max(1, teams), headerHeight, rowHeight, tableWidth, tableHeight, scroll: false } };
}

/** 只在寬版少於6隊時掛載，量測文字與dock空間，手機和純表路徑維持原版。 */
function WideGroupCard({ group, followed, onRank, onFull, onMatch, onTeam, cycleGroups, diagramGroup, onPair }: Omit<Parameters<typeof GroupCard>[0], 'mode'>) {
  const card = useRef<HTMLElement>(null), head = useRef<HTMLDivElement>(null), content = useRef<HTMLDivElement>(null), probe = useRef<HTMLDivElement>(null);
  const [measured, setMeasured] = useState<{ width: number; height: number; nameWidth: number; cellWidth: number; nameFont: number; scoreFont: number; nodeFont: number } | null>(null);
  useLayoutEffect(() => {
    if (!card.current || !content.current || !probe.current) return;
    const root = card.current, area = content.current, sample = probe.current;
    const dock = document.querySelector<HTMLElement>('[data-phone-dock]');
    const measure = () => {
      const style = getComputedStyle(root), names = [...sample.querySelectorAll<HTMLElement>('[data-measure-name]')], scores = [...sample.querySelectorAll<HTMLElement>('[data-measure-score]')];
      if (!names.length || !scores.length) return;
      const number = (value: string) => Number.parseFloat(value) || 0;
      const bell = dock?.querySelector('[data-phone-bell]');
      const bottom = Math.min(window.innerHeight, (bell ?? dock)?.getBoundingClientRect().top ?? window.innerHeight);
      const nameFont = number(getComputedStyle(names[0]).fontSize), scoreFont = number(getComputedStyle(scores[0]).fontSize);
      const nameCell = area.querySelector<HTMLElement>('[role="rowheader"]'), button = nameCell?.querySelector<HTMLElement>('button');
      const seed = button?.querySelector<HTMLElement>('[class*="seed"]');
      const padding = nameCell ? number(getComputedStyle(nameCell).paddingLeft) + number(getComputedStyle(nameCell).paddingRight) : 8;
      const seedWidth = seed?.getBoundingClientRect().width || 20, buttonGap = button ? number(getComputedStyle(button).gap) : 4;
      const width = area.clientWidth;
      if (width <= 0) return;
      const next = { width, height: Math.max(0, bottom - area.getBoundingClientRect().top - window.scrollY - number(style.paddingBottom) - number(style.borderBottomWidth)),
        nameWidth: Math.ceil(Math.max(0, ...names.map((name) => name.getBoundingClientRect().width)) + seedWidth + buttonGap + padding),
        cellWidth: Math.ceil(Math.max(32, ...scores.map((score) => score.getBoundingClientRect().width + 8))), nameFont, scoreFont,
        nodeFont: seed ? number(getComputedStyle(seed).fontSize) : nameFont };
      setMeasured((previous) => previous && Object.keys(next).every((key) => previous[key as keyof typeof next] === next[key as keyof typeof next]) ? previous : next);
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    for (const element of [root, head.current, dock, sample]) if (element) observer?.observe(element);
    const mutation = typeof MutationObserver === 'undefined' ? null : new MutationObserver(measure);
    if (dock) mutation?.observe(dock, { childList: true, subtree: true });
    let active = true;
    document.fonts?.ready.then(() => { if (active) measure(); });
    window.addEventListener('resize', measure);
    return () => { active = false; observer?.disconnect(); mutation?.disconnect(); window.removeEventListener('resize', measure); };
  }, [group]);
  const layout = measured ? wideRoundRobinCardLayout({
    ...measured, teams: group.teams.length, rowHeight: cycleGroups && cycleRowHeight(cycleGroups.length),
  }) : null;
  const scores = [...new Set(['進行中', '13:13', ...group.cells.flat().flatMap((cell) => cell ? [cell.text.replaceAll(' ', '')] : [])])];
  const contentStyle = layout ? { '--rr-diagram-size': `${layout.diagramSize}px`, '--rr-table-width': `${layout.tableWidth}px` } as CSSProperties : undefined;
  const diagramSpan = layout && measured ? (layout.stacked ? Math.round((measured.width + layout.diagramSize) / 2) : layout.diagramSize) : undefined;
  return <section ref={card} className={`${styles.card} ${styles.wideCard}`} aria-label={roundRobinGroupTitle(group)} data-rr-card={group.key} data-wide-adaptive>
    <div ref={head} className={styles.cardHead}>
      <div className={styles.wideHeadDiagram} data-stacked={layout?.stacked || undefined} style={diagramSpan ? { ['--rr-diagram-span' as string]: `${diagramSpan}px` } : undefined}>
        {!roundRobinGroupWatermark(group) ? <h2 className={styles.groupTitle}>{roundRobinGroupTitle(group)}</h2> : null}
        <RoundRobinLegend />
      </div>
      <div className={styles.wideActions}><Action label="全螢幕" onClick={(event) => onFull(group.key, event.currentTarget)} /><Action label="排名" onClick={(event) => onRank(group.key, event.currentTarget)} /></div>
    </div>
    <div ref={content} className={styles.wideContent} data-rr-adaptive-content data-stacked={layout?.stacked || undefined} style={contentStyle}>
      <div className={styles.wideDiagram} data-rr-diagram><RoundRobinDiagram group={diagramGroup ?? group} followed={followed} onMatch={onMatch} onTeam={onTeam} legend={false}
        size={layout?.diagramSize} textLimits={measured ? { name: measured.nameFont * 1.2, score: measured.scoreFont * 1.2, node: measured.nodeFont * 1.2 } : undefined} /></div>
      <div className={styles.wideTable}><RoundRobinTable group={group} followed={followed} full={false} cycles={cycleGroups} onPair={onPair} layout={layout?.table} onMatch={onMatch} onTeam={onTeam} /></div>
    </div>
    <div ref={probe} className={styles.wideMeasure} aria-hidden="true" inert>
      {group.teams.map((team) => <span key={team.teamId} className={styles.teamName} data-measure-name>{team.name}</span>)}
      {scores.map((score) => <span key={score} className={styles.scoreText} data-measure-score>{score}</span>)}
    </div>
  </section>;
}

/**
 * 循環賽圖（同 App `RoundRobinChart`）：階段控制與「圖／表」在同一列，組字母 chip（有追蹤隊的組排最前、右上藍點）
 * 與橫向分頁的卡片雙向同步；點邊、格子開比賽面板，點頂點、隊名開隊伍面板，「排名」開這一組的積分榜。
 * 手機高度由外層給；寬版少於6隊量測表格與dock空間決定圖大小，沒有計時器。
 */
export function RoundRobinChart({ snapshot, groups, wide = false, stageControl, renderControls, followed, roster, standings, standingsHref, onToggleTeam, cycles }: {
  snapshot?: PublicTournamentV1;
  groups: RoundRobinGroup[];
  cycles?: RoundRobinCycles;
  wide?: boolean;
  stageControl: ReactNode;
  renderControls?: (controls: BracketControls) => ReactNode;
  followed: ReadonlySet<string>;
  roster: RosterTeam[];
  standings: StandingsTable[];
  /** 排名面板的「前往排名分頁」。 */
  standingsHref: string;
  /** 追蹤或取消；回傳失敗原因（例如超過上限）。 */
  onToggleTeam: (teamId: string) => string | null;
}) {
  const ordered = useMemo<Ordered[]>(() => groups
    .map((group) => ({ ...group, chip: groups.length > 1 ? (group.groupLabel ?? group.title).replace(/ 組$/, '') : null }))
    .sort((a, b) => Number(b.teams.some((team) => followed.has(team.teamId))) - Number(a.teams.some((team) => followed.has(team.teamId)))), [groups, followed]);
  const [selected, setSelected] = useState(ordered[0]?.key);
  const group = ordered.find((item) => item.key === selected) ?? ordered[0];
  const active = Math.max(0, ordered.findIndex((item) => item.key === group?.key));
  const stored = useStoredMode();
  const [picked, setPicked] = useState<RoundRobinMode | null>(null);
  const [pickedCycle, setCycle] = useState<number | null>(null);
  const activeCycle = pickedCycle ?? cycles?.defaultCycle ?? 1;
  const [activePair, setPair] = useState<{ groupKey: string; row: number; column: number } | null>(null);
  const [full, setFull] = useState(false);
  const [rank, setRank] = useState(false);
  const [matchId, setMatchId] = useState<string | null>(null);
  const [teamId, setTeamId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const pages = useRef<HTMLDivElement>(null);
  // 使用者自己滑動造成的換頁（不要再把頁面捲回去）；程式捲動（點 chip）要去的頁（捲動途中不要跟著換選中）。
  const swiped = useRef(false);
  const settling = useRef<number | null>(null);
  const orderKey = ordered.map((item) => item.key).join('|');
  const panelOpen = activePair !== null || matchId !== null || teamId !== null || rank;

  const rememberFull = useRestoreFocus(full);
  const rememberPanel = useRestoreFocus(panelOpen);

  // 選中的組變了（點 chip、追蹤讓排序變了）就把分頁捲到那一張；使用者自己滑到的不用。
  useLayoutEffect(() => {
    if (swiped.current) {
      swiped.current = false;

      return;
    }

    const element = pages.current;

    if (element === null) return;

    const left = active * (element.clientWidth + GAP);

    if (Math.abs(element.scrollLeft - left) < 1) return;
    settling.current = active;
    element.scrollLeft = left;
  }, [active, orderKey, wide]);

  if (group === undefined) return null;

  const tableOnly = cycles !== undefined && group.teams.length >= 6;
  const mode: RoundRobinMode = tableOnly ? 'table'
    : picked ?? stored ?? (group.teams.length >= 6 ? 'table' : 'diagram');
  const groupCycles = (item: Ordered) => cycles?.groupsByCycle.map(groups => groups.find(entry => entry.groupNo === item.groupNo) ?? item);
  const cycleGroups = groupCycles(group);
  const diagramGroup = (item: Ordered) => groupCycles(item)?.[activeCycle - 1] ?? item;
  const cycleSwitch = cycles && group.teams.length < 6 && (wide || mode === 'diagram') && (
    <div className={styles.cycleSwitch}>
      <Segmented accessibilityLabel="循環" value={String(activeCycle)} options={[
        { label: cycleLabel(1), value: '1' }, { label: cycleLabel(2), value: '2' },
        ...cycles.groupsByCycle.slice(2).map((_, index) => ({ label: cycleLabel(index + 3), value: String(index + 3) })),
      ]} onChange={value => setCycle(Number(value))} />
    </div>
  );
  const match = (cycles ? cycles.groupsByCycle.flat() : ordered).flatMap((item) => item.cells.flat()).find((cell) => cell?.matchId === matchId)?.row;
  const team = roster.find((item) => item.id === teamId);
  const table = standings.find((item) => item.key === group.key);

  function chooseMode(value: RoundRobinMode) {
    setPicked(value);
    writeMode(value);
  }
  function onScroll(event: UIEvent<HTMLDivElement>) {
    const element = event.currentTarget;
    const index = Math.min(ordered.length - 1, Math.max(0, Math.round(element.scrollLeft / (element.clientWidth + GAP || 1))));

    if (settling.current !== null) {
      if (index === settling.current) settling.current = null;

      return;
    }
    if (index === active) return;
    swiped.current = true;
    setSelected(ordered[index].key);
  }
  const showMatch = (id: string) => {
    rememberPanel();
    setMatchId(id);
  };
  const showPair = (item: Ordered) => (row: number, column: number, trigger: HTMLElement) => {
    rememberPanel(trigger);
    setSelected(item.key);
    setPair({ groupKey: item.key, row, column });
  };
  const showTeam = (id: string) => {
    rememberPanel();
    setMessage(null);
    setTeamId(id);
  };
  const openRank = (key: string, trigger: HTMLElement) => {
    rememberPanel(trigger);
    setSelected(key);
    setRank(true);
  };
  const openFull = (key: string, trigger: HTMLElement) => {
    rememberFull(trigger);
    setSelected(key);
    setFull(true);
  };
  const closeFull = () => {
    // 旋轉跨過寬版再回來時，原按鈕可能已重掛；找目前這組的全螢幕入口。
    const card = [...(pages.current ?? document.querySelector('[data-rr-groups]'))?.querySelectorAll<HTMLElement>('[data-rr-card]') ?? []].find((item) => item.dataset.rrCard === group.key);
    const trigger = card && [...card.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent === '全螢幕');
    if (trigger) rememberFull(trigger);
    setFull(false);
  };
  const diagram = (item: Ordered, showLegend = false) => item.teams.length >= 6
    ? <Hint />
    : <RoundRobinDiagram group={diagramGroup(item)} followed={followed} onMatch={showMatch} onTeam={showTeam} legend={showLegend} />;
  const pairGroup = ordered.find(item => item.key === activePair?.groupKey);
  const details = (
    <>
      {pairGroup && activePair && <MatchPanel group={pairGroup} followed={followed}
        pair={{
          row: activePair.row,
          column: activePair.column,
          cells: groupCycles(pairGroup)?.map(cycle => cycle.cells[activePair.row]?.[activePair.column] ?? null) ?? [],
        }} onClose={() => setPair(null)} />}
      {match && <MatchPanel match={match} group={group} chip={group.chip} followed={followed} onClose={() => setMatchId(null)} />}
      {team && (
        <TeamSheet
          snapshot={snapshot}
          onTeam={setTeamId}
          team={team}
          no={group.teams.findIndex((item) => item.teamId === team.id) + 1 || undefined}
          followed={followed.has(team.id)}
          onToggle={() => setMessage(onToggleTeam(team.id))}
          message={message}
          onClose={() => setTeamId(null)}
        />
      )}
      {rank && <RankPanel group={group} chip={group.chip} table={table} followed={followed} standingsHref={standingsTargetHref(standingsHref, snapshot, group)} onClose={() => setRank(false)} />}
    </>
  );
  const fullscreen = full ? <Fullscreen key="round-robin-full" title={group.chip ? `${group.chip} 組` : group.title} table={wide || mode === 'table'} onClose={closeFull}>
    {(area) => {
      const rotate = !wide && area.portrait;
      const layout = roundRobinFullLayout(area.width, area.height, group.teams.length, rotate, wide);
      return <>
        {wide || mode === 'table' ? <div className={styles.fullTableFrame} data-full-rotated={rotate || undefined}
          style={rotate ? { width: area.height, height: area.width, left: area.width, transform: 'rotate(90deg)' } : { width: area.width, height: area.height }}>
          <div className={styles.fullTableViewport} data-full-scroll={cycles || layout.scroll ? true : undefined}>
            <RoundRobinTable group={group} followed={followed} full layout={layout} cycles={cycleGroups} onPair={showPair(group)} onMatch={showMatch} onTeam={showTeam} />
          </div>
        </div> : <div className={styles.fullDiagramScroll}><div className={styles.fullDiagram}>{cycleSwitch}{diagram(group, true)}</div></div>}
        {details}
      </>;
    }}
  </Fullscreen> : null;

  if (wide) return (
    <div className={styles.chart} data-rr-chart>
      {renderControls ? renderControls({ groups: ordered.length > 1 ? {
        key: 'group', label: '組', value: group.key, options: ordered.map((item) => ({ value: item.key, label: `${item.chip} 組`, dot: item.teams.some((team) => followed.has(team.teamId)) })), onChange: setSelected,
      } : undefined }) : <div className={styles.controlRow}>{stageControl}</div>}
      {cycleSwitch}
      <div className={styles.wideGroups} data-rr-groups>
        {(renderControls ? [group] : ordered).map((item) => {
          const onMatch = (id: string) => { setSelected(item.key); showMatch(id); };
          const onTeam = (id: string) => { setSelected(item.key); showTeam(id); };
          if (item.teams.length < 6) return <WideGroupCard key={item.key} group={item} cycleGroups={groupCycles(item)} diagramGroup={diagramGroup(item)} onPair={showPair(item)} followed={followed} onRank={openRank} onFull={openFull} onMatch={onMatch} onTeam={onTeam} />;
          return (
            <section key={item.key} className={`${styles.card} ${styles.wideCard}`} aria-label={roundRobinGroupTitle(item)} data-rr-card={item.key}>
              <div className={styles.cardHead}>
                {item.chip ? <h2 className={styles.groupTitle}>{item.chip} 組</h2> : <span />}
                <div className={styles.wideActions}><Action label="全螢幕" onClick={(event) => openFull(item.key, event.currentTarget)} /><Action label="排名" onClick={(event) => openRank(item.key, event.currentTarget)} /></div>
              </div>
              <div className={styles.wideContent}>
                <div className={styles.wideTable}><RoundRobinTable group={item} followed={followed} full={false} cycles={groupCycles(item)} onPair={showPair(item)} onMatch={onMatch} onTeam={onTeam} /></div>
              </div>
            </section>
          );
        })}
      </div>
      {full ? fullscreen : details}
    </div>
  );

  return (
    <div className={styles.chart} data-rr-chart>
      {renderControls ? renderControls({
        groups: ordered.length > 1 ? {
          key: 'group', label: '組', value: group.key,
          options: ordered.map((item) => ({ value: item.key, label: `${item.chip} 組`, dot: item.teams.some((team) => followed.has(team.teamId)) })),
          onChange: setSelected,
        } : undefined,
        segment: tableOnly ? undefined : <Segmented accessibilityLabel="顯示方式" value={mode} options={[{ value: 'diagram', label: '圖' }, { value: 'table', label: '表' }]} onChange={chooseMode} />,
      }) : <div className={styles.controls}>
        <div className={styles.controlRow}>
          {stageControl}
          {!tableOnly && <div className={styles.modes} role="group" aria-label="顯示方式">
            <Action label="圖" selected={mode === 'diagram'} onClick={() => chooseMode('diagram')} />
            <Action label="表" selected={mode === 'table'} onClick={() => chooseMode('table')} />
          </div>}
        </div>
        {ordered.length > 1 && (
          <div className={styles.groupChips} role="group" aria-label="分組">
            {ordered.map((item) => (
              <div key={item.key} className={styles.groupChip} style={item.chip?.startsWith('第 ') ? { width: 'auto' } : undefined}>
                <Action label={item.chip?.startsWith('第 ') ? `${item.chip} 組` : item.chip ?? ''} selected={group.key === item.key} onClick={() => setSelected(item.key)} />
                {item.teams.some((member) => followed.has(member.teamId)) && <span className={styles.groupDot} data-group-follow={item.key} />}
              </div>
            ))}
          </div>
        )}
      </div>}
      {!full && cycleSwitch}
      <div
        ref={pages}
        className={styles.pages}
        data-rr-pages
        onScroll={onScroll}
        onPointerDown={() => { settling.current = null; }}
        onWheel={() => { settling.current = null; }}
      >
        {ordered.map((item, index) => (
          <div key={item.key} className={styles.page}>
            {Math.abs(index - active) <= 1 && (
              <GroupCard group={item} mode={mode} cycleGroups={groupCycles(item)} diagramGroup={diagramGroup(item)} onPair={showPair(item)} followed={followed} onRank={openRank} onFull={openFull} onMatch={showMatch} onTeam={showTeam} />
            )}
          </div>
        ))}
      </div>
      {ordered.length < 8 && <ChartPageDots count={ordered.length} active={active} kind="group" />}
      {fullscreen}
      {!full && details}
    </div>
  );
}
