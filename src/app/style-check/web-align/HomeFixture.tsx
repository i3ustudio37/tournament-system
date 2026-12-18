'use client';
import { useState } from 'react';
import type { PublicTournamentV1 } from '@contract/v1';
import type { FollowLive } from '@/lib/public/follow-reader';
import { FollowList } from '@/app/_home/FollowList';
import { QrScanDialog } from '@/app/_home/QrScanDialog';
import styles from '@/app/_home/home.module.css';

/** Real home components; all live states are synthetic and no reader is mounted. */
export function HomeFixture({ snapshot }: { snapshot: PublicTournamentV1 }) {
  const [editing, setEditing] = useState(false), [scanning, setScanning] = useState(false);
  const [entries] = useState(() => Array.from({ length: 3 }, (_, index) => ({ code: `align-cup-${index + 1}`, name: index ? `2026 全國滾球錦標賽 ${index + 1}` : '2026 臺灣青年滾球錦標賽', teamIds: [], addedAt: '2026-08-01T00:00:00Z' })));
  const live = Object.fromEntries(entries.map(entry => [entry.code, { status: 'ok', snapshot: { ...snapshot, tournament: { ...snapshot.tournament, code: entry.code, name: entry.name } }, stale: false }])) as Record<string, FollowLive>;
  return <div className={styles.watch} data-home-fixture>
    <button type="button" className={styles.secondaryButton} onClick={() => setScanning(true)}>掃描 QR Code</button>
    <div className={styles.followsHeading}><h2>我的賽況</h2><button type="button" className={styles.textButton} onClick={() => setEditing(!editing)}>{editing ? '完成' : '編輯'}</button></div>
    <FollowList entries={entries} live={live} editing={editing} onDone={() => setEditing(false)} />
    {scanning && <QrScanDialog open onClose={() => setScanning(false)} onCode={async () => '本機畫面驗證，不連外查詢。'} />}
  </div>;
}
