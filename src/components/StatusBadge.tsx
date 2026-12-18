import { Badge, Icon } from '@/ds';
import { STATUS, type LifecycleKey, type StatusDefinition, type StatusKey } from '@/lib/ui/status';
import styles from './StatusBadge.module.css';

export interface StatusBadgeProps {
  status: StatusKey | LifecycleKey;
  label?: string;
  size?: 'sm' | 'md';
  semanticColor?: boolean;
  /** Keep the existing icon appearance when applying semantic text color. */
  preserveIconSize?: boolean;
}

export function StatusBadge({ status, label, size = 'sm', semanticColor = false, preserveIconSize = false }: StatusBadgeProps) {
  const definition: StatusDefinition = STATUS[status];
  const hue = definition.tone === 'neutral' ? 'var(--text-muted)' : `var(--${definition.tone})`;

  const standardIcon = semanticColor && !preserveIconSize;

  return (
    <span className={`${styles.root}${definition.live ? ` ${styles.live}` : ''}`}>
      <Badge tone={definition.tone} variant="soft" size={size} style={semanticColor ? undefined : { color: 'var(--text)' }}>
        <Icon name={definition.icon} color={standardIcon ? 'currentColor' : hue} className={standardIcon ? undefined : styles.icon}
          size={standardIcon ? 14 : undefined} />
        {label || definition.label}
      </Badge>
    </span>
  );
}
