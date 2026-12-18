'use client';

import { Button } from '@/ds';

export function ResultPrintButton({ label }: { label: string }) {
  return <Button type="button" variant="ghost" iconLeft="printer" aria-label={label} onClick={() => window.print()}>列印</Button>;
}
