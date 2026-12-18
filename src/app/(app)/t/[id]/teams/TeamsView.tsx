import type { ReactNode } from 'react';

import { Page, PageHeader, Stack } from '@/components/layout';

import styles from './teams.module.css';

export function TeamsView({
  title = '隊伍名單',
  meta,
  divisionNavigation,
  children,
}: {
  title?: ReactNode;
  meta?: ReactNode;
  divisionNavigation?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Page className={styles.page}>
      <PageHeader
        className={styles.screenHeading}
        title={title}
        meta={meta}
        description={
          divisionNavigation ? (
            <nav className={styles.screenOnly} aria-label="切換組別"><Stack direction="row" wrap gap={2}>
              {divisionNavigation}
            </Stack></nav>
          ) : undefined
        }
      />
      {children}
    </Page>
  );
}
