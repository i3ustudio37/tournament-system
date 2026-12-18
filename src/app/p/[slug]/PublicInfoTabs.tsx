'use client';

import { use, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

import { NeutralSegmented } from '@/components/StageGroupNav';

import styles from './board.module.css';
import { RulesStreamContext, RulesStreamPanel } from './PublicRulesStream';

type InfoSection = 'roster' | 'rules' | 'event';

const ROSTER = { value: 'roster', label: '隊職員名單' } as const;
const RULES = { value: 'rules', label: '競賽規程' } as const;
const EVENT = { value: 'event', label: '賽事資訊' } as const;
const OPTIONS: readonly { value: InfoSection; label: string }[] = [ROSTER, EVENT];
const OPTIONS_WITH_RULES: readonly { value: InfoSection; label: string }[] = [ROSTER, RULES, EVENT];

/**
 * The 資訊 tab's sections. All are rendered on the server and stay in the
 * page; the switch only hides the others, so printing and the first paint need
 * no client state. A published board offers the rules section while it loads
 * and removes it only when the read confirms there are no public rules.
 */
export function PublicInfoTabs({
  roster,
  rules = null,
  event,
}: {
  roster: ReactNode;
  rules?: ReactNode;
  event: ReactNode;
}) {
  const [section, setSection] = useState<InfoSection>('roster');
  const source = use(RulesStreamContext);
  const switchRef = useRef<HTMLDivElement>(null);
  const previousSection = useRef<InfoSection>('roster');
  const hasRules = source !== null ? !source.absent
    : rules !== null && rules !== undefined && rules !== false;
  const rulesRemoved = section === 'rules' && !hasRules;
  const current = rulesRemoved ? 'roster' : section;
  if (rulesRemoved) setSection('roster');

  useLayoutEffect(() => {
    if (!hasRules && previousSection.current === 'rules') {
      switchRef.current?.querySelector('button')?.focus();
    }
    previousSection.current = current;
  }, [current, hasRules]);

  return (
    <div className={styles.infoPanel}>
      <div ref={switchRef} className={`no-print ${styles.infoSwitch}`}>
        <NeutralSegmented
          options={hasRules ? OPTIONS_WITH_RULES : OPTIONS}
          value={current}
          onChange={setSection}
          ariaLabel="資訊內容"
        />
      </div>
      <div hidden={current !== 'roster'} className={styles.infoSection}>{roster}</div>
      {hasRules && (
        <div hidden={current !== 'rules'} className={styles.infoSection}>
          {source === null ? rules : <RulesStreamPanel layout="desktop" />}
        </div>
      )}
      <div hidden={current !== 'event'} className={styles.infoSection}>{event}</div>
    </div>
  );
}
