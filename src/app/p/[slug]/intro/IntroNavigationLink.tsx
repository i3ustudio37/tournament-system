import type { ReactNode } from 'react';
import { ButtonLink } from '@/ds';
import styles from './intro.module.css';

export function IntroNavigationLink({ href, children }: { href: string; children: ReactNode }) {
  return <ButtonLink href={href} nativeLink={/^\/p\/[^/]+\/intro$/.test(href)} variant="secondary" iconRight="chevron-right" className={styles.rowLink}
    style={{ justifyContent: 'space-between', paddingInline: 'var(--space-4)', background: 'var(--surface)', fontSize: 16 }} block>
    {children}
  </ButtonLink>;
}
