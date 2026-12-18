'use client';

import { matchCourtLabel } from '@participant/model/court-label';
import { SegmentIndicator, useSegmentIndicator } from '@/components/SegmentIndicator';
import { Icon } from '@/ds';

import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject, type UIEvent } from 'react';
import {
  bracketOptions,
  bracketRegionTitle,
  bracketScrollTarget,
  defaultBracketSelection,
  fitBracketBox,
  layoutTree,
  winnerNext,
  type BracketCard,
  type BracketSection,
  type EliminationChart,
} from '@participant/model/bracket';
import { isFollowedMatch } from '@participant/model/schedule-filter';
import { matchCardMeta } from '@participant/model/matchDisplay';
import type { MatchRow } from '@participant/model/view';
import type { RankGroup } from '@participant/model/rankView';
import { roundScrollOffset } from '@participant/ui/roundScrollOffset';
import { roundPaging, nearestPage } from './paging';
import { ChartPageDots } from './ChartPageDots';
import { BracketMinimap } from './BracketMinimap';
import { TeamName } from '../info/TeamPanel';
import { BottomSheet } from '../BottomSheet';
import { Segmented } from '../Capsules';
import { FollowMark } from '../now/parts';
import { Action } from './Action';
import type { BracketControls } from './MobileControls';
import { useRestoreFocus } from './useRestoreFocus';
import { useNearestCardScroll } from './useNearestCardScroll';
import { mobileTreeChart, treePodium, type PodiumRow } from './mobile-tree';
import styles from './bracket.module.css';

const BOX = { width: 140, height: 72, colGap: 20, rowGap: 18, headerHeight: 26 };
const WIDE_BOX = { ...BOX, width: 180 };
const CROWN_SPACE = 18 + 4; // 皇冠高度加上與卡框的 --space-1 間距
const WIDE_CARD_MIN_WIDTH = 1024;
const WIDE_CARD_QUERY = `(min-width: ${WIDE_CARD_MIN_WIDTH}px)`;
const BYE_OPPONENT: MatchRow['a'] = { name: '-', hint: null, teamId: null, winner: false };
const courtTime = (row: MatchRow) => `${matchCourtLabel(row.courtNo, row.courtName, row.court)} · ${row.time}`;

function subscribeToWideCards(listener: () => void) {
  const query = window.matchMedia?.(WIDE_CARD_QUERY);
  query?.addEventListener?.('change', listener);
  return () => query?.removeEventListener?.('change', listener);
}

const wideCards = () => window.matchMedia?.(WIDE_CARD_QUERY).matches ?? false;
const serverWideCards = () => false;

/** 量元素的內容寬度（ResizeObserver，沒有計時器）；掛上時先量一次，避免第一張畫面用錯寬度。 */
function useElementWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);

  useLayoutEffect(() => {
    const element = ref.current;

    if (element === null) return;
    setWidth(element.clientWidth);
    if (typeof ResizeObserver === 'undefined') return;

    const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry?.contentRect.width ?? 0)));

    observer.observe(element);

    return () => observer.disconnect();
  }, [ref]);

  return width;
}

function TeamLine({ row, side, score, detail = false, seed, followed }: {
  row: MatchRow;
  side: MatchRow['a'];
  score: string | null;
  detail?: boolean;
  seed?: number | null;
  followed: ReadonlySet<string>;
}) {
  const decided = row.badge === 'done' && (row.a.winner || row.b.winner);
  const marked = side.teamId !== null && followed.has(side.teamId);
  const state = decided ? (side.winner ? 'winner' : 'loser') : side.teamId ? 'plain' : 'tbd';

  return (
    <div className={styles.teamLine} data-detail={detail ? '' : undefined} data-followed={detail && marked ? '' : undefined}>
      <span className={styles.lineName} data-state={state}>{detail ? <TeamName teamId={side.teamId}>{seed != null ? `${seed}. ` : ''}{side.teamId ? side.name : side.hint ?? side.name}</TeamName> : side.teamId ? side.name : side.hint ?? side.name}</span>
      {detail && marked && <FollowMark />}
      {score !== null && <span className={`${styles.lineScore} tnum`} data-state={state}>{score}</span>}
    </div>
  );
}

