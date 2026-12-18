'use client';

import Link from 'next/link';
import { useState } from 'react';
import { TournamentShareButton } from '@/components/TournamentShare';
import { ProductDialog } from '@/components/ProductDialog';
import { Button, Icon } from '@/ds';
import { clearStaleTeams, removeTournament, staleFollowedTeamIds, type FollowedTournament } from '@/lib/public/follows';
import { homeMeta, homeOfflineLine, homeStatus } from '@/lib/public/home-card';
import { updateFollows } from '../p/[slug]/follow-store';
import type { FollowLive } from '@/lib/public/follow-reader';
import { StatusBadge } from './StatusBadge';
import styles from './home.module.css';

const UNAVAILABLE_TEXT = '暫時無法連線，請稍後再試。';
const WITHDRAWN_TEXT = '這場賽事已取消公開或代碼已失效，無法顯示賽況。';

export function FollowList({ entries, live, editing = false, onDone }: {
  entries: readonly FollowedTournament[];
  live: Record<string, FollowLive>;
  editing?: boolean;
  onDone?: () => void;
}) {
  const [previousEditing, setPreviousEditing] = useState(editing);
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const [previousEntries, setPreviousEntries] = useState(entries);
  const [confirming, setConfirming] = useState(false);
  if (previousEntries !== entries) {
    setPreviousEntries(entries);
    if ([...checked].some((code) => !entries.some((entry) => entry.code === code))) {
      setChecked(new Set(entries.filter((entry) => checked.has(entry.code)).map((entry) => entry.code)));
      setConfirming(false);
    }
  }
  if (previousEditing !== editing) {
    setPreviousEditing(editing); setChecked(new Set()); setConfirming(false);
  }
  const toggle = (code: string) => setChecked((current) => {
    const next = new Set(current);
    if (next.has(code)) next.delete(code);
    else next.add(code);
    return next;
  });
  const removeChecked = () => {
    updateFollows((current) => ({ ...current, tournaments: current.tournaments.filter((entry) => !checked.has(entry.code)) }));
    setConfirming(false);
    setChecked(new Set());
    onDone?.();
  };
  return <>
    <ul className={styles.followList}>{[...entries].reverse().map((entry) => <li key={entry.code}>
      <FollowCard entry={entry} live={live[entry.code] ?? { status: 'loading' }} editing={editing} checked={checked.has(entry.code)} onToggle={() => toggle(entry.code)} />
    </li>)}</ul>
    {editing && <button type="button" className={`${styles.secondaryButton} ${styles.removeSelected}`} disabled={checked.size === 0} onClick={() => setConfirming(true)}>移除（{checked.size}）</button>}
    <ProductDialog open={editing && confirming} title={`移除 ${checked.size} 場賽事？`} onClose={() => setConfirming(false)}
      footer={<>
        <Button type="button" variant="secondary" onClick={() => setConfirming(false)}>取消</Button>
        <Button type="button" variant="danger" onClick={removeChecked}>移除</Button>
      </>} />
  </>;
}

function FollowCard({ entry, live, editing, checked, onToggle }: {
  entry: FollowedTournament; live: FollowLive; editing: boolean; checked: boolean; onToggle: () => void;
}) {
  const snapshot = live.status === 'ok' ? live.snapshot : null;
  const name = snapshot?.tournament.name ?? (entry.name || entry.code);
  const stale = snapshot ? staleFollowedTeamIds(entry, snapshot.teams.map((t) => t.id)).length : 0;
  const meta = snapshot ? homeMeta(snapshot) : null;
  const offline = homeOfflineLine(live);
  const remove = () => updateFollows((current) => removeTournament(current, entry.code));
  const content = <div className={styles.cardHead}>
    <div className={styles.rowText}>
      <h3 className={styles.directoryName}>{live.status === 'not_found' || editing ? name : <Link className={styles.followLink} href={`/p/${entry.code}`}>{name}</Link>}</h3>
      {meta && <p className={styles.directoryMeta}>{meta}</p>}
      {snapshot && <div className={styles.directoryBadges}><StatusBadge status={homeStatus(snapshot)} /></div>}
    </div>
    {live.status !== 'not_found' && <>
      <span className={styles.shareAccessory} data-edit-accessory inert={editing} style={{ visibility: editing ? 'hidden' : undefined }}><TournamentShareButton code={entry.code} name={name} /></span>
      <Icon name="chevron-right" size={18} className={styles.chevron} aria-hidden="true" style={{ visibility: editing ? 'hidden' : undefined }} />
    </>}
  </div>;

  return <div className={styles.followEntry} data-follow-entry={entry.code} data-editing={editing || undefined}>
    <label className={styles.selectionTarget} aria-hidden={!editing || undefined} inert={!editing}>
      <input type="checkbox" aria-label={`選取 ${name}`} disabled={!editing} checked={checked} onChange={onToggle} />
    </label>
    <article className={`${styles.card} ${styles.followCard}`} data-follow-card={entry.code}
    onClick={editing ? (event) => {
      if (!(event.target as HTMLElement).closest('button, input')) onToggle();
    } : undefined}>
    {content}
    {live.status === 'not_found' && <div className={styles.problem} role="status">
      <p>{WITHDRAWN_TEXT}</p>
      <button type="button" className={styles.textButton} inert={editing} style={{ visibility: editing ? 'hidden' : undefined }} onClick={remove}>移除</button>
    </div>}
    {offline && <p className={styles.rowNotice} role="status">{offline}</p>}
    {live.status === 'unavailable' && <p className={styles.rowNotice}>{UNAVAILABLE_TEXT}</p>}
    {live.status === 'loading' && <p className={styles.rowNotice}>讀取中…</p>}
    {stale > 0 && <div className={styles.notice}>
      <p>有 {stale} 支追蹤的隊伍已不在名單中</p>
      <button type="button" className={styles.textButton}
        onClick={() => snapshot && updateFollows((current) => clearStaleTeams(current, entry.code, snapshot.teams.map((t) => t.id)))}>清除</button>
    </div>}
  </article></div>;
}
