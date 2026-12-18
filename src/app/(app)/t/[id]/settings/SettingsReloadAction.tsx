'use client';

import { Button } from '@/ds';

export function settingsConflictMessage(error: string): string {
  return `${error} 重新整理會捨棄尚未儲存的輸入。`;
}

export function SettingsReloadAction() {
  return (
    <Button type="button" variant="secondary" size="sm" onClick={() => window.location.reload()}>
      重新整理
    </Button>
  );
}
