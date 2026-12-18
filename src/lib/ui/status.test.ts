import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Icon } from '@/ds';
import { StatusBadge } from '@/components/StatusBadge';
import { LC, ST, STATUS, type StatusDefinition } from './status';

describe('v2 status labels', () => {
  it.each(Object.entries(STATUS))('%s has a readable label and an available Lucide icon', (_key, status) => {
    expect(status.label.trim()).not.toBe('');
    expect(status.icon.trim()).not.toBe('');
    expect(renderToStaticMarkup(createElement(Icon, { name: status.icon }))).toContain('<svg');
  });

  it('only animates the in-progress match and tournament states', () => {
    const live = Object.entries(STATUS).filter(([, status]) => (status as StatusDefinition).live);
    expect(live.map(([key]) => key)).toEqual(['live', 'lifecycle.live']);
    expect(live.map(([, status]) => status.label)).toEqual(['進行中', '比賽進行中']);
  });

  it('keeps the two completed labels and tones distinct', () => {
    expect(STATUS.done).toEqual({ label: '已完賽', icon: 'check', tone: 'success' });
    expect(STATUS['lifecycle.done']).toEqual({ label: '已完成', icon: 'flag', tone: 'neutral' });
  });

  it('includes the approved start-time states and excludes cancelled lifecycle', () => {
    expect(ST.early).toEqual({ label: '提早開賽', icon: 'fast-forward', tone: 'info' });
    expect(ST.late).toEqual({ label: '延遲開賽', icon: 'clock-alert', tone: 'warning' });
    expect(ST.overdue).toEqual({ label: '已過預定時間', icon: 'alarm-clock', tone: 'warning' });
    expect(LC).not.toHaveProperty('cancel');
    expect(Object.keys(ST)).toHaveLength(31);
    expect(Object.keys(LC)).toHaveLength(5);
  });

  it('always renders both an icon and text, including a label override', () => {
    for (const status of Object.keys(STATUS) as (keyof typeof STATUS)[]) {
      const html = renderToStaticMarkup(createElement(StatusBadge, { status }));
      expect(html).toContain('<svg');
      expect(html).toContain(STATUS[status].label);
    }
    const html = renderToStaticMarkup(createElement(StatusBadge, { status: 'done', label: '本輪完成', size: 'md' }));
    expect(html).toContain('<svg');
    expect(html).toContain('本輪完成');
  });
});
