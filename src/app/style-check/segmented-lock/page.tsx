'use client';

import { useState } from 'react';
import { Button, SegmentedControl } from '@/ds';
import styles from '@/app/(app)/t/[id]/stages/StagePlanEditor.module.css';

const options = [
  { value: 'timed', label: '限時' },
  { value: 'open', label: '不限時' },
];

export default function SegmentedLockSpecimen() {
  const [locked, setLocked] = useState(false);
  const [value, setValue] = useState('timed');

  return (
    <main style={{ display: 'grid', gap: 'var(--space-6)', padding: 'var(--space-6)' }}>
      <h1>分段按鈕</h1>
      <section>
        <h2>鎖定切換</h2>
        <fieldset className={styles.editorFieldset} disabled={locked}>
          <SegmentedControl
            id="toggled-segment"
            className={locked ? styles.lockedSegmented : styles.seg216}
            size="sm"
            tone="ink"
            options={options}
            value={value}
            onChange={setValue}
            disabled={locked}
            staticIndicator={locked}
          />
        </fieldset>
        <div style={{ display: 'flex', gap: 'var(--space-2)', marginTop: 'var(--space-3)' }}>
          <Button variant="secondary" onClick={() => setLocked(true)}>鎖定</Button>
          <Button variant="secondary" onClick={() => setLocked(false)}>解鎖</Button>
          <Button variant="secondary" disabled={locked} onClick={() => setValue(value === 'timed' ? 'open' : 'timed')}>切換選項</Button>
        </div>
      </section>
      <section>
        <h2>固定鎖定</h2>
        <fieldset className={styles.editorFieldset} disabled>
          <SegmentedControl
            id="locked-segment"
            className={styles.lockedSegmented}
            size="sm"
            tone="ink"
            options={options}
            value="timed"
            disabled
            staticIndicator
          />
        </fieldset>
      </section>
    </main>
  );
}
