// @vitest-environment jsdom
import { createElement, useRef, useState } from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Callout, Drawer, HelpPopover, Menu, Popover, Toast, Tooltip } from '@/ds';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function mount(element: ReturnType<typeof createElement>) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  act(() => {
    root.render(element);
  });
  return {
    container,
    unmount: () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

describe('S01 Toast & Callout & Tooltip', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('Toast supports undo action and Escape dismiss keyboard interaction', () => {
    const onAction = vi.fn();
    const onDismiss = vi.fn();
    const html = renderToStaticMarkup(
      createElement(Toast, {
        message: '已移除項目',
        actionLabel: '復原',
        onAction,
      }),
    );
    expect(html).toContain('background:var(--accent-soft)');
    expect(html).toContain('box-shadow:var(--shadow-surface-md)');

    const { container, unmount } = mount(
      createElement(Toast, {
        message: '已移除項目',
        actionLabel: '復原',
        onAction,
        onDismiss,
        shadow: 'light-md',
      }),
    );

    const status = container.querySelector<HTMLElement>('[role="status"]')!;
    expect(status.style.boxShadow).toBe('var(--shadow-light-md)');
    const actionBtn = container.querySelector('button')!;

    act(() => {
      actionBtn.click();
    });
    expect(onAction).toHaveBeenCalledTimes(1);

    act(() => {
      actionBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(onDismiss).toHaveBeenCalledTimes(1);
    unmount();
  });

  it('Callout renders all 4 tones with appropriate semantic role and 10%/45% color-mix', () => {
    const dangerHtml = renderToStaticMarkup(
      createElement(Callout, { tone: 'danger', title: '錯誤', body: '失敗' }),
    );
    expect(dangerHtml).toContain('color-mix(in srgb, var(--danger) 10%, var(--surface))');
    expect(dangerHtml).toContain('color-mix(in srgb, var(--danger) 45%, transparent)');

    const { container, unmount } = mount(
      createElement('div', null,
        createElement(Callout, { tone: 'info', title: '資訊', body: '說明' }),
        createElement(Callout, { tone: 'success', title: '成功', body: '完成' }),
        createElement(Callout, { tone: 'warning', title: '警告', body: '注意' }),
        createElement(Callout, { tone: 'danger', title: '錯誤', body: '失敗' }),
      ),
    );
    const statuses = container.querySelectorAll('[role="status"]');
    const alerts = container.querySelectorAll('[role="alert"]');
    expect(statuses).toHaveLength(3);
    expect(alerts).toHaveLength(1);
    unmount();
  });

  it('Tooltip shows on focus, supports multiline, and closes on Escape or blur', () => {
    const { container, unmount } = mount(
      createElement(Tooltip, {
        content: createElement('span', null, '第一行', createElement('br'), '第二行'),
      }, createElement('button', { type: 'button' }, '觸發')),
    );

    const trigger = container.querySelector('button')!;
    expect(container.querySelector('[role="tooltip"]')).toBeNull();

    act(() => {
      trigger.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    });
    const tip = container.querySelector('[role="tooltip"]');
    expect(tip).not.toBeNull();
    expect(trigger.getAttribute('aria-describedby')).toBe(tip?.id);

    act(() => {
      trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(container.querySelector('[role="tooltip"]')).toBeNull();
    unmount();
  });

  it('Tooltip sets horizontal max-width wrapping for multiline content while keeping single-line nowrap', () => {
    const singleHtml = renderToStaticMarkup(
      createElement(Tooltip, { open: true, content: '單行提示' }, createElement('button', { type: 'button' }, 'A')),
    );
    expect(singleHtml).toContain('white-space:nowrap');
    expect(singleHtml).not.toContain('max-width:240');

    const multiHtml = renderToStaticMarkup(
      createElement(
        Tooltip,
        {
          open: true,
          content: createElement(
            'div',
            null,
            createElement('span', null, '多行第一行文字'),
            createElement('span', null, '多行第二行較長說明文字不會擠成一字寬'),
          ),
        },
        createElement('button', { type: 'button' }, 'B'),
      ),
    );
    expect(multiHtml).toContain('white-space:normal');
    expect(multiHtml).toContain('width:max-content');
    expect(multiHtml).toContain('max-width:240');
    expect(multiHtml).toContain('gap:4');
  });
});

describe('S01 Menu, Popover & Drawer keyboard/focus behavior', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('Menu supports ArrowDown/ArrowUp/Home/End/Escape navigation and skips disabled items', () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();
    const { container, unmount } = mount(
      createElement(Menu, {
        onSelect,
        onClose,
        items: [
          { id: 'one', label: '第一項', selected: true },
          { id: 'div', divider: true },
          { id: 'disabled', label: '停用項', disabled: true },
          { id: 'two', label: '第二項' },
          { id: 'three', label: '第三項' },
        ],
      }),
    );

    const menu = container.querySelector<HTMLElement>('[role="menu"]')!;
    expect(menu.style.boxShadow).toBe('var(--shadow-surface-lg)');
    const items = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
    expect(items[0].getAttribute('aria-current')).toBe('true');
    expect(container.querySelector('[role="separator"]')).not.toBeNull();

    act(() => {
      items[0].focus();
      menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    expect(document.activeElement).toBe(items[2]);

    act(() => {
      menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    });
    expect(document.activeElement).toBe(items[3]);

    act(() => {
      menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    });
    expect(document.activeElement).toBe(items[0]);

    act(() => {
      menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    act(() => {
      items[1].click();
      items[2].click();
    });
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 'two' }));
    unmount();
  });

  it('Popover dismisses on Escape and restores focus to opener button', () => {
    function PopoverHarness() {
      const [open, setOpen] = useState(false);
      const btnRef = useRef<HTMLButtonElement | null>(null);
      return createElement('div', null,
        createElement('button', { ref: btnRef, type: 'button', onClick: () => setOpen(true) }, '開啟'),
        createElement(Popover, { open, onClose: () => setOpen(false), title: '面板', returnFocusRef: btnRef }, '內容'),
      );
    }

    const { container, unmount } = mount(createElement(PopoverHarness));
    const opener = container.querySelector('button')!;

    act(() => {
      opener.focus();
      opener.click();
    });
    const popEl = container.querySelector<HTMLElement>('[role="dialog"]');
    expect(popEl).not.toBeNull();
    expect(popEl?.style.boxShadow).toBe('var(--shadow-surface-xl)');

    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(opener);
    unmount();
  });

  it('HelpPopover toggles, keeps one dialog open, and returns focus on dismissal', () => {
    const labels = ['同輪淘汰的名次說明', '最終名次說明'];
    function Harness() {
      const [active, setActive] = useState<string | null>(null);
      return createElement('div', null,
        ...labels.map((label) => createElement(HelpPopover, {
          key: label,
          label,
          open: active === label,
          onOpenChange: (open) => setActive((current) => open ? label : current === label ? null : current),
        }, '說明文字')),
        createElement('button', { type: 'button' }, '外面'),
      );
    }
    const { container, unmount } = mount(createElement(Harness));
    const [first, second, outside] = container.querySelectorAll('button');
    const panel = (trigger: HTMLButtonElement) => document.getElementById(trigger.getAttribute('aria-controls')!)!;
    const expanded = (trigger: HTMLButtonElement) => trigger.getAttribute('aria-expanded');
    const click = (button: HTMLButtonElement) => act(() => {
      button.focus();
      button.click();
    });

    expect(first.getAttribute('aria-label')).toBe(labels[0]);
    expect(second.getAttribute('aria-label')).toBe(labels[1]);
    expect(first.getAttribute('aria-haspopup')).toBe('dialog');
    expect(panel(first)).not.toBe(panel(second));
    expect(expanded(first)).toBe('false');
    expect(panel(first).hidden).toBe(true);

    click(first);
    expect(expanded(first)).toBe('true');
    expect(document.activeElement).toBe(panel(first));
    act(() => panel(first).click());
    expect(expanded(first)).toBe('true');

    click(first);
    expect(expanded(first)).toBe('false');
    expect(document.activeElement).toBe(first);

    click(first);
    click(second);
    expect(expanded(first)).toBe('false');
    expect(expanded(second)).toBe('true');
    expect(container.querySelectorAll('[role=dialog]')).toHaveLength(1);
    expect(panel(second).getAttribute('aria-label')).toBe(labels[1]);
    expect(document.activeElement).toBe(panel(second));

    act(() => panel(second).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(expanded(second)).toBe('false');
    expect(document.activeElement).toBe(second);

    click(first);
    click(outside);
    expect(expanded(first)).toBe('false');
    expect(document.activeElement).toBe(first);
    unmount();
  });

  it('Drawer traps Tab focus at 900 width, closes on Escape, and returns focus to opener', () => {
    function DrawerHarness() {
      const [open, setOpen] = useState(false);
      const btnRef = useRef<HTMLButtonElement | null>(null);
      return createElement('div', null,
        createElement('button', { ref: btnRef, type: 'button', onClick: () => setOpen(true) }, '開抽屜'),
        createElement(Drawer, {
          open,
          onClose: () => setOpen(false),
          title: '概覽',
          returnFocusRef: btnRef,
          footer: createElement('button', { type: 'button' }, '底部鈕'),
        }, createElement('button', { type: 'button' }, '內容鈕')),
      );
    }

    const { container, unmount } = mount(createElement(DrawerHarness));
    const opener = container.querySelector('button')!;

    act(() => {
      opener.focus();
      opener.click();
    });

    const dialog = container.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(Number.parseInt(dialog.style.width, 10)).toBe(900);
    const focusables = dialog.querySelectorAll<HTMLButtonElement>('button');
    expect(focusables).toHaveLength(3);
    expect(document.activeElement).toBe(focusables[0]);

    act(() => {
      focusables[2].focus();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    });
    expect(document.activeElement).toBe(focusables[0]);

    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }));
    });
    expect(document.activeElement).toBe(focusables[2]);

    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(opener);
    unmount();
  });
});
