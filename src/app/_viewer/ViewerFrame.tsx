import type { ReactNode } from 'react';
import styles from './viewer.module.css';

/** Published boards retain their content container and refresh scope at every width. */
export function ViewerFrame({ children }: { children?: ReactNode }) {
  return <div className={styles.frame} data-viewer-frame>
    <div className={styles.content} data-viewer-content data-refresh-scope>{children}</div>
  </div>;
}
