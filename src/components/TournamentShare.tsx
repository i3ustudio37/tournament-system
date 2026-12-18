'use client';

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Copy, Share, Check } from 'lucide-react';
import encodeQR from 'qr';
import { useLivePause } from '@/app/p/[slug]/phone/live-context';
import { tournamentShareUrl } from '@/lib/public/share';
import { ProductDialog } from './ProductDialog';
import styles from './TournamentShare.module.css';

export function TournamentShareButton({ code, name, label = `分享「${name}」`, info = false }: { code: string; name: string; label?: string; info?: boolean }) {
  const [open, setOpen] = useState(false);
  const { paused } = useLivePause();
  if (paused && open) setOpen(false);
  if (!tournamentShareUrl(code)) return null;
  return <>
    <button type="button" className={`${styles.trigger} ${info ? styles.info : ''}`} aria-label={label} onClick={(event) => { event.preventDefault(); event.stopPropagation(); setOpen(true); }}>
      <Share size={20} aria-hidden="true" />
    </button>
    {open && <TournamentShareSheet code={code} name={name} onClose={() => setOpen(false)} />}
  </>;
}

export function TournamentShareSheet({ code, name, onClose }: { code: string; name: string; onClose: () => void }) {
  const url = tournamentShareUrl(code);
  const [copied, setCopied] = useState<'code' | 'link' | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  if (!url) return null;
  async function copy(value: string, kind: 'code' | 'link') {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(kind);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(null), 1500);
    } catch { /* 複製未成功時保留原按鈕，讓使用者重試。 */ }
  }
  async function share() {
    if (!navigator.share) { await copy(url!, 'link'); return; }
    try { await navigator.share({ text: `${name}\n${url}` }); } catch { /* 取消系統分享後仍可重試。 */ }
  }
  return createPortal(<div className={styles.host}>
    <ProductDialog open title={name} onClose={onClose} placement="sheet" width={440}>
      <div className={styles.content}>
        <div data-share-qr className={styles.qr} role="img" aria-label="賽事 QR Code" dangerouslySetInnerHTML={{ __html: encodeQR(url, 'svg', { border: 4 }) }} />
        <p className={styles.code}>{code}</p>
        <div className={styles.actions}>
          <button type="button" className={styles.copy} onClick={() => void copy(code, 'code')} aria-live="polite">{copied === 'code' ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}{copied === 'code' ? '已複製' : '複製代碼'}</button>
          <button type="button" className={styles.share} onClick={() => void share()} aria-live="polite">{copied === 'link' ? <Check size={16} aria-hidden="true" /> : <Share size={16} aria-hidden="true" />}{copied === 'link' ? '已複製' : '分享'}</button>
        </div>
      </div>
    </ProductDialog>
  </div>, document.body);
}
