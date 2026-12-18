// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Button, Dialog, ListItem, SegmentedControl, Switch } from '@/ds';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function mount(element: ReturnType<typeof createElement>) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const render = (next: ReturnType<typeof createElement>) => {
    act(() => {
      root.render(next);
    });
  };
  render(element);
  return {
    container,
    render,
    unmount: () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

describe('S01 token additions (D02, G10)', () => {
  it('adds secondary-strong/soft and shadow-light tokens without removing existing values', () => {
    const colorsCss = readFileSync('src/ds/tokens/colors.css', 'utf8');
    const elevationCss = readFileSync('src/ds/tokens/elevation.css', 'utf8');

    expect(colorsCss).toContain('--secondary-strong: var(--slate-700);');
    expect(colorsCss).toContain('--secondary-soft: var(--slate-100);');
    expect(elevationCss).toContain('--shadow-light-sm:');
    expect(elevationCss).toContain('--shadow-light-md:');
    expect(elevationCss).toContain('--shadow-light-lg:');
    expect(elevationCss).toContain('--shadow-light-xl:');
  });
});

describe('S01 existing component extensions preserve defaults', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('Button supports variant="ink" and disabled state', () => {
    const html = renderToStaticMarkup(createElement(Button, { variant: 'ink' }, '儲存'));
    expect(html).toContain('background:var(--n-900)');

    const { container, unmount } = mount(
      createElement('div', null,
        createElement(Button, { variant: 'ink' }, '儲存'),
        createElement(Button, { variant: 'ink', disabled: true }, '停用'),
      ),
    );
    const buttons = container.querySelectorAll('button');
    expect(buttons).toHaveLength(2);
    expect(buttons[1].disabled).toBe(true);
    unmount();
  });

  it('ListItem preserves default rendering and supports selected + padding variants', () => {
    const baseHtml = renderToStaticMarkup(createElement(ListItem, { title: '預設項目' }));
    expect(baseHtml).not.toContain('aria-current');

    const selectedHtml = renderToStaticMarkup(
      createElement(ListItem, { title: '已選項目', selected: true, padding: 'spacious' }),
    );
    expect(selectedHtml).toContain('aria-current="true"');
    expect(selectedHtml).toContain('var(--surface-3)');
  });

  it('SegmentedControl supports tone="ink" while keeping accent default', () => {
    const defaultHtml = renderToStaticMarkup(
      createElement(SegmentedControl, {
        value: 'a',
        onChange: () => {},
        options: [{ value: 'a', label: '甲' }, { value: 'b', label: '乙' }],
      }),
    );
    expect(defaultHtml).toContain('var(--accent)');
    expect(defaultHtml).not.toContain('var(--n-900)');

    const inkHtml = renderToStaticMarkup(
      createElement(SegmentedControl, {
        value: 'a',
        tone: 'ink',
        onChange: () => {},
        options: [{ value: 'a', label: '甲' }, { value: 'b', label: '乙' }],
      }),
    );
    expect(inkHtml).toContain('var(--n-900)');
  });

  it('repositions the animated indicator after unlocking without a selection change', () => {
    const segment = (locked: boolean) => createElement(SegmentedControl, {
      options: ['甲', '乙'],
      value: '甲',
      disabled: locked,
      staticIndicator: locked,
    });
    const { container, render, unmount } = mount(segment(false));
    const indicator = () => container.querySelector<HTMLElement>('[data-segment-indicator]');
    const track = container.firstElementChild;
    try {
      expect(track?.getAttribute('data-indicator-ready')).toBe('true');
      expect(indicator()?.style.visibility).toBe('visible');
      render(segment(true));
      expect(indicator()).toBeNull();

      render(segment(false));
      expect(container.firstElementChild).toBe(track);
      expect(track?.querySelector('[aria-pressed="true"]')?.textContent).toBe('甲');
      expect(track?.getAttribute('data-indicator-ready')).toBe('true');
      expect(indicator()?.style.visibility).toBe('visible');
      expect(track?.querySelector<HTMLElement>('[data-segment-labels]')?.style.visibility).toBe('visible');
    } finally {
      unmount();
    }
  });

  it('Switch supports tone="ink" while keeping crimson default, and respects disabled', () => {
    const defaultHtml = renderToStaticMarkup(createElement(Switch, { checked: true }));
    const inkHtml = renderToStaticMarkup(createElement(Switch, { checked: true, tone: 'ink' }));
    expect(defaultHtml).toContain('background:var(--accent)');
    expect(inkHtml).toContain('background:var(--n-900)');

    const onChange = vi.fn();
    const { container, unmount } = mount(
      createElement('div', null,
        createElement(Switch, { checked: true, onChange }),
        createElement(Switch, { checked: true, tone: 'ink', onChange }),
        createElement(Switch, { checked: true, disabled: true, onChange }),
      ),
    );
    const switches = container.querySelectorAll<HTMLButtonElement>('[role="switch"]');
    expect(switches).toHaveLength(3);

    act(() => {
      switches[1].click();
      switches[2].click();
    });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(false);
    unmount();
  });

  it('Dialog supports eyebrow, compactClose, footerCompact, and closeLabel', () => {
    const html = renderToStaticMarkup(
      createElement(Dialog, {
        open: true,
        onClose: () => {},
        eyebrow: 'EYEBROW',
        title: '標題',
        compactClose: true,
        footerCompact: true,
        closeLabel: '關閉對話框',
        footer: createElement('button', { type: 'button' }, '確定'),
      }, '內容'),
    );
    expect(html).toContain('EYEBROW');
    expect(html).toContain('aria-label="關閉對話框"');
    expect(html).toContain('gap:8');
  });
});
