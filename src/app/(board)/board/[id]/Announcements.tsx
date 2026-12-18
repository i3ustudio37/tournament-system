'use client';

import { newRowIds } from '@/lib/board/new-row-ids';
import { useDelayedFlag } from '@/lib/board/use-delayed-flag';

import { useEffect, useState } from 'react';
import { Icon } from '@/ds';
import type { PublicAnnouncementV1 } from '@/lib/public/contract/v1';
import { normalizeAnnouncementBody } from '@/lib/public/announcements';
import { taipeiDay } from '@/lib/board/model';
import { ANNOUNCEMENT_DAILY_LIMIT, announcementForm, announcementQuota } from '@/lib/board/announcements';
import { postAnnouncement, deleteAnnouncement } from '@/app/(app)/t/[id]/publish/actions';
import { BoardDialog } from './BoardDialog';
import { useBoardMutation } from './useBoardMutation';
import { PendingIcon } from './PendingIcon';
import styles from './notices.module.css';

export const announcementActions = { postAnnouncement, deleteAnnouncement };
export type AnnouncementActions = typeof announcementActions;
export interface AnnouncementInitialUi { body?: string; confirm?: 'post' | string; limited?: boolean }
export function Announcements({ tournamentId, items, now, offline, onClose, onRefresh, onOffline, actions = announcementActions, initialUi }: {
  tournamentId: string; items: PublicAnnouncementV1[]; now: number; offline: boolean; onClose: () => void; onRefresh: () => void; onOffline?: () => void; actions?: AnnouncementActions; initialUi?: AnnouncementInitialUi;
}) {
  const [seenItems, setSeenItems] = useState(items);
  const [added, setAdded] = useState(new Set<string>());
  const [deleting, setDeleting] = useState<string | null>(null);
  if (seenItems !== items) { setAdded(newRowIds(seenItems, items)); setSeenItems(items); }
  const [body, setBody] = useState(initialUi?.body ?? '');
  const [clientKey, setClientKey] = useState('');
  const [confirm, setConfirm] = useState<string | null>(initialUi?.confirm ?? null);
  const [limitedDay, setLimitedDay] = useState<string | null>(initialUi?.limited ? taipeiDay(now) : null);
  const [error, setError] = useState<string | null>(null);
  const { pending, run } = useBoardMutation(onRefresh);
  const loading = useDelayedFlag(pending);
  const storageKey = `board-announcement-limit:${tournamentId}`;
  useEffect(() => {
    const stored = sessionStorage.getItem(storageKey);
    // Hydrate this tab's external session state only after SSR to avoid mismatch.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (stored === taipeiDay(now)) setLimitedDay(stored);
    else if (stored) { sessionStorage.removeItem(storageKey); setLimitedDay(null); }
  }, [storageKey, now]);
  const { today, remaining, exhausted } = announcementQuota(items, now, limitedDay);
  const count = Array.from(normalizeAnnouncementBody(body)).length;
  const selected = today.find((item) => item.id === confirm);
  function submit() {
    if (offline || !confirm || (confirm === 'post' && (exhausted || count < 1 || count > 200))) return;
    run(async () => {
      setError(null);
      if (confirm !== 'post') setDeleting(confirm);
      const result = confirm === 'post'
        ? await actions.postAnnouncement({ error: null, savedAt: null }, announcementForm(tournamentId, { body, clientKey }))
        : await actions.deleteAnnouncement({ error: null, savedAt: null }, announcementForm(tournamentId, { announcementId: confirm }));
      if (result.error === ANNOUNCEMENT_DAILY_LIMIT && confirm === 'post') {
        const day = taipeiDay(now);
        sessionStorage.setItem(storageKey, day);
        setLimitedDay(day);
      }
      setError(result.error);
      if (result.savedAt !== null && result.error === null) return true;
      setDeleting(null);
      return false;
    }, () => {
      if (confirm === 'post') { setBody(''); setClientKey(''); }
      else { sessionStorage.removeItem(storageKey); setLimitedDay(null); setDeleting(null); }
      setConfirm(null);
    }, () => { setDeleting(null); setError('無法儲存，請稍後再試。'); onOffline?.(); });
  }
  return <>
    <BoardDialog classNameHost={confirm ? styles.announcementHost : undefined} label="公告" active={!confirm} pending={pending} onClose={onClose}>
      <div className={styles.header}><h2>公告</h2><button className={styles.close} aria-label="關閉" disabled={pending} onClick={onClose}><Icon name="x" size={20} /></button></div>
      <div className={styles.body}>
        <textarea aria-label="公告內文" className={styles.textarea} value={exhausted ? '' : body} disabled={exhausted || pending} onChange={(event) => { setBody(event.target.value); setClientKey(globalThis.crypto.randomUUID()); }} />
        <div className={styles.meta}>{exhausted ? <span className={styles.offnote}>今天的 10 則已用完</span> : <><span>{count}／200</span><span>今天還可以發 {remaining} 則</span></>}<span className={styles.spacer} /><button className={styles.primary} disabled={offline || exhausted || pending || count < 1 || count > 200} onClick={() => { if (!clientKey) setClientKey(globalThis.crypto.randomUUID()); setError(null); setConfirm('post'); }}>發布</button></div>
        <div className={styles.section}>今天</div>
        <ul className={styles.list}>{today.map((item) => <li key={item.id} className={`${added.has(item.id) ? styles.newAnnouncement : ''} ${deleting === item.id ? styles.deleting : ''}`}><time>{new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(item.createdAt))}</time><p>{item.body}</p><button type="button" aria-label="刪除" className={`${styles.secondary} ${styles.danger} ${styles.deleteIcon}`} disabled={offline || pending} onClick={() => { setError(null); setConfirm(item.id); }}><Icon name="trash-2" size={18} /></button></li>)}</ul>
        {!confirm && error && <p role="alert">{error}</p>}
      </div>
    </BoardDialog>
    {confirm && <div className={styles.announcementOverlay} />}
    {confirm && <BoardDialog classNameHost={styles.announcementConfirmHost} backdrop={false} alert label={confirm === 'post' ? '發布後會推播，收不回' : '刪除這則公告？'} className={styles.confirm} pending={pending} onClose={() => { setConfirm(null); setError(null); }}>
      <div className={styles.header}><h3>{confirm === 'post' ? '發布後會推播，收不回' : '刪除這則公告？'}</h3><button type="button" className={styles.close} aria-label="關閉" disabled={pending} onClick={() => { setConfirm(null); setError(null); }}><Icon name="x" size={20} /></button></div>
      <div className={styles.body}><div className={styles.quote}>{confirm === 'post' ? body : selected?.body}</div>{error && <p role="alert">{error}</p>}</div>
      <div className={styles.footer}><span className={styles.spacer} /><button className={styles.secondary} disabled={pending} onClick={() => { setConfirm(null); setError(null); }}>返回</button><button type="button" aria-busy={loading || undefined} className={confirm === 'post' ? styles.primary : `${styles.secondary} ${styles.danger}`} disabled={offline || pending || loading || (confirm === 'post' && exhausted)} onClick={submit}><PendingIcon pending={loading} />{confirm === 'post' ? '確定發布' : '刪除'}</button></div>
    </BoardDialog>}
  </>;
}
