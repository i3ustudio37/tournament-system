'use client';

import { useEffect, useRef, useState } from 'react';
import { Button, Callout, Card } from '@/ds';
import { IntroHero } from '@/app/p/[slug]/intro/IntroHero';
import { isIntroAssetId } from '@/lib/intro/content';
import type { TournamentIntro } from '@/lib/intro/model';
import { introUploadRequest, resizeIntroFile, sendIntroImage, uploadMessages } from './editor-upload';
import styles from './editor.module.css';

type Operation = { canceled: boolean; assetId?: string; abort?: () => void };
type Progress = { file: string; percent: number; phase: 'upload' | 'saving' | 'canceled' };

export function HeroEditor({ intro, tournamentId, assetCount, onCount, commit }: {
  intro: TournamentIntro;
  tournamentId: string;
  assetCount: number | null;
  onCount: (count?: number) => void;
  commit: (assetId: string | null) => Promise<string | null>;
}) {
  const input = useRef<HTMLInputElement>(null);
  const operation = useRef<Operation | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const path = `/t/${tournamentId}/intro/upload`;

  useEffect(() => () => {
    if (operation.current) { operation.current.canceled = true; operation.current.abort?.(); }
  }, []);

  async function discard(assetId: string) {
    try {
      const result = await introUploadRequest(`${path}/cancel`, { 'x-intro-asset': assetId });
      onCount(result.count);
    } catch { onCount(); }
  }

  async function upload(file: File) {
    if (operation.current || removing) return;
    const pending: Operation = { canceled: false };
    operation.current = pending;
    setError(null);
    setProgress({ file: file.name, percent: 0, phase: 'upload' });
    try {
      const { body, extension } = await resizeIntroFile(file);
      if (pending.canceled) return;
      const reservation = await introUploadRequest(`${path}/reserve`, { 'x-intro-request': crypto.randomUUID() });
      if (!isIntroAssetId(reservation.assetId)) throw new Error('unavailable');
      pending.assetId = reservation.assetId;
      if (pending.canceled) return;
      onCount(reservation.count);
      const sender = sendIntroImage(path, reservation.assetId, body, extension, (percent) => {
        if (!pending.canceled) setProgress({ file: file.name, percent, phase: 'upload' });
      });
      pending.abort = sender.abort;
      const result = await sender.result;
      if (pending.canceled) return;
      setProgress({ file: file.name, percent: 100, phase: 'saving' });
      onCount(result.count);
      const failure = await commit(result.assetId);
      if (failure) setError(failure);
      else pending.assetId = undefined;
    } catch (cause) {
      if (!pending.canceled) {
        const code = cause instanceof Error ? cause.message : '';
        setError(Object.hasOwn(uploadMessages, code) ? uploadMessages[code] : '無法完成上傳，請稍後再試。');
        onCount();
      }
    } finally {
      if (pending.assetId) void discard(pending.assetId);
      if (operation.current === pending) operation.current = null;
      if (!pending.canceled) setProgress(null);
    }
  }

  function cancel() {
    const pending = operation.current;
    if (!pending) return;
    pending.canceled = true;
    pending.abort?.();
    setProgress(current => current && { ...current, phase: 'canceled' });
  }

  async function remove() {
    setError(null);
    setRemoving(true);
    try { setError(await commit(null)); }
    finally { setRemoving(false); }
  }

  const full = assetCount !== null && assetCount >= 20;
  const busy = removing || (progress !== null && progress.phase !== 'canceled');
  return <Card padding="var(--space-4)">
    <div className={styles.heroEditor}>
      <h3 style={{ margin: 0 }}>主視覺</h3>
      <div className={styles.heroLayout}>
        <div className={styles.heroPreview}>
          <IntroHero intro={intro} ownerId={tournamentId} />
        </div>
        <div className={styles.heroControls}>
          <div className={styles.heroActions}>
            <input ref={input} type="file" aria-label="選擇主視覺圖片" accept="image/jpeg,image/png,image/webp" hidden onChange={event => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = '';
              if (file) void upload(file);
            }} />
            <Button type="button" variant="secondary" size="sm" iconLeft="image" disabled={busy || full}
              onClick={() => input.current?.click()}>{intro.heroAssetId ? '更換圖片' : '上傳圖片'}</Button>
            {intro.heroAssetId && <Button type="button" variant="ghost" size="sm" disabled={busy}
              onClick={() => void remove()}>移除主視覺</Button>}
            {full && <span>{uploadMessages.full}</span>}
          </div>
          {progress && <div className={`${styles.progress} ${styles.heroProgress}`} role="status">
            <span>{progress.file}</span>
            <span>{progress.phase === 'canceled' ? '已取消上傳' : progress.phase === 'saving' ? '正在儲存主視覺' : `上傳中 ${progress.percent}%`}</span>
            {progress.phase === 'upload' && <><progress max="100" value={progress.percent} aria-label="主視覺上傳進度" />
              <Button type="button" variant="secondary" size="sm" onClick={cancel}>取消</Button></>}
          </div>}
        </div>
      </div>
      {error && <Callout tone="danger" role="alert" body={error} />}
    </div>
  </Card>;
}
