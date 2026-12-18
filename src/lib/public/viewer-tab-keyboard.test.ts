import { type KeyboardEvent } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { PublicBoardLink } from '@/app/p/[slug]/PublicBoardLink';
describe('S6 tab keyboard navigation', () => {
  it.each([['ArrowRight', 2], ['ArrowLeft', 0], ['Home', 0], ['End', 4]])('moves focus and activates the tab for %s', (key, expected) => {
    const tabs = Array.from({ length: 5 }, () => ({ focus: vi.fn(), click: vi.fn(), closest: () => ({ querySelectorAll: () => tabs }) }));
    const tree = PublicBoardLink({ href: '/p/sample?view=schedule', role: 'tab' });
    const event = { key, currentTarget: tabs[1], defaultPrevented: false, preventDefault: vi.fn() };
    tree.props.fallback.props.onKeyDown(event as unknown as KeyboardEvent<HTMLAnchorElement>);
    expect(tabs[expected].focus).toHaveBeenCalledOnce(); expect(tabs[expected].click).toHaveBeenCalledOnce();
    expect(event.preventDefault).toHaveBeenCalledOnce();
  });
  it('activates on Space and leaves native Enter handling intact', () => {
    const click = vi.fn(), preventDefault = vi.fn();
    const tree = PublicBoardLink({ href: '/p/sample', role: 'tab' });
    const currentTarget = { click, closest: () => null };
    tree.props.fallback.props.onKeyDown({ key: ' ', currentTarget, preventDefault } as unknown as KeyboardEvent<HTMLAnchorElement>);
    expect(click).toHaveBeenCalledOnce(); expect(preventDefault).toHaveBeenCalledOnce();
    tree.props.fallback.props.onKeyDown({ key: 'Enter', currentTarget, preventDefault } as unknown as KeyboardEvent<HTMLAnchorElement>);
    expect(click).toHaveBeenCalledOnce(); expect(preventDefault).toHaveBeenCalledOnce();
  });
});
