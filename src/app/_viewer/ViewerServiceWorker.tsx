'use client';

import { useEffect } from 'react';

export function ViewerServiceWorker() {
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    void navigator.serviceWorker.register('/sw.js?v=' + process.env.NEXT_PUBLIC_APP_VERSION, { scope: '/' })
      .catch(() => { /* 不支援或註冊失敗時，保留正常線上瀏覽。 */ });
  }, []);

  return null;
}
