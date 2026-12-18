import type { DeploymentConfig } from '@/lib/deployment-config';

function readOrigin(value: string | undefined, key: string) {
  if (!value) return '';
  const invalid = new Error('Invalid origin: ' + key);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw invalid;
  }
  const loopback = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) throw invalid;
  if (url.origin !== value.replace(/\/$/, '')) throw invalid;
  return url.origin;
}

const origin = readOrigin(process.env.NEXT_PUBLIC_SITE_ORIGIN, 'NEXT_PUBLIC_SITE_ORIGIN');
export const deployment: DeploymentConfig = {
  origin,
  legacyOrigin: readOrigin(process.env.NEXT_PUBLIC_LEGACY_ORIGIN, 'NEXT_PUBLIC_LEGACY_ORIGIN'),
  appStoreUrl: process.env.NEXT_PUBLIC_APP_STORE_URL || '',
  appName: process.env.NEXT_PUBLIC_APP_NAME || '賽事資訊',
  teamId: process.env.NEXT_PUBLIC_APPLE_TEAM_ID || '',
  bundleId: process.env.NEXT_PUBLIC_APPLE_BUNDLE_ID || '',
  contactEmail: process.env.NEXT_PUBLIC_CONTACT_EMAIL || '',
  credit: process.env.NEXT_PUBLIC_CREDIT || '',
  showLogo: process.env.NEXT_PUBLIC_SHOW_LOGO === 'true',
  logoAlt: process.env.NEXT_PUBLIC_LOGO_ALT || '',
  usePreviewOrigin: false,
  missingOriginWarning: !origin && process.env.NODE_ENV === 'production',
  styleCheck: process.env.ENABLE_STYLE_CHECK === 'true',
};
