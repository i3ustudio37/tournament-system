'use client';

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { PublicTournamentV1 } from '@contract/v1';
import { formatDay } from '@participant/model/format';
import { scheduleFilterLabel } from '@participant/model/schedule-filter';
import { BigCapsule, CapsuleButton, ControlRow, FollowOnlyChip, type CapsuleRow } from '../Capsules';
import { usePhoneChrome } from '../PhoneChrome';
import { TimeIndex } from './TimeIndex';
import type { useScheduleView } from './useScheduleView';
import styles from './schedule.module.css';

type ScheduleView = ReturnType<typeof useScheduleView>;

/** App S1c 的手機短標籤；日期仍來自網址、條件仍來自既有 store。 */
export function scheduleCapsuleLabel(snapshot: PublicTournamentV1, { pref, day }: ScheduleView): string {
  return scheduleFilterLabel(snapshot, pref, day);
}

/** 共用賽程膠囊與時間刻度；寬版只加520面板與控制捲出後的浮動分支。 */
export function MobileSchedule({ snapshot, view, children, wide = false }: { snapshot: PublicTournamentV1; view: ScheduleView; children: ReactNode; wide?: boolean }) {
  const { pref, stages, groups, days, courts, day, followed, change, setDay } = view;
  const { collapsed } = usePhoneChrome();
  const [open, setOpen] = useState(false);
  const [openedFloating, setOpenedFloating] = useState(false);
  const [wideFloating, setWideFloating] = useState(false);
  const [wideTop, setWideTop] = useState(0);
  const controlsFloating = wide ? wideFloating : collapsed;
  const floating = open ? openedFloating : controlsFloating;
  const close = useCallback(() => setOpen(false), []);
  const id = useId();
  const content = useRef<HTMLDivElement>(null);
  const controls = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const [scrubbing, setScrubbing] = useState(false);
  const [visibleIndex, setVisibleIndex] = useState(0);
  const entries = useMemo(() => view.sections.map((section, sectionIndex) => ({
    title: section.title, sectionIndex, playing: section.data.some((row) => row.badge === 'playing'),
  })), [view.sections]);
  const eligible = entries.length >= 4 && long;

  useLayoutEffect(() => {
    const element = content.current;
    if (!element) return;
    const measure = () => setLong(element.getBoundingClientRect().height > window.innerHeight * 2);
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(element);
    window.addEventListener('resize', measure);
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure); };
  }, [view.sections]);
  useEffect(() => {
    const update = () => {
      setScrolled(window.scrollY > 44);
      const top = (document.querySelector('[data-phone-division-row]')?.getBoundingClientRect().bottom ?? 0) + 60;
      const sections = [...content.current?.querySelectorAll<HTMLElement>('[data-schedule-section]') ?? []];
      const first = sections.find(section => section.getBoundingClientRect().bottom > top);
      const index = entries.findIndex(entry => entry.sectionIndex === Number(first?.dataset.scheduleSection));
      if (index >= 0) setVisibleIndex(previous => previous === index ? previous : index);
      if (wide) {
        const body = content.current?.closest('[data-phone-schedule]');
        const edge = body?.querySelector('[data-phone-division-row]') ?? document.querySelector('[data-phone-header]');
        const top = edge?.getBoundingClientRect().bottom ?? 0;
        setWideTop(top);
        setWideFloating(controls.current !== null && controls.current.getBoundingClientRect().bottom < top);
      }
    };
    update();
    window.addEventListener('scroll', update, { passive: true });
    if (wide) window.addEventListener('resize', update);
    return () => { window.removeEventListener('scroll', update); if (wide) window.removeEventListener('resize', update); };
  }, [wide, view.hasFilters, entries]);

  const rows: CapsuleRow[] = [];
  if (days.length > 1) rows.push({ key: 'day', label: '日期', value: day ?? 'tbd',
    options: days.map((date) => ({ value: date ?? 'tbd', label: date === null ? '日期待定' : formatDay(date) })), onChange: (date) => setDay(date === 'tbd' ? null : date) });
  if (stages.length > 1) rows.push({ key: 'stage', label: '階段', arrows: true, arrowsFrom: 2, value: pref.stageId ?? '',
    options: [{ value: '', label: '全部' }, ...stages.map((stage) => ({ value: stage.id, label: stage.name }))], onChange: (stageId) => change({ stageId: stageId || null, groupNo: null }) });
  if (groups.length > 1) rows.push({ key: 'group', label: '小組', value: String(pref.groupNo ?? ''),
    options: [{ value: '', label: '全部小組' }, ...groups.map((group) => ({ value: String(group.value), label: group.label }))], onChange: (groupNo) => change({ groupNo: groupNo === '' ? null : Number(groupNo) }) });
  if (courts.length > 1) rows.push({ key: 'court', label: '場地', value: String(pref.courtNo ?? ''),
    options: [{ value: '', label: '全部場地' }, ...courts.map((courtNo) => ({ value: String(courtNo), label: String(courtNo) }))], onChange: (courtNo) => change({ courtNo: courtNo === '' ? null : Number(courtNo) }) });
  const label = scheduleCapsuleLabel(snapshot, view);

  function jump(sectionIndex: number) {
    const element = content.current?.querySelector<HTMLElement>(`[data-schedule-section="${sectionIndex}"]`);
    if (!element) return;
    const body = content.current!.closest('[data-phone-schedule]');
    if (wide) {
      const edge = body?.querySelector('[data-phone-division-row]') ?? document.querySelector('[data-phone-header]');
      const top = edge?.getBoundingClientRect().bottom ?? 0;
      window.scrollTo({ top: Math.max(0, window.scrollY + element.getBoundingClientRect().top - top - (view.hasFilters ? 56 : 16)), behavior: 'instant' });
      return;
    }
    const divisions = body?.querySelector(':scope > [aria-label="組別"]')?.getBoundingClientRect().height ?? 0;
    const target = window.scrollY + element.getBoundingClientRect().top - divisions - (view.hasFilters ? 52 : 0) - 16;
    // 向上跳會讓既有 chrome 展開，預留標題高度，避免時段標題被蓋住。
    const header = target < window.scrollY ? document.querySelector('[data-phone-header]')?.getBoundingClientRect().height ?? 0 : 0;
    window.scrollTo({ top: Math.max(0, target - header), behavior: 'instant' });
  }

  return <div ref={content} className={styles.mobileSchedule} data-wide={wide || undefined} data-has-filters={wide && view.hasFilters || undefined} data-index-eligible={eligible || undefined}
    style={wide ? { '--schedule-wide-top': `${wideTop}px` } as CSSProperties : undefined}>
    {view.hasFilters && <div ref={controls} className={styles.mobileControlSlot} data-schedule-controls data-floating={floating || undefined}>
      <div className={styles.mobileControlPosition} data-chrome-follow data-floating={floating || undefined} inert={open} style={open ? { visibility: 'hidden' } : undefined}>
        <ControlRow floating={floating}>
          {followed.size > 0 && <FollowOnlyChip value={pref.followedOnly} onChange={(followedOnly) => change({ followedOnly })} />}
          {rows.length > 0 && <CapsuleButton label={label} accessibilityLabel="篩選賽程" expanded={open} controls={id}
            onClick={() => { setOpenedFloating(controlsFloating); setOpen(true); }} />}
        </ControlRow>
      </div>
    </div>}
    <div className={styles.mobileSections}>{children}</div>
    {eligible && (scrolled || scrubbing) && !open && <TimeIndex entries={entries} current={visibleIndex} onJump={jump} onScrubbingChange={setScrubbing} />}
    {open && <div className={styles.mobileOverlay} data-floating={floating || undefined}>
      <BigCapsule id={id} open title={label} rows={rows} closeOnSelect={false} onClose={close} width={wide ? 520 : undefined} anchor={wide ? 'right' : undefined} />
    </div>}
  </div>;
}
