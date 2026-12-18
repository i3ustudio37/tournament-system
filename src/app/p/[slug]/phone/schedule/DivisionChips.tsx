'use client';

import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { lightDivisionChipColors } from '@participant/model/divisionChipColors';
import { findFollowedTournament } from '@/lib/public/follows';
import { useFollows } from '../../follow-store';
import { FollowDot } from '../Capsules';
import { divisionsWithFollowed } from '../follow-divisions';
import type { PublicTournamentV1 } from '@contract/v1';
import { divisionOptions, effectiveDivision } from '@participant/model/filter';
import { PublicBoardLink } from '../../PublicBoardLink';
import styles from './schedule.module.css';
import edges from '../division-chips.module.css';

const chipMotion = {
  'data-division-selection': '',
  style: { '--division-threshold': lightDivisionChipColors.threshold } as CSSProperties,
};

/** 每個組別 chip 的網址：`all` 是「全部組別」，其餘以組別 id 為鍵。 */
export interface DivisionHrefs {
  all: string;
  divisions: Record<string, string>;
}

/**
 * 組別 chip 列（同 App `ChipRow`，賽程分頁多一個「全部組別」）：只有一個組別時不顯示。
 * 每個 chip 是連到同頁 `?d=` 的連結，換組別時比賽日沿用網址的 `day`。
 */
interface DivisionChipRowProps {
  snapshot: PublicTournamentV1;
  /** 資訊分頁沒有「全部組別」。 */
  includeAll?: boolean;
  /** 資訊分頁換組別時保留 `?info=`。 */
  carryInfo?: boolean;
  /** 只在手機寬啟用；預設保持原組別列。 */
  edgeHint?: boolean;
  /** true 讀現有追蹤，也可傳入已計算的組別集合。 */
  dots?: boolean | ReadonlySet<string>;
}

type DivisionChipsProps = DivisionChipRowProps & (
  | { divisionId: string | null; hrefs: DivisionHrefs; multi?: never }
  | { divisionId?: never; hrefs?: never; multi: {
      ids: readonly string[];
      link: (id: string | null) => { href: string; onNavigate: () => void };
    } }
);

export function DivisionChips(props: DivisionChipsProps) {
  return props.dots === true ? <FollowedDivisionChips {...props} /> : <DivisionChipRow {...props} />;
}

function FollowedDivisionChips(props: DivisionChipsProps) {
  const follows = useFollows();
  const dots = useMemo(() => divisionsWithFollowed(props.snapshot,
    new Set(findFollowedTournament(follows, props.snapshot.tournament.code)?.teamIds ?? [])), [follows, props.snapshot]);
  return <DivisionChipRow {...props} dots={dots} />;
}

function DivisionChipRow({ snapshot, divisionId, hrefs, multi, includeAll = true, carryInfo = false, edgeHint = false, dots = false }: DivisionChipsProps) {
  const options = divisionOptions(snapshot);
  const [mobile, setMobile] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  const positioned = useRef<string | null>(null);
  const [leading, setLeading] = useState(false);
  const [hint, setHint] = useState(false);
  const dotIds = typeof dots === 'boolean' ? undefined : dots;
  useEffect(() => {
    if (!edgeHint && !dots) return;
    const query = window.matchMedia?.('(max-width: 39.999rem)');
    const update = () => setMobile(query?.matches ?? false);
    update();
    query?.addEventListener?.('change', update);
    return () => query?.removeEventListener?.('change', update);
  }, [edgeHint, dots]);
  const enhanced = edgeHint && mobile;
  const current = multi ? multi.ids[0] ?? null : effectiveDivision(snapshot, divisionId);
  useEffect(() => {
    const element = scroll.current;
    if (!element) { positioned.current = null; return; }
    const update = () => {
      if (positioned.current !== `${enhanced}:${current ?? 'all'}` && element.clientWidth && element.scrollWidth) {
        const selected = element.querySelector<HTMLElement>('[aria-current="true"], [aria-checked="true"]');
        if (selected) {
          element.scrollLeft = Math.min(element.scrollWidth - element.clientWidth,
            Math.max(0, selected.offsetLeft + selected.offsetWidth / 2 - element.clientWidth / 2));
          positioned.current = `${enhanced}:${current ?? 'all'}`;
        } else if (current === null) { element.scrollLeft = 0; positioned.current = `${enhanced}:all`; }
      }
      setLeading(element.scrollLeft > .5);
      setHint(element.scrollWidth > element.clientWidth && element.scrollLeft + element.clientWidth < element.scrollWidth - 1);
    };
    update();
    element.addEventListener('scroll', update, { passive: true });
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null;
    observer?.observe(element);
    for (const child of element.children) observer?.observe(child);
    window.addEventListener('resize', update);
    return () => { element.removeEventListener('scroll', update); observer?.disconnect(); window.removeEventListener('resize', update); };
  }, [enhanced, current, options.length]);

  if (options.length === 0) return null;

  const chips = [...(includeAll ? [{ id: null, name: '全部組別' }] : []), ...options];

  const chipNode = ({ id, name }: typeof chips[number]) => {
    const content = <>{name}{mobile && id !== null && dotIds?.has(id) && <FollowDot testId={`chip-dot-${id}`} />}</>;
    if (multi) {
      const checked = id === null ? multi.ids.length === 0 : multi.ids.includes(id);
      return <PublicBoardLink key={id ?? 'all'} {...multi.link(id)} {...chipMotion} scroll={false} className={styles.divisionChip}
        role="checkbox" aria-checked={checked} onKeyDown={(event) => {
          if (event.key !== ' ') return;
          event.preventDefault();
          event.currentTarget.click();
        }}>{content}</PublicBoardLink>;
    }
    return <PublicBoardLink
      key={id ?? 'all'} href={id === null ? hrefs.all : hrefs.divisions[id]} {...chipMotion} carryDay carryInfo={carryInfo} scroll={false}
      className={styles.divisionChip} aria-current={id === current ? 'true' : undefined}>{content}</PublicBoardLink>;
  };
  const pinned = enhanced && includeAll ? chips[0] : null;
  const content = <div ref={scroll} data-edge-hint={enhanced || undefined} data-phone-division-row={!enhanced && edgeHint || undefined}
    className={styles.divisionChips} role="group" aria-label="組別">
    {chips.filter(chip => chip !== pinned).map(chipNode)}
  </div>;
  return enhanced ? <div className={edges.edges} data-phone-division-row data-pinned={!!pinned || undefined} role="group" aria-label="組別">
    {pinned && <div className={edges.fixed} data-fixed-all>{chipNode(pinned)}</div>}
    <div className={edges.scrollArea}>{content}{leading && pinned && <span className={edges.leading} data-testid="chip-leading-edge-hint" aria-hidden="true" />}
    {hint && <span className={edges.fade} data-testid="chip-edge-hint" aria-hidden="true" />}</div>
  </div> : content;
}
