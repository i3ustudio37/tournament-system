'use client';

import { useLayoutEffect } from 'react';
import { browserThemeEnvironment, startThemeSync } from '@/lib/ui/theme';

declare global {
  interface Window {
    __bocceThemeReady?: boolean;
  }
}

/**
 * Applies the saved theme when the root layout was rendered in the browser
 * instead of from server HTML (for example the public not-found page, which
 * Next serves as an error shell). In that case the inline theme script in
 * the root layout never ran; on every normal load it did, and this is a no-op.
 * No record, or `system`, follows the device's light or dark setting.
 */
export function ThemeRecovery() {
  useLayoutEffect(() => {
    if (window.__bocceThemeReady) return;
    window.__bocceThemeReady = true;

    return startThemeSync(browserThemeEnvironment());
  }, []);
  return null;
}
