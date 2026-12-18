import { Icon, SegmentedControl } from '@/ds';
import { scheduleViewLinks } from '@/lib/stages/generate-panel-model';
import type { GenerateScheduleView } from '@/lib/organizer-flow';
import styles from './ScheduleInspection.module.css';

const icons: Record<string, string> = { 摘要: 'list', 賽程表: 'calendar-days', 對戰圖: 'network' };

export function ScheduleViewTabs({ tournamentId, selected, view, mapHref, showIcons = true }: {
  tournamentId: string;
  selected: { divisionOrder: number } | null;
  view: GenerateScheduleView;
  mapHref?: (href: string) => string;
  showIcons?: boolean;
}) {
  const links = scheduleViewLinks(tournamentId, selected, view);
  return <SegmentedControl as="nav" className={showIcons ? styles.viewTabs : styles.summaryTabs} aria-label="賽程檢視"
    size="sm" tone="ink" staticIndicator value={links.find((link) => link.active)?.label}
    options={links.map(({ href, label }) => ({
      href: mapHref?.(href) ?? href,
      value: label,
      label: <>{showIcons && <Icon name={icons[label]} size={14} />}{label}</>,
    }))} />;
}
