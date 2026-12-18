import type { ReactNode } from 'react';
import { OrganizerDeviceGate } from '@/components/OrganizerDeviceGate';
import { BrandFooter } from '@/components/AppIdentity';
import styles from './t/[id]/OrganizerFlowShell.module.css';

export default function OrganizerLayout({ children }: { children: ReactNode }) {
  return <OrganizerDeviceGate>
    <div className={styles.organizerLayout}>
      <div className={styles.content}>{children}</div>
      <BrandFooter className={styles.siteFooter} />
    </div>
  </OrganizerDeviceGate>;
}
