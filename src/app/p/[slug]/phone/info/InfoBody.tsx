'use client';

import { SegmentIndicator, useSegmentIndicator } from '@/components/SegmentIndicator';

import { use, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react';
import { useSearchParams } from 'next/navigation';
import { TournamentShareButton } from '@/components/TournamentShare';
import type { PublicTournamentV1 } from '@contract/v1';
import { divisionChipMode, filterByDivision, tabDivision } from '@participant/model/filter';
import { buildRules } from '@participant/model/rules';
import { buildInfo, buildLookup, buildRoster } from '@participant/model/view';
import { DivisionChips, type DivisionHrefs } from '../schedule/DivisionChips';
import { IntroNavigationLink } from '../../intro/IntroNavigationLink';
import { RulesStreamContext, RulesStreamPanel } from '../../PublicRulesStream';
import { FormatSection, OtherSection } from './FormatSection';
import { INFO_SECTIONS, parseInfoParam, withInfoParam, type InfoSection } from './info-param';
import { RosterSection } from './RosterSection';
import { RulesSection } from './RulesSection';
import { useTeamFollows } from './team-follows';
import styles from './info.module.css';

type InfoTab = InfoSection | 'rules';
const WIDE = '(min-width: 40rem)';
const RULES = { value: 'rules', label: '競賽規程' } as const;
const WIDE_SECTIONS = [...INFO_SECTIONS.slice(0, 2), RULES, ...INFO_SECTIONS.slice(2)];

function subscribeWidth(listener: () => void) {
  const query = window.matchMedia?.(WIDE);
  query?.addEventListener?.('change', listener);
  return () => query?.removeEventListener?.('change', listener);
}
const isWide = () => window.matchMedia?.(WIDE).matches ?? false;
// CSS hides the wide control on narrow screens before hydration.
const serverWidth = () => true;
// Preserve the mobile rules alias's content in the server-rendered panel.
const serverRulesWidth = () => false;

function replaceInfoParam(section: InfoSection) {
  const href = withInfoParam(`${window.location.pathname}${window.location.search}`, section);
  // 傳 null：帶 Next 自己的 state 時 Next 不會同步 useSearchParams。
  window.history.replaceState(null, '', `${href}${window.location.hash}`);
}

/**
 * 手機寬的「資訊」分頁（同 App 賽事頁 info 分支）：子分頁分段控制、組別 chip、賽制／隊職員名單／其他資訊。
 * 沒有輪詢或計時器。記住哪一段：子分頁在網址 `?info=`（賽制是預設，所以不寫），換組別、換分頁、重新整理都保留；
 * 換段只改網址（不重新請求頁面），和賽程的比賽日 `?day=` 同一種做法。
 */
export function InfoBody({ snapshot, divisionId = null, divisionHrefs = null, rulesHref = null, introPath = null }: {
  snapshot: PublicTournamentV1;
  /** 網址選的組別（`null` = 沒選，用第一個組別）。 */
  divisionId?: string | null;
  /** 組別 chip 的網址；沒給就不畫 chip 列。 */
  divisionHrefs?: DivisionHrefs | null;
  /** 「列印／PDF」連到的規程頁；沒給就不顯示。 */
  rulesHref?: string | null;
  introPath?: string | null;
}) {
  const searchParams = useSearchParams();
  const search = searchParams?.toString() ?? '';
  const infoParam = searchParams?.get('info');
  const wide = useSyncExternalStore(subscribeWidth, isWide, infoParam === 'rules' ? serverRulesWidth : serverWidth);
  const streamedRules = use(RulesStreamContext);
  const hasRules = streamedRules !== null && !streamedRules.absent;
  const sections = wide && hasRules ? WIDE_SECTIONS : INFO_SECTIONS;
  // 選的當下先記在這裡，等 Next 同步完網址再以網址為準。
  const [picked, setPicked] = useState<{ section: InfoTab; from: string } | null>(null);
  const localSection = picked?.from === search ? picked.section : null;
  const deepLink = wide && streamedRules !== null && infoParam === 'rules';
  const requested = localSection !== null && (localSection !== 'rules' || wide)
    ? localSection : deepLink ? 'rules' : parseInfoParam(infoParam);
  const fallback = requested === 'rules' && !hasRules ? (deepLink ? 'other' : 'roster') : null;
  const section = fallback ?? requested;
  const previousSection = useRef<InfoTab>('format');
  if (fallback === 'roster') setPicked({ section: 'roster', from: search });
  const { trackRef, indicatorRef, ready } = useSegmentIndicator(section);
  const lookup = useMemo(() => buildLookup(snapshot), [snapshot]);
  const currentDivision = tabDivision(snapshot, { tab: 'info', divisionId, info: section });
  const shown = useMemo(() => filterByDivision(snapshot, currentDivision), [snapshot, currentDivision]);
  const { followed, message, toggle } = useTeamFollows(snapshot);
  const chips = section !== 'rules' && divisionChipMode('info', section) !== 'none' && divisionHrefs !== null;

  function select(next: InfoTab) {
    if (next !== 'rules') replaceInfoParam(next);
    setPicked({ section: next, from: search });
  }

  useLayoutEffect(() => {
    if (fallback === 'other' || (!hasRules && wide && previousSection.current === 'rules' && section === 'roster')) {
      document.getElementById(`phone-info-tab-${section}`)?.focus();
      if (section === 'roster') replaceInfoParam(section);
    }
    previousSection.current = section;
  }, [fallback, hasRules, section, wide]);

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const last = sections.length - 1;
    const next = event.key === 'ArrowRight' ? (index === last ? 0 : index + 1)
      : event.key === 'ArrowLeft' ? (index === 0 ? last : index - 1)
        : event.key === 'Home' ? 0
          : event.key === 'End' ? last : null;

    if (next === null) return;
    event.preventDefault();
    select(sections[next].value);
    document.getElementById(`phone-info-tab-${sections[next].value}`)?.focus();
  }

  return (
    <div className={styles.body} data-phone-info>
      <div className={styles.controls} data-chrome-follow>
        <div className={styles.sectionRow}>
        <div ref={trackRef} data-indicator-ready={ready || undefined} className={styles.segments} role="tablist" aria-label="資訊內容">
          <SegmentIndicator indicatorRef={indicatorRef} className={styles.indicator} />
          {sections.map(({ value, label }, index) => {
            const selected = value === section;

            return (
              <button
                key={value}
                type="button"
                role="tab"
                id={`phone-info-tab-${value}`}
                aria-selected={selected}
                data-visual-selected={!ready && selected}
                aria-controls="phone-info-panel"
                tabIndex={selected ? 0 : -1}
                className={value === 'rules' ? `${styles.segment} ${styles.wideRulesTab}` : styles.segment}
                onClick={() => select(value)}
                onKeyDown={(event) => onKeyDown(event, index)}
              >
                {label}
              </button>
            );
          })}
        </div>
        <TournamentShareButton code={snapshot.tournament.code} name={snapshot.tournament.name} label="分享賽事" info />
        </div>
        {chips && <DivisionChips edgeHint dots snapshot={snapshot} divisionId={currentDivision} hrefs={divisionHrefs} includeAll={false} carryInfo />}
      </div>
      <div className={styles.panel} role="tabpanel" id="phone-info-panel" aria-labelledby={`phone-info-tab-${section}`}>
        {section === 'format' && <FormatSection info={buildInfo(shown, lookup)} lookup={lookup} snapshot={shown} />}
        {section === 'roster' && (
          <RosterSection
            snapshot={snapshot}
            roster={buildRoster(shown, lookup)}
            searchable={buildRoster(snapshot, lookup)}
            followed={followed}
            message={message}
            onToggle={toggle}
          />
        )}
        {section === 'other' && <Other snapshot={snapshot} lookup={lookup} rulesHref={rulesHref} introPath={introPath} streamed={streamedRules !== null} />}
        {hasRules && (
          <div
            className={section === 'other' ? styles.narrowRulesPanel : styles.wideRulesPanel}
            hidden={section !== 'rules' && section !== 'other'}
          >
            <RulesStreamPanel layout="phone" />
          </div>
        )}
      </div>
    </div>
  );
}

function Other({ snapshot, lookup, rulesHref, introPath, streamed }: { snapshot: PublicTournamentV1; lookup: ReturnType<typeof buildLookup>; rulesHref: string | null; introPath: string | null; streamed: boolean }) {
  const rules = useMemo(() => buildRules(snapshot), [snapshot]);

  return (
    <>
      {introPath && <IntroNavigationLink href={introPath}>賽事介紹</IntroNavigationLink>}
      <OtherSection info={buildInfo(snapshot, lookup)} />
      {!streamed && rules && <RulesSection rules={rules} printHref={rulesHref} />}
    </>
  );
}
