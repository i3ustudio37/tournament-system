import type { ComponentPropsWithoutRef } from 'react';

import styles from './layout.module.css';

export type PageProps = ComponentPropsWithoutRef<'main'>;

export function Page({ className, ...props }: PageProps) {
  return (
    <main
      className={[styles.page, className].filter(Boolean).join(' ')}
      {...props}
    />
  );
}
