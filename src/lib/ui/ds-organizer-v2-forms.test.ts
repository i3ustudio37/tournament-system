// @vitest-environment jsdom
import { createElement } from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChoiceCard, CourtTile, DayOptionRow, Stepper } from '@/ds';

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

describe('S01 new form components', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('ChoiceCard handles tile/row, selected, dashed, and disabled states', () => {
    const selectedRowHtml = renderToStaticMarkup(
      createElement(ChoiceCard, { variant: 'row', selected: true, title: '已選列' }),
    );
    expect(selectedRowHtml).toContain('background:var(--accent-soft)');

    const onSelect = vi.fn();
    const { container, unmount } = mount(
      createElement('div', null,
        createElement(ChoiceCard, {
          variant: 'tile',
          title: '未選',
          description: '說明甲',
          dashed: true,
          onClick: () => onSelect('tile-1'),
        }),
        createElement(ChoiceCard, {
          variant: 'row',
          selected: true,
          title: '已選列',
          onClick: () => onSelect('row-1'),
        }),
        createElement(ChoiceCard, {
          variant: 'tile',
          disabled: true,
          title: '停用',
          onClick: () => onSelect('disabled'),
        }),
      ),
    );
    const buttons = container.querySelectorAll('button');
    expect(buttons[0].getAttribute('aria-pressed')).toBe('false');
    expect(buttons[0].style.borderStyle).toBe('dashed');
    expect(buttons[1].getAttribute('aria-pressed')).toBe('true');
    expect(buttons[2].disabled).toBe(true);

    act(() => {
      buttons[0].click();
      buttons[2].click();
    });
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith('tile-1');
    unmount();
  });

  it('Stepper increments/decrements within bounds and disables at min/max or disabled', () => {
    const onChange = vi.fn();
    const { container, unmount } = mount(
      createElement('div', null,
        createElement(Stepper, { value: 2, min: 0, max: 3, unit: '組', onChange }),
        createElement(Stepper, { value: 0, min: 0, max: 3, unit: '組', onChange }),
        createElement(Stepper, { value: 2, disabled: true, onChange }),
      ),
    );

    const decButtons = container.querySelectorAll<HTMLButtonElement>('button[aria-label="減少"]');
    const incButtons = container.querySelectorAll<HTMLButtonElement>('button[aria-label="增加"]');
    expect(decButtons[1].disabled).toBe(true);
    expect(decButtons[2].disabled).toBe(true);
    expect(incButtons[2].disabled).toBe(true);

    const valueBox = decButtons[0].nextElementSibling as HTMLElement;
    expect(Number.parseInt(valueBox.style.minWidth, 10)).toBe(160);

    act(() => {
      decButtons[0].click();
      incButtons[0].click();
    });
    expect(onChange).toHaveBeenNthCalledWith(1, 1);
    expect(onChange).toHaveBeenNthCalledWith(2, 3);
    unmount();
  });

  it('CourtTile renders 48x48 selectable button, green checkmark badge when selected, and static span when readOnly', () => {
    const selectedHtml = renderToStaticMarkup(createElement(CourtTile, { label: '01', selected: true, onToggle: () => {} }));
    expect(selectedHtml).toContain('background:var(--text)');
    expect(selectedHtml).toContain('color:var(--text-inverse)');
    expect(selectedHtml).toContain('solid var(--text)');
    expect(selectedHtml).toContain('width:var(--control-lg)');
    expect(selectedHtml).toContain('height:var(--control-lg)');
    expect(selectedHtml).toContain('data-selected-badge="true"');
    expect(selectedHtml).toContain('background:var(--success)');

    const unselectedHtml = renderToStaticMarkup(createElement(CourtTile, { label: '02', selected: false, onToggle: () => {} }));
    expect(unselectedHtml).not.toContain('data-selected-badge');

    const onToggle = vi.fn();
    const { container, unmount } = mount(
      createElement('div', null,
        createElement(CourtTile, { label: '01', selected: true, onToggle }),
        createElement(CourtTile, { label: '02', selected: false, disabled: true, onToggle }),
        createElement(CourtTile, { label: '03', readOnly: true, selected: true }),
      ),
    );

    const buttons = container.querySelectorAll('button');
    expect(buttons).toHaveLength(2);
    expect(buttons[0].getAttribute('aria-pressed')).toBe('true');
    expect(buttons[0].querySelectorAll('[data-selected-badge="true"]')).toHaveLength(1);
    expect(buttons[1].disabled).toBe(true);
    expect(buttons[1].querySelectorAll('[data-selected-badge="true"]')).toHaveLength(0);
    expect(container.querySelectorAll('span:not([data-selected-badge])')).toHaveLength(1);

    act(() => {
      buttons[0].click();
      buttons[1].click();
    });
    expect(onToggle).toHaveBeenCalledTimes(1);
    unmount();
  });

  it('DayOptionRow toggles checked state and honors disabled', () => {
    const onChange = vi.fn();
    const { container, unmount } = mount(
      createElement('div', null,
        createElement(DayOptionRow, { checked: false, onChange, title: '第一日', hint: '上午' }),
        createElement(DayOptionRow, { checked: true, disabled: true, onChange, title: '第二日' }),
      ),
    );
    const checkboxes = container.querySelectorAll<HTMLButtonElement>('[role="checkbox"]');
    expect(checkboxes[0].getAttribute('aria-checked')).toBe('false');
    expect(checkboxes[1].getAttribute('aria-checked')).toBe('true');
    expect(checkboxes[1].disabled).toBe(true);

    act(() => {
      checkboxes[0].click();
      checkboxes[1].click();
    });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(true);
    unmount();
  });
});
