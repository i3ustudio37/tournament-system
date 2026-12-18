'use client';

import { TeamPanelProvider } from '../info/TeamPanel';

import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { PublicTournamentV1 } from '@contract/v1';
import { type RankSelection } from '@participant/model/rankView';
import { findFollowedTournament } from '@/lib/public/follows';
import { trustedFollowedTeamIds } from '@/lib/public/my-team';
import { useFollows } from '../../follow-store';
import { Empty } from '../now/parts';
import { FollowDot } from '../Capsules';
import { CarouselArrows } from '../CarouselArrows';
import { MobileRankCard } from './MobileRankCard';
import { rankCarouselFrame } from './carousel';
import { RankFilters } from './RankFilters';
import { buildMobileRanks, mobileRankSelection } from './mobile-rank';
import { useRankWidth } from './useRankWidth';
import styles from './standings.module.css';
import chipStyles from '../schedule/schedule.module.css';
import edgeStyles from '../division-chips.module.css';

/**
 * 手機寬的「排名」分頁（同 App `RankTab`）：每個組別一張卡片，水平捲動、置中停靠，
 * 多於一個組別時下方有圓點。網址選擇要置中的組別，所有組別都可滑到。
 * 手機保留CSS縮小／淡出／旋轉；寬版側卡平放縮小且只顯示組名，沒有輪詢或計時器。
 * 網址指定初始階段與分組，頁面內的後續選擇放在元件 state。
 */
