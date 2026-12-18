'use client';

import { Children, useId, useState, type ReactNode } from 'react';
import { useSearchParams } from 'next/navigation';

import { Tabs } from '@/ds';
import {
  buildGroupTabModel,
  groupTabQueryKey,
  parseGroupSelection,
  type GroupSelection,
  type GroupTabOption,
} from '@/lib/stages/group-tabs';

import { GroupPills, useOwnedGroupSelection } from './StageGroupNav';
import styles from './StageGroupTabs.module.css';

function GroupPanels({ groups, selected, tabsId, children }: {
  groups: readonly GroupTabOption[];
  selected: GroupSelection;
  tabsId?: string;
  children: ReactNode;
}) {
  const childrenByGroup = Children.toArray(children);
  return <div className={styles.panels}>
    {groups.map((group, index) => <div key={group.groupNo} role={tabsId ? 'tabpanel' : undefined}
      id={tabsId ? `${tabsId}-${group.groupNo}-panel` : undefined}
      aria-labelledby={tabsId ? `${tabsId}-${group.groupNo}` : undefined}
      hidden={selected !== 'all' && selected !== group.groupNo} className={styles.panel}>
      {childrenByGroup[index]}
    </div>)}
  </div>;
}

/**
 * One stage's groups.
 *
 * Inside an organizer `StageGroupNav` the group pills live in the stage
 * control above, so this renders only the selected panels. `variant="pills"`
 * shows the same organizer pills on their own (the stages page). Without
 * either, the original underline tabs remain — the public page uses those.
 */
export function StageGroupTabs({
  stageId,
  groups,
  ariaLabel,
  variant = 'tabs',
  children,
}: {
  stageId: string;
  groups: readonly GroupTabOption[];
  ariaLabel: string;
  variant?: 'tabs' | 'pills';
  children: ReactNode;
}) {
  const searchParams = useSearchParams();
  const owned = useOwnedGroupSelection(stageId);
  const [pill, setPill] = useState<GroupSelection>(() => parseGroupSelection(groups, searchParams?.get(groupTabQueryKey(stageId)) ?? null));
  const model = buildGroupTabModel(stageId, groups, searchParams?.get(`group.${stageId}`) ?? null);
  const childrenByGroup = Children.toArray(children);
  const tabsId = `stage-groups-${useId()}`;

  if (!model.showTabs) return <>{children}</>;
  if (owned !== undefined) return <GroupPanels groups={groups} selected={owned}>{children}</GroupPanels>;

  function selectGroup(value: string) {
    const params = new URLSearchParams(searchParams?.toString() ?? '');
    params.set(model.queryKey, value);
    const query = params.toString();
    const url = `${window.location.pathname}${query.length > 0 ? `?${query}` : ''}${window.location.hash}`;
    window.history.replaceState(null, '', url);
  }

  if (variant === 'pills') {
    return <div className={styles.root}>
      <div className={styles.tabScroller}>
        <GroupPills groups={groups} value={pill} ariaLabel={ariaLabel} idPrefix={tabsId}
          onChange={(value) => { setPill(value); selectGroup(String(value)); }} />
      </div>
      <GroupPanels groups={groups} selected={pill} tabsId={tabsId}>{children}</GroupPanels>
    </div>;
  }

  return (
    <div className={styles.root}>
      <div className={styles.tabScroller}>
        <Tabs
          id={tabsId}
          aria-label={ariaLabel}
          value={model.selectedGroupNo === null ? '' : String(model.selectedGroupNo)}
          onChange={selectGroup}
          items={model.items.map((item) => ({ value: item.value, label: item.text }))}
          className={styles.tabs}
        />
      </div>
      <div className={styles.panels}>
        {model.items.map((item, index) => {
          const active = item.groupNo === model.selectedGroupNo;
          return (
            <div
              key={item.groupNo}
              id={`${tabsId}-panel-${item.value}`}
              role="tabpanel"
              aria-labelledby={`${tabsId}-tab-${item.value}`}
              tabIndex={0}
              hidden={!active}
              className={styles.panel}
            >
              {childrenByGroup[index]}
            </div>
          );
        })}
      </div>
    </div>
  );
}
