/* eslint-disable no-restricted-syntax -- The manifest is read by the OS, not CSS: colours must be literal (n-900, the icon background). */
import type { MetadataRoute } from 'next';

/** 加到主畫面（#121）：名稱與 iOS App「賽事資訊」一致，從主畫面開到觀眾首頁。 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: '賽事資訊',
    short_name: '賽事資訊',
    description: '輸入賽事代碼查看賽程、比分與排名，並追蹤隊伍賽況。',
    lang: 'zh-Hant',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: '#1a1a19',
    theme_color: '#1a1a19',
    icons: [
      { src: '/pwa/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/pwa/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/pwa/icon-maskable-192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
      { src: '/pwa/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
