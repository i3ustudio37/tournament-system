// @vitest-environment jsdom
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Dialog } from '@/ds';

describe('DS Dialog baseline snapshot (unmodified default props)', () => {
  it('renders identical markup and inline styles without any new props', () => {
    const html = renderToStaticMarkup(
      createElement(
        Dialog,
        {
          open: true,
          onClose: () => {},
          title: '全部重新產生',
          footer: createElement('button', { type: 'button' }, '確定'),
        },
        '內容文字',
      ),
    );
    expect(html).toMatchInlineSnapshot(`"<div class="_scrim_bfb52f" style="position:fixed;inset:0;z-index:1000;display:flex;align-items:center;justify-content:center;padding:24px;background:var(--overlay);backdrop-filter:blur(3px);animation:fade-in var(--dur-base) var(--ease-out)"><div role="dialog" aria-modal="true" aria-labelledby="_R_0_" style="width:440px;max-width:100%;background:var(--bg-elevated);border:1px solid var(--border);border-radius:var(--radius-xl);box-shadow:var(--shadow-surface-xl);overflow:hidden;animation:pop-in var(--dur-base) var(--ease-out)"><div style="display:flex;align-items:center;justify-content:space-between;padding:18px 20px;border-bottom:1px solid var(--border)"><h3 id="_R_0_" style="font:var(--fw-semibold) var(--fs-lg)/1 var(--font-sans);color:var(--text)">全部重新產生</h3><button aria-label="Close" style="display:inline-flex;border:none;background:transparent;color:var(--text-subtle);cursor:pointer;padding:4px"><svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-x" aria-hidden="true" style="display:block;flex:0 0 auto"><path d="M18 6 6 18"></path><path d="m6 6 12 12"></path></svg></button></div><div style="padding:20px;color:var(--text);font:var(--text-body)">內容文字</div><div style="display:flex;justify-content:flex-end;gap:10px;padding:14px 20px;border-top:1px solid var(--border);background:var(--surface)"><button type="button">確定</button></div></div></div>"`);
  });
});