function StandingsBodyContent({ snapshot, divisionId = null, target }: {
  snapshot: PublicTournamentV1;
  divisionId?: string | null;
  target?: RankSelection;
}) {
  const { code } = snapshot.tournament;
  const follows = useFollows();
  const stored = findFollowedTournament(follows, code)?.teamIds;
  const followed = useMemo(
    () => new Set(trustedFollowedTeamIds(stored ?? [], snapshot.teams.map((team) => team.id))),
    [stored, snapshot.teams],
  );
  const wide = useRankWidth();
  const mobileDivisions = useMemo(() => buildMobileRanks(snapshot), [snapshot]);
  const divisions = mobileDivisions;
  const [selections, setSelections] = useState<Record<string, RankSelection>>(() => divisionId && target ? { [divisionId]: target } : {});
  const targetIndex = Math.max(0, divisions.findIndex((division) => division.id === divisionId));
  const [urlIndex, setUrlIndex] = useState(targetIndex);
  const [activeIndex, setActive] = useState(targetIndex);
  if (urlIndex !== targetIndex) {
    setUrlIndex(targetIndex);
    setActive(targetIndex);
  }
  const track = useRef<HTMLDivElement>(null);
  const slides = useRef<(HTMLDivElement | null)[]>([]);
  const body = useRef<HTMLDivElement>(null), edge = useRef<HTMLDivElement>(null), chips = useRef<HTMLDivElement>(null);
  const [cardHeight, setCardHeight] = useState<number | null>(null), [edgeBottom, setEdgeBottom] = useState(0), [hint, setHint] = useState(false);
  const [openDivision, setOpenDivision] = useState<string | null>(null);
  const [previousWide, setPreviousWide] = useState(wide);
  // 寬版進入時丟掉手機面板，返回手機不會重開先前的篩選。
  if (previousWide !== wide) { setPreviousWide(wide); if (wide) setOpenDivision(null); }
  const closeFilters = useCallback(() => setOpenDivision(null), []);
  const count = divisions.length;
  const active = Math.min(activeIndex, Math.max(0, count - 1));

  const alignActiveSlide = useEffectEvent(() => {
    const element = track.current;
    const stride = slides.current[0]?.offsetWidth ?? 0;
    if (element && stride) element.scrollLeft = active * stride;
  });
  // The target and the width mode can change the scroll offset without a user gesture.
  useLayoutEffect(() => { alignActiveSlide(); }, [targetIndex, wide]);

  useLayoutEffect(() => {
    const root = body.current;
    if (!root) return;
    const dock = document.querySelector<HTMLElement>('[data-phone-dock]');
    const header = document.querySelector<HTMLElement>('[data-phone-header]');
    const measure = () => {
      const top = edge.current?.getBoundingClientRect().bottom ?? root.getBoundingClientRect().top;
      const bell = wide ? dock?.querySelector('[data-phone-bell]') : null;
      const bottom = Math.min(window.innerHeight, (bell ?? dock)?.getBoundingClientRect().top ?? window.innerHeight);
      if (bottom > top) setCardHeight(Math.max(0, bottom - top - 24 - (count > 1 ? 22 : 0)));
      setEdgeBottom(top);
      if (chips.current) setHint(chips.current.scrollWidth > chips.current.clientWidth + chips.current.scrollLeft + 1);
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    for (const item of [edge.current, dock]) if (item) observer?.observe(item);
    const mutation = typeof MutationObserver === 'undefined' ? null : new MutationObserver(measure);
    if (dock) mutation?.observe(dock, { childList: true, subtree: true });
    if (header) mutation?.observe(header, { attributes: true, attributeFilter: ['data-collapsed'] });
    window.addEventListener('resize', measure); window.addEventListener('scroll', measure, { passive: true });
    header?.addEventListener('transitionend', measure);
    return () => { observer?.disconnect(); mutation?.disconnect(); window.removeEventListener('resize', measure); window.removeEventListener('scroll', measure); header?.removeEventListener('transitionend', measure); };
  }, [wide, count]);
  useEffect(() => {
    const scroller = chips.current, selected = scroller?.children[active] as HTMLElement | undefined;
    if (scroller && selected) {
      scroller.scrollLeft = Math.max(0, Math.min(scroller.scrollWidth - scroller.clientWidth, selected.offsetLeft + selected.offsetWidth / 2 - scroller.clientWidth / 2));
      scroller.dispatchEvent(new Event('scroll'));
    }
  }, [active, wide]);

  // CSS view timelines drive scale and shadow opacity where supported. The
  // fallback keeps continuous positions outside React, and only page crossings update state.
  useLayoutEffect(() => {
    const element = track.current;
    if (!element) return;
    let frame: number | null = null;
    const native = typeof CSS !== 'undefined' && CSS.supports?.('animation-timeline: view()') || false;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const paint = () => {
      frame = null;
      const stride = slides.current[0]?.offsetWidth ?? 0;
      if (!stride) return;
      const position = element.scrollLeft / stride;
      const order = slides.current.map((_, index) => index).sort((a, b) => Math.abs(a - position) - Math.abs(b - position));
      slides.current.forEach((slide, index) => {
        if (!slide) return;
        slide.style.zIndex = String(count - order.indexOf(index));
        const depth = slide.firstElementChild as HTMLElement;
        if (!native && !reduced?.matches) {
          const values = rankCarouselFrame(index, position, depth.offsetWidth);
          depth.style.transform = `translate(${values.x}px, ${values.y}px) scale(${values.scale})`;
          depth.style.setProperty('--rank-shadow', `${values.shadow}`);
        } else if (reduced?.matches) depth.style.transform = 'none';
      });
    };
    const update = () => { if (frame === null) frame = requestAnimationFrame(paint); };
    paint(); element.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update); reduced?.addEventListener('change', update);
    return () => { element.removeEventListener('scroll', update); window.removeEventListener('resize', update); reduced?.removeEventListener('change', update); if (frame !== null) cancelAnimationFrame(frame); };
  }, [count, wide]);

  if (count === 0) {
    return (
      <div className={styles.body} data-phone-standings>
        <Empty>尚無排名資料。</Empty>
      </div>
    );
  }

  const goTo = (index: number) => {
    const box = track.current;
    const stride = slides.current[0]?.offsetWidth ?? 0;

    setActive(index);
    if (box === null) return;
    if (typeof box.scrollTo === 'function') box.scrollTo({ left: index * stride, behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
    else box.scrollLeft = index * stride;
  };

  return (
    <div ref={body} className={styles.body} data-phone-standings data-mobile-ranks={!wide || undefined} data-wide-ranks={wide || undefined}
      style={{ ['--rank-card-height' as string]: cardHeight !== null ? `${cardHeight}px` : undefined, ['--rank-edge-bottom' as string]: `${edgeBottom}px` }}>
      {count > 1 && <div ref={edge} className={edgeStyles.edges} data-phone-division-row>
        <div ref={chips} className={chipStyles.divisionChips} role="group" aria-label="組別" data-edge-hint
          onScroll={(event) => setHint(event.currentTarget.scrollWidth > event.currentTarget.clientWidth + event.currentTarget.scrollLeft + 1)}>
          {divisions.map((division, index) => <button key={division.id} type="button" className={chipStyles.divisionChip} aria-current={active === index ? 'true' : undefined} onClick={() => goTo(index)}>
            {division.name}{division.stages.some((stage) => stage.groups.some((group) => group.teamIds.some((id) => followed.has(id)))) && <FollowDot testId={`rank-division-dot-${division.id}`} />}
          </button>)}
        </div>
        {!wide && hint && <span className={edgeStyles.fade} data-testid="rank-chip-edge-hint" aria-hidden="true" />}
      </div>}
      <div className={styles.viewport} data-wide={wide || undefined}>
        <div
          ref={track}
          className={styles.track}
          data-multi={count > 1 || undefined}
          role="group"
          aria-label="組別排名"
          tabIndex={wide ? 0 : undefined}
          onScroll={(event) => {
            const stride = slides.current[0]?.offsetWidth ?? 0;
            if (stride > 0) setActive(Math.min(count - 1, Math.max(0, Math.round(event.currentTarget.scrollLeft / stride))));
          }}
          onKeyDown={wide ? (event) => {
            if (event.target !== event.currentTarget || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
            event.preventDefault();
            goTo(Math.min(count - 1, Math.max(0, active + (event.key === 'ArrowRight' ? 1 : -1))));
          } : undefined}
        >
          {divisions.map((division, index) => (
            <div key={division.id} ref={(element) => { slides.current[index] = element; }} className={styles.slide}>
              <div className={styles.depth} data-active={active === index || undefined}>
                {<MobileRankCard key={`${wide}:${division.id}`} division={mobileDivisions[index]} selection={mobileRankSelection(mobileDivisions[index], selections[division.id], followed)}
                  onSelect={(value) => setSelections((previous) => ({ ...previous, [division.id]: value }))} followed={followed}
                  controlsOpen={openDivision === division.id} onOpen={() => setOpenDivision(division.id)} wide={wide} />}
              </div>
            </div>
          ))}
        </div>
        {wide && <CarouselArrows kind="group" previous={active > 0} next={active < count - 1} onPrevious={() => goTo(active - 1)} onNext={() => goTo(active + 1)} />}
      </div>
      {count > 1 && (
        <div className={styles.dots} role="group" aria-label={`第 ${active + 1} 張，共 ${count} 張`} data-rank-dots>
          {divisions.map((division, index) => (
            <button
              key={division.id}
              type="button"
              className={styles.dotButton}
              aria-label={division.name}
              aria-pressed={active === index}
              onClick={() => goTo(index)}
            >
              <span className={styles.dot} />
            </button>
          ))}
        </div>
      )}
      {openDivision !== null && (() => {
        const division = mobileDivisions.find((item) => item.id === openDivision);
        return division ? <div className={`${styles.mobileFilterOverlay} ${wide ? styles.wideFilterOverlay : ''}`} data-rank-filter-overlay>
          <RankFilters division={division} selection={mobileRankSelection(division, selections[division.id], followed)}
            onSelect={(value) => setSelections((previous) => ({ ...previous, [division.id]: value }))} followed={followed} onClose={closeFilters} wide={wide} />
        </div> : null;
      })()}
    </div>
  );
}

export function StandingsBody(props: Parameters<typeof StandingsBodyContent>[0]) {
  const targetKey = props.target && JSON.stringify([props.divisionId, props.target.stageId, props.target.groupId]);
  return <TeamPanelProvider snapshot={props.snapshot}><StandingsBodyContent key={targetKey} {...props} /></TeamPanelProvider>;
}
