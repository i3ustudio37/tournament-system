// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ProductDialog as Dialog } from '@/components/ProductDialog';
import styles from '@/components/ProductDialog.module.css';

describe('product dialog empty content', () => {
  it('hides an empty body without hiding populated content or the confirmation actions', () => {
    const stylesheet = document.createElement('style');
    stylesheet.textContent = readFileSync('src/components/ProductDialog.module.css', 'utf8')
      .replace(/\.([a-z][a-zA-Z]+)/g, (selector, name: string) => styles[name] ? `.${styles[name]}` : selector);
    const container = document.createElement('div');
    document.head.append(stylesheet);
    document.body.append(container);
    try {
      for (const children of [undefined, null, false, '', '賽事內容']) {
        container.innerHTML = renderToStaticMarkup(createElement(Dialog, {
          open: true, title: '移除 1 場賽事？', onClose: () => {},
          footer: createElement('button', { type: 'button' }, '移除'),
        }, children));
        const body = container.querySelector<HTMLElement>(`.${styles.dialogBody}`)!;
        expect(body.matches(':empty')).toBe(children !== '賽事內容');
        expect(getComputedStyle(body).display).toBe(children === '賽事內容' ? 'grid' : 'none');
        expect(container.querySelector(`.${styles.dialogFooter}`)?.textContent).toBe('移除');
      }
    } finally {
      container.remove();
      stylesheet.remove();
    }
  });
});

describe('product dialog form safety', () => {
  it('names the dialog and never lets its close control submit the surrounding form', () => {
    const html = renderToStaticMarkup(createElement('form', null,
      createElement(Dialog, { open: true, title: '編輯階段', onClose: () => {} }, '內容')));
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('aria-labelledby=');
    expect(html.match(/<button[^>]*>/g)).toEqual([expect.stringContaining('type="button"')]);
    expect(html).toContain('tabindex="-1"');
  });
});

describe('product dialog error region', () => {
  it('pins a focusable alert between the scrolling body and the footer', () => {
    const html = renderToStaticMarkup(createElement(Dialog, {
      open: true, title: '階段設定', onClose: () => {}, error: '後面階段「決賽」不相容。',
      footer: createElement('button', { type: 'submit' }, '儲存階段'),
    }, createElement('p', null, '表單內容')));
    const body = html.indexOf('表單內容');
    const error = html.indexOf('後面階段「決賽」不相容。');
    const footer = html.indexOf('儲存階段');
    expect(body).toBeLessThan(error);
    expect(error).toBeLessThan(footer);
    const region = html.match(/<div[^>]*data-dialog-error=""[^>]*>/)?.[0];
    expect(region).toContain('tabindex="-1"');
    expect(html).toContain('role="alert"');
    expect(html).toContain('操作未完成');
  });

  it('renders no error region without an error', () => {
    const html = renderToStaticMarkup(createElement(Dialog, { open: true, title: '階段設定', error: null }, '內容'));
    expect(html).not.toContain('data-dialog-error');
  });
});

it('can disable confirmation without changing the label or locking cancellation', async () => {
  const { ConfirmDialog } = await import('@/components/ConfirmDialog');
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(createElement(ConfirmDialog, {
    open: true, level: 1, title: '送出晉級名單？', confirmLabel: '送出', confirmDisabled: true, onClose: () => {}, onConfirm: () => {},
  }));
  const buttons = [...host.querySelectorAll<HTMLButtonElement>('button')];
  expect(buttons.find(button => button.textContent === '送出')?.disabled).toBe(true);
  expect(buttons.find(button => button.textContent === '取消')?.disabled).toBe(false);
  expect(host.textContent).not.toContain('處理中');
});

describe('product dialog surfaceInset', () => {
  it('keeps default output byte-identical when surfaceInset is omitted, and applies wellInset when opted in', () => {
    const stripReactIds = (html: string) => html.replaceAll(/«R[^»]*»|_R_[^_"]*_?/g, 'ID');
    const baseProps = { open: true, title: '舞台設定', onClose: () => {} };
    const defaultHtml = renderToStaticMarkup(createElement(Dialog, baseProps, '內容'));
    const explicitUndefinedHtml = renderToStaticMarkup(
      createElement(Dialog, { ...baseProps, surfaceInset: undefined }, '內容'),
    );
    expect(stripReactIds(defaultHtml)).toBe(stripReactIds(explicitUndefinedHtml));
    expect(defaultHtml).not.toContain(styles.wellInset);
    expect(defaultHtml).toContain(`class="${styles.dialogHost}"`);

    const wellHtml = renderToStaticMarkup(
      createElement(Dialog, { ...baseProps, surfaceInset: 'well' }, '內容'),
    );
    expect(wellHtml).toContain(styles.wellInset);
  });
});