function SmallMatch({ card, followed, onOpen, x, y, width }: {
  card: BracketCard;
  followed: ReadonlySet<string>;
  onOpen: (card: BracketCard, trigger: HTMLElement) => void;
  x: number;
  y: number;
  width: number;
}) {
  const { row } = card;
  const bye = row.badge === 'bye';
  const firstSide = bye && row.b.teamId && !row.a.teamId ? row.b : row.a;
  const court = matchCourtLabel(row.courtNo, row.courtName, row.court);
  const meta = [row.matchNo?.replace(/^場次 /, '#'), court].filter(Boolean).join(' · ');
  const scores = row.badge === 'done' ? row.score?.split(' : ') : undefined;
  const title = [row.matchNo, row.title?.title, bye ? row.badgeLabel : null].filter(Boolean).join(' · ') || '場次';

  return (
    <button
      type="button"
      className={styles.small}
      data-bracket-match={row.id}
      data-followed={isFollowedMatch(row, followed) ? '' : undefined}
      data-playing={row.badge === 'playing' ? '' : undefined}
      aria-label={bye ? `${title}：${firstSide.name}` : `${title}：${row.a.name} ${row.badge === 'done' ? row.score ?? '對' : '對'} ${row.b.name}`}
      style={{ left: x, top: y, width, height: BOX.height }}
      onClick={(event) => onOpen(card, event.currentTarget)}
    >
      <span className={styles.smallMeta}>
        <span>{bye ? row.badgeLabel : meta}</span>
        {!bye && <span className={styles.smallTime}>{` · ${row.time}`}</span>}
      </span>
      <TeamLine row={row} side={firstSide} score={scores?.[0] ?? null} followed={followed} />
      <TeamLine row={row} side={bye ? BYE_OPPONENT : row.b} score={scores?.[1] ?? null} followed={followed} />
    </button>
  );
}

