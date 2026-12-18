'use client';

import { useState } from 'react';
import { Button, IconButton } from '@/ds';
import styles from './intro.module.css';

export function IntroShare({ name, url }: { name: string; url: string }) {
  const [status, setStatus] = useState<string | null>(null);

  async function share() {
    const target = new URL(url, window.location.origin).href;
    setStatus(null);
    try {
      if (navigator.share) {
        await navigator.share({ title: name, url: target });
      } else {
        await navigator.clipboard.writeText(target);
        setStatus('已複製網址');
      }
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) setStatus('無法分享，請複製瀏覽器中的網址。');
    }
  }

  return <div className={styles.share}>
    <div className={styles.phoneShare}><IconButton icon="5071-share" round variant="secondary" aria-label="分享賽事" onClick={share} /></div>
    <div className={styles.desktopShare}><Button iconLeft="share" variant="secondary" onClick={share}>分享賽事</Button></div>
    {status && <span role="status" className={styles.shareStatus}>{status}</span>}
  </div>;
}
