'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, type ComponentProps, type KeyboardEvent } from 'react';
import styles from './board.module.css';
import { parseDayParam, withDayParam } from './phone/day-param';
import { parseInfoParam, withInfoParam } from './phone/info/info-param';

type PublicBoardLinkProps = Omit<ComponentProps<typeof Link>, 'href'> & {
  href: string;
  /** Phone shell: take `day` from the address bar (it can change without a server render) instead of from `href`. */
  carryDay?: boolean;
  /** Phone shell: keep the 資訊 sub-tab (`info`) the address bar has. */
  carryInfo?: boolean;
};

export function PublicBoardLink({ href, carryDay, carryInfo, ...props }: PublicBoardLinkProps) {
  const onKeyDown = (event: KeyboardEvent<HTMLAnchorElement>) => {
    props.onKeyDown?.(event);
    if (event.defaultPrevented || props.role !== 'tab') return;
    if (event.key === ' ') {
      event.preventDefault();
      event.currentTarget.click();
      return;
    }
    const tabs = Array.from(event.currentTarget.closest('[role="tablist"]')?.querySelectorAll<HTMLAnchorElement>('[role="tab"]') ?? []);
    const index = tabs.indexOf(event.currentTarget);
    const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length
      : event.key === 'ArrowLeft' ? (index - 1 + tabs.length) % tabs.length
        : event.key === 'Home' ? 0
          : event.key === 'End' ? tabs.length - 1 : null;
    if (next === null || !tabs[next]) return;
    event.preventDefault();
    tabs[next].focus();
    tabs[next].click();
  };
  return (
    <Suspense fallback={<Link href={href} {...props} onKeyDown={onKeyDown} />}>
      <PublicBoardLinkWithQuery href={href} carryDay={carryDay} carryInfo={carryInfo} {...props} onKeyDown={onKeyDown} />
    </Suspense>
  );
}

function hrefWithGroups(href: string, searchParams: ReturnType<typeof useSearchParams>) {
  const hashAt = href.indexOf('#');
  const hash = hashAt === -1 ? '' : href.slice(hashAt);
  const [path, search = ''] = (hashAt === -1 ? href : href.slice(0, hashAt)).split('?');
  const params = new URLSearchParams(search);

  for (const [key, value] of searchParams?.entries() ?? []) {
    if (key.startsWith('group.') && /^[1-9]\d*$/.test(value)) params.set(key, value);
  }

  const encoded = params.toString();
  return `${encoded.length === 0 ? path : `${path}?${encoded}`}${hash}`;
}

function hrefWithDay(href: string, searchParams: ReturnType<typeof useSearchParams>) {
  return withDayParam(href, parseDayParam(searchParams?.get('day')));
}

function hrefWithInfo(href: string, searchParams: ReturnType<typeof useSearchParams>) {
  const info = searchParams?.get('info');

  return info === null || info === undefined ? href : withInfoParam(href, parseInfoParam(info));
}

function PublicBoardLinkWithQuery({ href, carryDay = false, carryInfo = false, ...props }: PublicBoardLinkProps) {
  const searchParams = useSearchParams();
  const grouped = hrefWithGroups(href, searchParams);
  const dated = carryDay ? hrefWithDay(grouped, searchParams) : grouped;

  return <Link href={carryInfo ? hrefWithInfo(dated, searchParams) : dated} {...props} />;
}

interface PublicBoardSelectProps {
  label: string;
  value: string;
  options: readonly { value: string; label: string }[];
  /** A pill whose selected option names itself; the label is kept for screen readers only. */
  compact?: boolean;
}

function FilterSelect({ label, value, options, compact = false, onChange }: PublicBoardSelectProps & { onChange?: (href: string) => void }) {
  return <label className={compact ? styles.filterCompact : styles.filterGroup}>
    <span className={compact ? styles.visuallyHidden : styles.filterLabel}>{label}</span>
    <select className={compact ? styles.filterPill : styles.filterSelect} aria-label={label} value={value} disabled={!onChange} onChange={(event) => onChange?.(event.target.value)}>
      {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>
  </label>;
}

export function PublicBoardSelect(props: PublicBoardSelectProps) {
  return <Suspense fallback={<FilterSelect {...props} />}><PublicBoardSelectWithQuery {...props} /></Suspense>;
}

function PublicBoardSelectWithQuery(props: PublicBoardSelectProps) {
  const searchParams = useSearchParams();
  const router = useRouter();

  return <FilterSelect {...props} onChange={(href) => router.push(hrefWithGroups(href, searchParams))} />;
}
