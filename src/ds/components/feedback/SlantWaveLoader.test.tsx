// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { SlantWaveLoader } from '@/ds';

function renderLoader(elapsedTenths: number, active = true) {
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(<SlantWaveLoader elapsedTenths={elapsedTenths} active={active} />);
  return host.querySelector('[role="status"]')!;
}

it('renders five decorative bars, a one-decimal clock and a loading announcement', () => {
  const status = renderLoader(12);
  const [wave, caption] = status.querySelectorAll('[aria-hidden="true"]');
  expect(wave.children).toHaveLength(5);
  expect(caption.textContent).toBe('載入中… 1.2 s');
  expect(status.querySelector(':scope > :not([aria-hidden])')?.textContent).toBe('載入中');
});

it('keeps the visual caption for the exit while clearing the announcement', () => {
  const status = renderLoader(10, false);
  expect(status.hasAttribute('data-active')).toBe(false);
  expect(status.querySelector(':scope > :not([aria-hidden])')?.textContent).toBe('');
  expect(status.textContent).toBe('載入中… 1.0 s');
});

it('renders the compact wave without a clock or visual caption', () => {
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(<SlantWaveLoader compact />);
  const status = host.querySelector('[role="status"]')!;
  const [wave] = status.querySelectorAll('[aria-hidden="true"]');
  expect(status.querySelectorAll('[aria-hidden="true"]')).toHaveLength(1);
  expect(wave.children).toHaveLength(5);
  expect(status.textContent).toBe('載入中');
  expect(status.querySelector(':scope > :not([aria-hidden])')?.textContent).toBe('載入中');
});
