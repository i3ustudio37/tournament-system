'use client';

/**
 * The only client code on this route.
 *
 * `window.print()` needs a browser, and that is the whole of it — the summary
 * itself is server-rendered, so a spectator's or a director's browser downloads
 * text and no logic. Ctrl-P works with or without this button; it exists because
 * "print this and put it on the wall" is what the page is for, and a director
 * with a phone in one hand should not have to find the browser menu.
 */

import { Button } from '@/ds';

export function PrintButton({ label = '列印' }: { label?: string }) {
  return (
    <Button
      className="no-print"
      type="button"
      aria-label="列印賽制摘要"
      variant="secondary"
      size="md"
      iconLeft="printer"
      onClick={() => window.print()}
    >
      {label}
    </Button>
  );
}
