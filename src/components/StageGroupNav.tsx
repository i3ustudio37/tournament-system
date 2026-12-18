'use client';

import { SegmentIndicator, useSegmentIndicator } from '@/components/SegmentIndicator';

import { createContext, useContext, useId, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useSearchParams } from 'next/navigation';
import {
  groupTabQueryKey,
  parseGroupSelection,
  parseStageSelection,
  type GroupSelection,
  type GroupTabOption,
} from '@/lib/stages/group-tabs';
import styles from './OrganizerTabs.module.css';

/**
 * Organizer layers 2 and 3 (#6): stages as a segmented control, with the open
 * stage expanded to hold its group pills. Content inside reads the selected
 * group through context — `StageGroupTabs` then drops its own tab bar — so the
 * shared group views (also used on the public page, which has no provider)
 * need no organizer-specific props.
 */
const StageGroupContext = createContext<ReadonlyMap<string, GroupSelection> | null>(null);

/** The organizer-selected group for a stage, when a `StageGroupNav` owns it. */
export function useOwnedGroupSelection(stageId: string): GroupSelection | undefined {
  return useContext(StageGroupContext)?.get(stageId);
}

export interface StageNavItem {
  id: string;
  label: string;
  groups: readonly GroupTabOption[];
}

function replaceQuery(key: string, value: string) {
  const params = new URLSearchParams(window.location.search);
  params.set(key, value);
  window.history.replaceState(null, '', `${window.location.pathname}?${params.toString()}${window.location.hash}`);
}

function arrowIndex(event: KeyboardEvent<HTMLElement>, index: number, count: number): number | null {
  if (event.key === 'ArrowRight') return (index + 1) % count;
  if (event.key === 'ArrowLeft') return (index - 1 + count) % count;
  if (event.key === 'Home') return 0;
  if (event.key === 'End') return count - 1;
  return null;
}

/** 「全部」then one pill per group, eight per row; selected is black with white text. */
export function GroupPills({ groups, value, onChange, ariaLabel, idPrefix }: {
  groups: readonly GroupTabOption[];
  value: GroupSelection;
  onChange: (value: GroupSelection) => void;
  ariaLabel: string;
  idPrefix?: string;
}) {
  const options: GroupSelection[] = ['all', ...groups.map((group) => group.groupNo)];
  const labelOf = (option: GroupSelection) => option === 'all' ? '全部' : groups.find((group) => group.groupNo === option)?.label ?? '';
  const pill = (option: GroupSelection, index: number) => <button key={String(option)} type="button" role="tab"
    id={idPrefix ? `${idPrefix}-${option}` : undefined}
    className={styles.group} aria-selected={value === option} tabIndex={value === option ? 0 : -1}
    aria-label={option === 'all' ? '全部小組' : `${labelOf(option)} 組`}
    onClick={() => onChange(option)}
    onKeyDown={(event) => {
      const next = arrowIndex(event, index, options.length);
      if (next === null) return;
      event.preventDefault();
      onChange(options[next]);
      event.currentTarget.closest('[role="tablist"]')?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
    }}>{labelOf(option)}</button>;

  return <div role="tablist" aria-label={ariaLabel} className={styles.groups}>
    {pill('all', 0)}
    <div className={styles.groupGrid}>{groups.map((group, index) => pill(group.groupNo, index + 1))}</div>
  </div>;
}

