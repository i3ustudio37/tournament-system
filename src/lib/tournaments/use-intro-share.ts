'use client';

import { useMemo, useSyncExternalStore } from 'react';
import { clientOrigin, SITE_ORIGIN } from '../public/site';
import { createIntroShare } from './share';

const subscribe = () => () => {};

// Defer browser-only QR generation until hydration when no canonical origin exists.
export function useIntroShare(code: string, enabled = true) {
  const origin = useSyncExternalStore(subscribe, clientOrigin, () => SITE_ORIGIN);
  return useMemo(() => enabled && origin ? createIntroShare(code) : null, [code, enabled, origin]);
}
