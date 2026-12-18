/* Source: src/app/(board)/board/[id]/charts/GroupChips.tsx @ d96ea36a */
import styles from './charts.module.css';

export function GroupChips<T extends string | number | null>({ groups, value, onChange }: {
  groups: { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  if (groups.length <= 1) return null;
  return <div className={styles.chips} role="group" aria-label="分組">
    {groups.map((group) => <button type="button" key={group.value ?? 'all'} aria-pressed={group.value === value} onClick={() => onChange(group.value)}>{group.label}</button>)}
  </div>;
}