/** 一個區（勝部／敗部／一組）的樹：直向可捲、橫向依輪次 scroll-snap（放得下就不 snap），初始捲到該看的那一場。 */
function BracketTree({ chart, section, wide, followed, onOpen, controlsFloating = false, bronze, podium }: {
  chart: EliminationChart;
  section: BracketSection;
  wide: boolean;
  followed: ReadonlySet<string>;
  onOpen: (card: BracketCard, trigger: HTMLElement) => void;
  controlsFloating?: boolean;
  bronze?: BracketCard;
  podium?: PodiumRow[];
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const viewport = useElementWidth(scroller);
  const fixedWidth = useSyncExternalStore(subscribeToWideCards, wideCards, serverWideCards);
  const [round, setRound] = useState(0);
  const treeRules = chart.tree;
  const cards = [...section.rounds.flatMap((item) => item.matches), ...(bronze ? [bronze] : [])];
  const columns = section.rounds.length + (podium ? 1 : 0);
  const box = fixedWidth ? WIDE_BOX : fitBracketBox(BOX, columns, Math.max(0, viewport - 32));
  const layout = useMemo(() => layoutTree(section.rounds, { ...BOX, width: box.width, colGap: box.colGap }), [section.rounds, box.width, box.colGap]);
  const stride = box.width + box.colGap;
  const paging = useMemo(() => roundPaging(columns, stride, box.colGap, viewport), [columns, stride, box.colGap, viewport]);
  const final = layout.boxes.filter((item) => item.roundKey === section.rounds.at(-1)?.key).at(-1);
  const bronzeBox = bronze && final ? { roundKey: 'bronze', matchId: bronze.row.id, x: final.x, y: final.y + BOX.height + BOX.rowGap + BOX.headerHeight } : null;
  const boxes = [...layout.boxes, ...(bronzeBox ? [bronzeBox] : [])];
  const podiumHeight = BOX.height + 8 + Math.max(0, (podium?.length ?? 0) - 1) * 32;
  const podiumY = final?.y ?? BOX.headerHeight + 8;
  const champion = podium?.find(item => item.place === 1 && item.teamId !== null);
  // 單列賽程的標題下方空間不足，只下移冠軍卡上緣，保留底緣及其餘名次的位置。
  const crownInset = champion ? Math.max(0, BOX.headerHeight + CROWN_SPACE - podiumY) : 0;
  const championCenter = podiumY + (BOX.height + crownInset) / 2;
  const contentWidth = layout.width + (podium ? stride : 0) + 32;
  const contentHeight = Math.max(layout.height, bronzeBox ? bronzeBox.y + BOX.height + BOX.rowGap : 0, podium ? podiumY + podiumHeight + BOX.rowGap : 0);
  const fits = viewport > 0 && contentWidth <= viewport;
  const targetId = bracketScrollTarget(cards, followed)?.row.id;
  const target = boxes.find((item) => item.matchId === targetId);
  const maxLeft = Math.max(0, contentWidth - viewport);
  const targetX = roundScrollOffset(target?.x ? target.x + 16 : 0, box.colGap, maxLeft);
  const targetY = Math.max(0, (target?.y ?? 0) - BOX.headerHeight - (champion && target?.y === podiumY ? CROWN_SPACE : 0));
  const canvasWidth = Math.max(viewport, contentWidth);

  // 進來時捲到該看的那一場（追蹤的、進行中的、最近的）；版面尺寸變了也再對一次。
  useLayoutEffect(() => {
    const element = scroller.current;

    if (element === null) return;
    element.scrollLeft = targetX;
    element.scrollTop = targetY;
    setRound(nearestPage(targetX, paging.offsets));
  }, [targetX, targetY, stride, canvasWidth, treeRules, columns, maxLeft, paging.offsets]);

  useNearestCardScroll(scroller, !wide || treeRules && !fits, `${targetX}:${targetY}:${stride}:${canvasWidth}`);

  function onScroll(event: UIEvent<HTMLDivElement>) {
    const index = nearestPage(event.currentTarget.scrollLeft, paging.offsets);
    setRound(previous => previous === index ? previous : index);
  }

  const headings = [...section.rounds.map((item) => ({ key: item.key, title: item.title })), ...(podium ? [{ key: 'podium', title: '名次' }] : [])];
  const titles = headings.map((item, index) => <span key={item.key} className={styles.roundHead} style={{ left: 16 + index * stride, width: box.width }}>{item.title}</span>);

  return (
    <div className={styles.tree}>
      <div ref={scroller} className={styles.treeScroll} data-bracket-tree data-mobile-tree={!wide && treeRules || undefined} data-wide-tree={wide && treeRules || undefined} data-controls-floating={controlsFloating || undefined} data-snap={fits || wide && !treeRules ? undefined : ''} onScroll={onScroll}>
        <div className={styles.treeCanvas} style={{ width: canvasWidth, height: contentHeight }}>
          {treeRules && <div className={styles.treeHeadingRow} data-tree-heading-row>{titles}</div>}
          {chart.tree && (
            <svg className={styles.treeLines} width={podium ? contentWidth : layout.width} height={contentHeight} aria-hidden="true">
              {layout.lines.map((line, index) => (
                <path key={index} d={`M ${16 + line.from.x} ${line.from.y} H ${16 + (line.from.x + line.to.x) / 2} V ${line.to.y} H ${16 + line.to.x}`} stroke="var(--border-strong)" strokeWidth={1.5} fill="none" />
              ))}
              {podium && final && <path data-podium-line d={`M ${16 + final.x + box.width} ${final.y + BOX.height / 2} H ${16 + section.rounds.length * stride - box.colGap / 2} V ${championCenter} H ${16 + section.rounds.length * stride}`} stroke="var(--border-strong)" strokeWidth={1.5} fill="none" />}
            </svg>
          )}
          {!treeRules && titles}
          {!fits && [...new Set(paging.offsets)].map(offset => <span key={offset} className={styles.snapPoint} style={{ left: offset }} aria-hidden="true" />)}
          {bronzeBox && <span className={styles.bronzeTitle} data-bronze-title style={{ left: 16 + bronzeBox.x, top: bronzeBox.y - BOX.headerHeight, width: box.width }}>季軍賽</span>}
          {boxes.map((item) => (
            <SmallMatch key={item.matchId} card={cards.find((card) => card.row.id === item.matchId)!} followed={followed} x={16 + item.x} y={item.y} width={box.width} onOpen={onOpen} />
          ))}
          {podium && <div className={styles.treePodium} data-tree-podium style={{ left: 16 + section.rounds.length * stride, top: podiumY, width: box.width }}>
            {podium.map((item) => <div key={item.place} className={item.place === 1 ? styles.championCard : styles.podiumText}
              style={item === champion && crownInset > 0 ? { marginTop: crownInset, height: BOX.height - crownInset, paddingBlock: 'var(--space-1)' } : undefined}
              data-podium-place={item.place} data-champion-card={item.place === 1 || undefined}
              data-followed={item.teamId !== null && followed.has(item.teamId) || undefined}>
              {item === champion && <Icon name="5071-crown" size={18} color="var(--champion-gold)" />}
              <span>{item.label}</span><strong>{item.name}</strong>
            </div>)}
          </div>}
        </div>
      </div>
      {!fits && <ChartPageDots count={paging.offsets.length} active={round} labels={paging.offsets.map((_, index) => headings[index === paging.offsets.length - 1 ? headings.length - 1 : index].title)} />}
      <BracketMinimap scroller={scroller} width={canvasWidth} height={contentHeight} wide={wide}
        lines={layout.lines.map(line => ({ from: { ...line.from, x: line.from.x + 16 }, to: { ...line.to, x: line.to.x + 16 } }))}
        boxes={boxes.map(item => ({ x: item.x + 16, y: item.y, width: box.width, height: BOX.height, followed: isFollowedMatch(cards.find(card => card.row.id === item.matchId)!.row, followed) }))} />
    </div>
  );
}

/** 淘汰賽（同 App `EliminationBracket`）：階段由外層選；這裡選分組（字母 chip）與勝／敗部，畫一棵樹，點比賽開面板。 */
export function EliminationBracket({ chart: source, wide = false, followed, renderControls, controlsFloating = false, multiStage = false, bronzeId, rankGroups = [] }: {
  chart: EliminationChart; wide?: boolean; followed: ReadonlySet<string>;
  renderControls?: (controls: BracketControls) => ReactNode; controlsFloating?: boolean; multiStage?: boolean;
  bronzeId?: string; rankGroups?: RankGroup[];
}) {
  const { chart, bronze } = !source.tree ? { chart: source, bronze: undefined } : mobileTreeChart(source, bronzeId);
  const [sectionKey, setSectionKey] = useState(() => defaultBracketSelection([chart], followed).sectionKey);
  const [match, setMatch] = useState<BracketCard | null>(null);
  const section = chart.sections.find((item) => item.key === sectionKey) ?? chart.sections[0];
  const { trackRef, indicatorRef, ready } = useSegmentIndicator(section.key);
  const options = bracketOptions([chart], chart, section);
  const regions = chart.doubleElim && options.regions.length > 1;
  const groupLabel = chart.doubleElim && section.group != null ? section.groupLabel : null;
  const floating = !!renderControls && controlsFloating && (multiStage || options.showGroups || regions);
  // 和 App 一樣保留同組冠軍賽／名次賽等既有入口；勝敗部至少有兩項。
  const regionOptions = options.regions.map((item) => ({ value: item.key, label: bracketRegionTitle(item.region) || item.title || '' })) as [
    { value: string; label: string }, { value: string; label: string }, ...{ value: string; label: string }[],
  ];
  const row = match?.row;
  const scores = row?.score?.split(' : ');
  const next = match ? winnerNext(section, match) : null;
  const advance = next
    ? ['勝隊 →', next.card.row.title?.round, matchCourtLabel(next.card.row.courtNo, next.card.row.courtName, null), next.card.scheduledAt ? next.card.row.time : null].filter(Boolean).join(' ')
    : null;

  const remember = useRestoreFocus(match !== null);

  return (
    <div className={styles.elimination} data-elimination>
      {renderControls ? renderControls({
        reserve: false,
        groups: options.showGroups ? {
          key: 'group', label: '組', value: String(section.group ?? ''),
          options: options.groups.map((group) => ({
            value: String(group.value ?? ''), label: group.label,
            dot: chart.sections.filter((item) => (item.group ?? null) === group.value)
              .some((item) => item.rounds.some((round) => round.matches.some(({ row }) => isFollowedMatch(row, followed)))),
          })),
          onChange: (value) => {
            const sections = chart.sections.filter((item) => String(item.group ?? '') === value);
            setSectionKey((sections.find((item) => item.region === section.region) ?? sections[0]).key);
          },
        } : undefined,
        segment: regions ? <Segmented accessibilityLabel="區域" value={section.key}
          options={regionOptions} onChange={setSectionKey} /> : undefined,
      }) : (options.showGroups || regions) && (
        <div className={styles.elimControls}>
          {options.showGroups && (
            <div className={styles.groupRow} role="group" aria-label="分組">
              {options.groups.map((group) => {
                const letter = group.label.replace(/^([A-Z]+) 組$/, '$1');
                const sections = chart.sections.filter((item) => (item.group ?? null) === group.value);
                const marked = sections.some((item) => item.rounds.some((round) => round.matches.some(({ row: item2 }) => [item2.a.teamId, item2.b.teamId].some((id) => id !== null && followed.has(id)))));

                return (
                  <div key={group.value ?? 'none'} className={styles.groupChip} style={group.label.startsWith('第 ') ? { width: 'auto' } : undefined}>
                    <Action
                      label={letter}
                      accessibilityLabel={group.label}
                      selected={group.value === (section.group ?? null)}
                      onClick={() => setSectionKey((sections.find((item) => item.region === section.region) ?? sections[0]).key)}
                    />
                    {marked && <span className={styles.groupDot} data-group-follow={group.value ?? 'none'} />}
                  </div>
                );
              })}
            </div>
          )}
          {regions && (
            <div ref={trackRef} data-indicator-ready={ready || undefined} className={styles.segments} role="group" aria-label="區域">
              <SegmentIndicator indicatorRef={indicatorRef} className={styles.indicator} />
              {options.regions.map((item) => (
                <button key={item.key} type="button" className={styles.segment} data-visual-selected={!ready && item.key === section.key} aria-pressed={item.key === section.key} onClick={() => setSectionKey(item.key)}>
                  {bracketRegionTitle(item.region) || item.title}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      {groupLabel && <h2 className={`${styles.groupTitle} ${styles.eliminationGroupTitle}`} data-controls-floating={floating || undefined}>{groupLabel}</h2>}
      <BracketTree
        key={section.key}
        chart={chart}
        section={section}
        wide={wide}
        followed={followed}
        controlsFloating={floating && !groupLabel}
        bronze={!chart.doubleElim && section.region === 'winners' ? bronze : undefined}
        podium={chart.tree && section.region !== 'placement' ? treePodium(source, section, rankGroups, bronze) : undefined}
        onOpen={(card, trigger) => {
          remember(trigger);
          setMatch(card);
        }}
      />
      {match && row && (
        <BottomSheet title={courtTime(row)} onClose={() => setMatch(null)}>
          <div className={styles.panelStack}>
            <p className={styles.panelMeta}>{matchCardMeta(row)}</p>
            <div className={styles.detailGroup} data-bracket-detail>
              <TeamLine row={row} side={row.a} seed={match.seeds?.[0]} score={scores?.[0] ?? null} detail followed={followed} />
              <TeamLine row={row} side={row.b} seed={match.seeds?.[1]} score={scores?.[1] ?? null} detail followed={followed} />
            </div>
            {advance && <p className={styles.advance} data-bracket-advance>{advance}</p>}
          </div>
        </BottomSheet>
      )}
    </div>
  );
}
