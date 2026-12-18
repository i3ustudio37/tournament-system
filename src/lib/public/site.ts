import { deployment } from '../deployment';

export const SITE_ORIGIN = deployment.origin;
export const SITE_HOST = SITE_ORIGIN ? new URL(SITE_ORIGIN).host : '';
export const LEGACY_SITE_HOST = deployment.legacyOrigin ? new URL(deployment.legacyOrigin).host : '';
export const SITE_HOSTS = [SITE_HOST, LEGACY_SITE_HOST].filter(Boolean);
export const APP_STORE_URL = deployment.appStoreUrl;

export function shareOrigin(origin: string, deployEnv: string | undefined): string {
  if (deployment.usePreviewOrigin && deployEnv !== 'production') return origin;
  return SITE_ORIGIN || origin;
}

/** Only browser interactions may supply an unconfigured origin. */
export function clientOrigin(): string {
  return SITE_ORIGIN || (typeof window === 'undefined' ? '' : window.location.origin);
}
