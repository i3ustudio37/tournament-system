import type { ComponentPropsWithoutRef, ReactNode } from 'react';

import styles from './layout.module.css';

export interface PageHeaderProps
  extends Omit<ComponentPropsWithoutRef<'header'>, 'title'> {
  title: ReactNode;
  breadcrumb?: ReactNode;
  meta?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
}

export function PageHeader({
  title,
  breadcrumb,
  meta,
  description,
  actions,
  className,
  ...props
}: PageHeaderProps) {
  return (
    <header
      className={[styles.pageHeader, className].filter(Boolean).join(' ')}
      {...props}
    >
      {breadcrumb ? (
        <nav aria-label="麵包屑" className={styles.breadcrumb}>
          {breadcrumb}
        </nav>
      ) : null}
      <div className={styles.pageHeaderMain}>
        <div className={styles.pageHeaderCopy}>
          <h1 className={styles.pageTitle}>{title}</h1>
          {meta ? <div className={styles.pageMeta}>{meta}</div> : null}
          {description ? (
            <div className={styles.pageDescription}>{description}</div>
          ) : null}
        </div>
        {actions ? <div className={styles.pageActions}>{actions}</div> : null}
      </div>
    </header>
  );
}
