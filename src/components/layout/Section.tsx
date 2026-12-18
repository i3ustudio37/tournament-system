import type { ComponentPropsWithoutRef, ReactNode } from 'react';

import styles from './layout.module.css';

export interface SectionProps
  extends Omit<ComponentPropsWithoutRef<'section'>, 'title'> {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
}

export function Section({
  title,
  description,
  actions,
  children,
  className,
  ...props
}: SectionProps) {
  return (
    <section
      className={[styles.section, className].filter(Boolean).join(' ')}
      {...props}
    >
      <div className={styles.sectionHeader}>
        <div className={styles.sectionCopy}>
          <h2 className={styles.sectionLabel}>{title}</h2>
          {description ? (
            <div className={styles.sectionDescription}>{description}</div>
          ) : null}
        </div>
        {actions ? <div className={styles.sectionActions}>{actions}</div> : null}
      </div>
      <div className={styles.sectionContent}>{children}</div>
    </section>
  );
}
