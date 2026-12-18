import encodeQR from 'qr';

import { introPath } from '@/lib/intro/model';
import { APP_STORE_URL, clientOrigin } from '@/lib/public/site';
import { absolutePublicUrl } from './format';

export type PublicShare = {
  downloadHref: string;
  downloadName: string;
  url: string;
  svg: string;
};

/** One canonical public URL and its deterministic, print-safe QR artwork. */
export function createPublicShare(origin: string, slug: string): PublicShare {
  return shareWithQr(absolutePublicUrl(origin, slug), `${slug}-qr.svg`);
}

export function createIntroShare(code: string): PublicShare {
  return shareWithQr(clientOrigin() + introPath(code), `${code}-intro-qr.svg`);
}

export function createAppStoreShare(): PublicShare | null {
  if (!APP_STORE_URL) return null;
  return shareWithQr(APP_STORE_URL, 'app-store-qr.svg');
}

function shareWithQr(url: string, downloadName: string): PublicShare {
  const encoded = encodeQR(url, 'svg', {
    border: 4,
    ecc: 'quartile',
    optimize: true,
  });
  const svg = encoded
    .replace('<svg ', '<svg shape-rendering="crispEdges" ')
    .replace(
      '><path ',
      '><rect width="100%" height="100%" fill="rgb(255 255 255)"/><path fill="rgb(0 0 0)" ',
    );

  return {
    downloadHref: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`,
    downloadName,
    url,
    svg,
  };
}
