'use client';

import { useRouter } from 'next/navigation';
import { useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import Link from 'next/link';
import type { PublicDirectoryWhenV1 } from '@/lib/public/contract/v1-directory';
import { Icon, IconButton } from '@/ds';
import { SegmentFilter } from '@/components/SegmentFilter';
import { RefreshControl } from '@/components/RefreshControl';
import {
  FOLLOW_MESSAGES,
  joinTournament,
  parseTournamentCodeInput,
} from '@/lib/public/follows';
import { updateFollows } from '../p/[slug]/follow-store';
import { fetchFollowSnapshot } from '@/lib/public/follow-reader';
import { useFollowSnapshots } from './useFollowSnapshots';
import { FollowList } from './FollowList';
import { DirectoryList, type DirectoryListHandle } from './DirectoryList';
import { OfflineSnapshotRevalidation } from './OfflineSnapshotRevalidation';
import { QrScanDialog, canScanQr } from './QrScanDialog';
import styles from './home.module.css';

/** 格式不符、查無、未公開同一句話（ADR 0006）。 */
const NOT_FOUND_TEXT = '找不到這場賽事。請確認代碼或網址是否正確。';
const UNAVAILABLE_TEXT = '暫時無法連線，請稍後再試。';
type WatchTab = PublicDirectoryWhenV1 | 'following';
const PERIODS: { value: WatchTab; label: string }[] = [
  { value: 'following', label: '追蹤中' },
  { value: 'ongoing', label: '進行中' },
  { value: 'upcoming', label: '即將開始' },
  { value: 'recent', label: '最近結束' },
];


/** Shared code entry and follows; exactly one reader per visible watch region. */
export function WatchPanel({ signedIn = false }: { signedIn?: boolean }) {
  const { state, live, refreshAll } = useFollowSnapshots();
  const directory = useRef<DirectoryListHandle>(null);
  const [editing, setEditing] = useState(false);
  const [selected, setSelected] = useState<WatchTab | null>(null);
  const tab = selected ?? (state.tournaments.length > 0 ? 'following' : 'ongoing');
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [submitted, setSubmitted] = useState('');
  if (editing && state.tournaments.length === 0) setEditing(false);
  const refresh = async () => {
    await Promise.all([refreshAll(), directory.current?.refresh()]);
  };
  const filtered = state.tournaments.filter((entry) => {
    const snapshot = live[entry.code];
    const tournament = snapshot?.status === 'ok' ? snapshot.snapshot.tournament : null;
    return [tournament?.name ?? entry.name, tournament?.venue ?? ''].some((text) => text.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  });
  return <div className={styles.watch} data-home-watch data-refresh-scope>
    <OfflineSnapshotRevalidation />
    <div className={styles.codeGroup}>
      <CodeEntry />
      {!signedIn && <Link className={styles.textButton} href="/login">主辦方登入</Link>}
    </div>
    <section className={styles.follows} aria-labelledby="directory-title">
      <div className={styles.followsHeading}>
        <h2 id="directory-title">賽事列表</h2>
        <div className={styles.listActions}>
          {tab === 'following' && state.tournaments.length > 0 && <button type="button" className={styles.textButton} onClick={() => setEditing(!editing)}>{editing ? '完成' : '編輯'}</button>}
          {!searchOpen && <IconButton type="button" icon="search" variant="ghost" className={styles.searchButton} aria-label="搜尋賽事" onClick={() => setSearchOpen(true)} />}
          <RefreshControl pullScope="[data-home-watch]" onRefresh={refresh} label="重新整理我的賽況與賽事列表" />
        </div>
      </div>
      {searchOpen && <form className={styles.codeRow} onSubmit={(event) => {
        event.preventDefault();
        if (tab !== 'following') {
          if (submitted === query.trim()) void directory.current?.refresh();
          else setSubmitted(query.trim());
        }
      }}>
        <input autoFocus className={`${styles.codeInput} ${styles.searchInput}`} type="search" aria-label="搜尋賽事名稱或地點"
          placeholder="搜尋賽事名稱或地點" maxLength={100} value={query} onChange={(event) => setQuery(event.target.value)} />
        <button type="button" className={styles.textButton} onClick={() => { setSearchOpen(false); setQuery(''); setSubmitted(''); }}>取消</button>
      </form>}
      <SegmentFilter options={PERIODS} value={tab} label="賽事分頁" onChange={(value) => {
        setSelected(value); setEditing(false); setQuery(''); setSubmitted('');
      }} />
      {tab === 'following' ? filtered.length === 0 ? <p className={styles.empty}>還沒有加入賽事。</p> :
        <FollowList entries={filtered} live={live} editing={editing} onDone={() => setEditing(false)} /> :
        <DirectoryList ref={directory} when={tab} query={submitted} />}
    </section>
  </div>;
}

const subscribeNothing = () => () => {};

function CodeEntry() {
  const router = useRouter();
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [scanning, setScanning] = useState(false);
  // 伺服器與 hydration 一律 false，掛載後才看瀏覽器支援，避免 hydration 不一致。
  const scanSupported = useSyncExternalStore(subscribeNothing, canScanQr, () => false);

  /** 輸入與掃描共用：成功導到 `/p/<code>` 回 `null`，否則回錯誤訊息。 */
  const join = async (code: string): Promise<string | null> => {
    const result = await fetchFollowSnapshot(code);
    if (result.status !== 'ok') return result.status === 'not_found' ? NOT_FOUND_TEXT : UNAVAILABLE_TEXT;
    let outcome = 'joined';
    updateFollows((current) => {
      const joined = joinTournament(current, code, result.snapshot.tournament.name);
      outcome = joined.outcome;
      return joined.state;
    });
    if (outcome === 'limit') return FOLLOW_MESSAGES.tournamentLimit;
    router.push(`/p/${code}`);
    return null;
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    setError(null);
    const code = parseTournamentCodeInput(value);
    if (code === null) {
      setError(NOT_FOUND_TEXT);
      return;
    }
    setPending(true);
    const failure = await join(code);
    if (failure !== null) {
      setPending(false);
      setError(failure);
    }
  };

  /** 掃到的代碼已由 `codeFromScannedText` 驗過；錯誤訊息顯示在掃描畫面上。 */
  const joinScanned = async (code: string): Promise<string | null> => {
    setError(null);
    setPending(true);
    const failure = await join(code);
    if (failure !== null) setPending(false);
    return failure;
  };

  return <>
    <form className={styles.codeForm} onSubmit={submit} noValidate>
      <label htmlFor="home-code" className={styles.codeLabel}>輸入賽事代碼</label>
      <div className={styles.codeRow}>
        <input
          id="home-code"
          className={styles.codeInput}
          value={value}
          onChange={(event) => setValue(event.target.value)}
          placeholder="例如 2026-open-k3m9px"
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="go"
          aria-describedby={error ? 'home-code-error' : undefined}
          aria-invalid={error ? true : undefined}
        />
        <button type="submit" className={styles.codeSubmit} disabled={pending}>
          {pending ? '讀取中…' : '查看'}
        </button>
        {scanSupported && <button type="button" className={styles.scanButton} aria-label="掃描 QR Code" disabled={pending} onClick={() => setScanning(true)}>
          <Icon name="scan-qr-code" className={styles.scanIcon} />
        </button>}
      </div>
      {error !== null && <p id="home-code-error" className={styles.codeError} role="alert">{error}</p>}
    </form>
    {scanning && <QrScanDialog open onClose={() => setScanning(false)} onCode={joinScanned} />}
  </>;
}