export function StageGroupNav({ stages, ariaLabel = '階段', defaultStageId, children }: {
  stages: readonly StageNavItem[];
  ariaLabel?: string;
  /** Opened when the URL names no stage, e.g. the final placements. */
  defaultStageId?: string;
  /** One panel per stage, in the same order as `stages`. */
  children: ReactNode[];
}) {
  const searchParams = useSearchParams();
  const id = useId();
  const [stageId, setStageId] = useState(() => parseStageSelection(stages.map((stage) => stage.id), searchParams?.get('stage') ?? null, defaultStageId));
  const [groupsByStage, setGroupsByStage] = useState<ReadonlyMap<string, GroupSelection>>(() => new Map(stages.map((stage) => [
    stage.id,
    parseGroupSelection(stage.groups, searchParams?.get(groupTabQueryKey(stage.id)) ?? null),
  ])));

  const selectStage = (next: string) => {
    setStageId(next);
    replaceQuery('stage', next);
  };
  const selectGroup = (stage: string, group: GroupSelection) => {
    setGroupsByStage((current) => new Map(current).set(stage, group));
    replaceQuery(groupTabQueryKey(stage), String(group));
  };

  const openStage = stages.find((stage) => stage.id === stageId);

  // Only stages with more than one group hand their groups to the pills.
  const owned = new Map([...groupsByStage].filter(([stage]) => (stages.find((entry) => entry.id === stage)?.groups.length ?? 0) > 1));

  return <StageGroupContext.Provider value={owned}>
    <div className={styles.nav}>
      {stages.length > 1 || (stages[0]?.groups.length ?? 0) > 1 ? <>
        {/* Row 1: every stage, all in the same style. */}
        <div role="tablist" aria-label={ariaLabel} className={styles.stageTrack}>
          {stages.map((stage, index) => {
            const open = stage.id === stageId;
            return <button key={stage.id} type="button" role="tab" className={styles.stageButton} id={`${id}-tab-${index}`}
              aria-selected={open} aria-controls={`${id}-panel-${index}`} tabIndex={open ? 0 : -1}
              onClick={() => selectStage(stage.id)}
              onKeyDown={(event) => {
                const next = arrowIndex(event, index, stages.length);
                if (next === null) return;
                event.preventDefault();
                selectStage(stages[next].id);
                event.currentTarget.closest('[role="tablist"]')?.querySelectorAll<HTMLButtonElement>(`[id^="${id}-tab-"]`)[next]?.focus();
              }}>{stage.label}</button>;
          })}
        </div>
        {/* Row 2: the open stage's groups, only when it has more than one. */}
        {openStage !== undefined && openStage.groups.length > 1 && <div className={styles.groupRow}>
          <GroupPills groups={openStage.groups} value={groupsByStage.get(openStage.id) ?? 'all'}
            onChange={(group) => selectGroup(openStage.id, group)} ariaLabel={`${openStage.label}小組`} />
        </div>}
      </> : null}
      {stages.map((stage, index) => <div key={stage.id} role="tabpanel" id={`${id}-panel-${index}`}
        aria-labelledby={`${id}-tab-${index}`} hidden={stage.id !== stageId} className={styles.panel}>
        {children[index]}
      </div>)}
    </div>
  </StageGroupContext.Provider>;
}

/** Neutral segmented buttons (e.g. 連線圖／交叉表) that do not compete with primary actions. */
export function NeutralSegmented<T extends string>({ options, value, onChange, ariaLabel }: {
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  ariaLabel: string;
}) {
  const { trackRef, indicatorRef, ready } = useSegmentIndicator(value, 'var(--text)');
  return <div ref={trackRef} data-indicator-ready={ready || undefined} role="group" aria-label={ariaLabel} className={styles.segmented} style={{ position: 'relative', overflow: 'hidden', isolation: 'isolate' }}>
    <SegmentIndicator indicatorRef={indicatorRef} style={{ background: 'var(--surface)', borderRadius: 'var(--radius-sm)', boxShadow: 'var(--shadow-sm)' }} />
    {options.map((option) => <button key={option.value} type="button" className={styles.segment}
      style={{ position: 'relative', background: !ready && option.value === value ? 'var(--surface)' : 'transparent', boxShadow: !ready && option.value === value ? 'var(--shadow-sm)' : 'none', color: !ready && option.value === value ? 'var(--text)' : 'var(--text-muted)' }} aria-pressed={option.value === value} onClick={() => onChange(option.value)}>{option.label}</button>)}
  </div>;
}
