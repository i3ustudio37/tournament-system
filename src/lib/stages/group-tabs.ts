export interface GroupTabOption {
  groupNo: number;
  /** S12b group letter, such as `E`. */
  label: string;
}

export interface GroupTabItem extends GroupTabOption {
  value: string;
  text: string;
}

export interface GroupTabModel {
  queryKey: string;
  selectedGroupNo: number | null;
  showTabs: boolean;
  items: GroupTabItem[];
}

export function groupTabQueryKey(stageId: string): string {
  return `group.${stageId}`;
}

export function buildGroupTabModel(
  stageId: string,
  groups: readonly GroupTabOption[],
  queryValue: string | null,
): GroupTabModel {
  const requestedGroupNo = queryValue !== null && /^[1-9]\d*$/.test(queryValue)
    ? Number(queryValue)
    : null;
  const selectedGroupNo = requestedGroupNo !== null
    && Number.isSafeInteger(requestedGroupNo)
    && groups.some((group) => group.groupNo === requestedGroupNo)
    ? requestedGroupNo
    : groups[0]?.groupNo ?? null;

  return {
    queryKey: groupTabQueryKey(stageId),
    selectedGroupNo,
    showTabs: groups.length > 1,
    items: groups.map((group) => ({
      ...group,
      value: String(group.groupNo),
      text: `${group.label} 組`,
    })),
  };
}

/** A group pill choice: one group, or「全部」. */
export type GroupSelection = number | 'all';

/** Organizer group pills (#6): `all` or a known group, else the first group. */
export function parseGroupSelection(
  groups: readonly GroupTabOption[],
  queryValue: string | null,
): GroupSelection {
  if (queryValue === 'all') return 'all';
  const requested = queryValue !== null && /^[1-9]\d*$/.test(queryValue) ? Number(queryValue) : null;
  if (requested !== null && groups.some((group) => group.groupNo === requested)) return requested;
  return groups[0]?.groupNo ?? 'all';
}

/** Which stage is open: the requested one when it exists, else the fallback, else the first. */
export function parseStageSelection(
  stageIds: readonly string[],
  queryValue: string | null,
  fallback?: string,
): string | null {
  if (queryValue !== null && stageIds.includes(queryValue)) return queryValue;
  if (fallback !== undefined && stageIds.includes(fallback)) return fallback;
  return stageIds[0] ?? null;
}
