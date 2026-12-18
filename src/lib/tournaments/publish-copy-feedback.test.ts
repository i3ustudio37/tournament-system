// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { CopyLinkButton } from '@/app/(app)/CopyLinkButton';
import styles from '@/app/(app)/ShareControls.module.css';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it.each([true, false])('shows animated copy feedback after clipboard settles (success=%s)', async (success) => {
  const writeText = vi.fn(() => success ? Promise.resolve() : Promise.reject(new Error('denied')));
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  const host = document.createElement('div'); document.body.append(host);
  const stylesheet = document.createElement('style');
  stylesheet.textContent = readFileSync(resolve('src/app/(app)/ShareControls.module.css'), 'utf8')
    .replaceAll('.copyFeedback', `.${styles.copyFeedback}`);
  document.head.append(stylesheet);
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(CopyLinkButton, { slug: 'autumn-cup', kind: 'code', label: '複製賽事代碼' })));
    const liveRegion = host.querySelector<HTMLElement>('[role="status"]')!;
    expect(liveRegion.textContent).toBe('');
    expect(getComputedStyle(liveRegion).display).not.toBe('none');
    expect(getComputedStyle(liveRegion).visibility).not.toBe('hidden');
    expect(getComputedStyle(liveRegion).position).toBe('absolute');
    await act(async () => host.querySelector('button')!.click());
    expect(host.querySelector('[role="status"]')).toBe(liveRegion);
    expect(getComputedStyle(liveRegion).position).not.toBe('absolute');
    expect(writeText).toHaveBeenCalledWith('autumn-cup');
    if (success) {
      expect(host.querySelector('button span')?.textContent).toBe('已複製');
      expect(host.querySelector('button span')?.className).toContain('copySuccess');
      expect(host.querySelector('[role="status"]')?.textContent).toBe('已複製到剪貼簿');
    } else {
      expect(host.querySelector('[role="status"]')?.textContent).toBe('無法複製，請手動選取代碼');
      expect(host.querySelector('[role="status"]')?.className).toContain('copyError');
    }
  } finally {
    await act(async () => root.unmount()); host.remove();
    stylesheet.remove();
    Reflect.deleteProperty(navigator, 'clipboard');
  }
});

 it('animates the inline code check only after a successful copy', async () => {
  const { CopyCodeInline } = await import('@/app/(app)/CopyCodeInline');
  const { default: feedback } = await import('@/app/(app)/feedback.module.css');
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn().mockResolvedValue(undefined) } });
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(CopyCodeInline, { slug: 'cup', name: '盃賽' })));
    expect(host.querySelector(`.${feedback.copySuccess}`)).toBeNull();
    await act(async () => host.querySelector('button')!.click());
    expect(host.querySelector(`.${feedback.copySuccess}`)).not.toBeNull();
  } finally { await act(async () => root.unmount()); host.remove(); Reflect.deleteProperty(navigator, 'clipboard'); }
});
