'use client';

import { PublicQrCode } from '@/app/(app)/PublicQrCode';
import { IntroHero } from '@/app/p/[slug]/intro/IntroHero';
import { eventDayRanges, formatEventDayTitle } from '@participant/model/event-day-title';
import { Button, ButtonLink, PrintPage } from '@/ds';
import { shortDateWithWeekday } from '@/lib/divisions/board';
import type { TournamentIntro } from '@/lib/intro/model';
import { paginate } from '@/lib/print/paginate';
import { rangeText } from '@/lib/print/page-range';
import { PrintDocument } from '@/lib/print/PrintDocument';
import type { StageSummary } from '@/lib/stages/summary';
import { useIntroShare } from '@/lib/tournaments/use-intro-share';
import styles from '../../publish/poster/poster.module.css';
import layout from './intro-poster.module.css';

export type FlyerStage = Pick<StageSummary, 'id' | 'name' | 'displayFormatLabel' | 'formatLine'>;

function flyerPages(stages: readonly FlyerStage[], compactTitle: boolean, compactSubtitle: boolean, titleLength: number, subtitleLength: number) {
  // The first page reserves space for the artwork and QR, and continuations
  // can devote the content area to stage descriptions.
  const blocks: { stage: FlyerStage | null; height: number }[] = [
    { stage: null, height: 0 },
    ...stages.map((stage) => ({
      stage,
      height: 34 + 23 * Math.ceil(Array.from(stage.formatLine).length / 41)
        + 23 * (Math.max(1, Math.ceil(Array.from(stage.name).length / 28)) - 1),
    })),
  ];
  const titleExtra = compactTitle ? Math.max(0, 34 * Math.ceil(titleLength / 23) - 58) : 0;
  const subtitleExtra = compactSubtitle ? Math.max(0, 23 * Math.ceil(subtitleLength / 40) - 31) : 0;
  return paginate(blocks, { first: Math.max(0, 248 - titleExtra - subtitleExtra), continuation: 818 })
    .map((page) => page.flatMap(({ block }) => block.stage ? [block.stage] : []));
}

export function IntroPosterSheet({ tournamentId, intro, stageSummaries }: {
  tournamentId: string;
  intro: TournamentIntro;
  stageSummaries: readonly FlyerStage[];
}) {
  const { name, dates, venue, code } = intro;
  const share = useIntroShare(code);
  const ranges = eventDayRanges(dates);
  const day = ranges.length === 1 && ranges[0].first === ranges[0].last ? ranges[0].first : undefined;
  const dateLabel = day ? `${day.slice(0, 4)}/${shortDateWithWeekday(day)}` : formatEventDayTitle(dates);
  const subtitle = [dateLabel, venue].filter(Boolean).join(' · ');
  const titleLength = Array.from(name).length;
  const subtitleLength = Array.from(subtitle).length;
  const compactTitle = titleLength > 13;
  const compactSubtitle = subtitleLength > 30;
  const pages = flyerPages(stageSummaries, compactTitle, compactSubtitle, titleLength, subtitleLength);
  const stageOrder = new Map(stageSummaries.map((stage, index) => [stage.id, index + 1]));
  return <div className={styles.page} data-poster-page>
    <div className={`no-print ${styles.toolbar}`}>
      <h1>宣傳單</h1>
      <div className={styles.toolbarActions}>
        <ButtonLink href={`/t/${tournamentId}?step=resources&sub=intro`} variant="ghost">返回落地頁設定</ButtonLink>
        <Button type="button" variant="primary" iconLeft="printer" onClick={() => window.print()}>列印宣傳單</Button>
      </div>
    </div>
    <div className={layout.pages} aria-label="宣傳單預覽">
      <PrintDocument>
        {pages.map((page, index) => (
          <PrintPage
            key={page[0]?.id ?? 'flyer'}
            className={layout.sheet}
            eventName={name}
            documentName="宣傳單"
            detail={subtitle}
            range={page.length ? `階段 ${rangeText(
              stageOrder.get(page[0].id)!, stageOrder.get(page[page.length - 1].id)!,
            )}` : '賽事資訊'}
            data-print-continuation={index > 0 || undefined}
            data-long-title={compactTitle || undefined}
            data-long-subtitle={compactSubtitle || undefined}
          >
            <div className={layout.content}>
              {index === 0 && (
                <div className={layout.artwork}><IntroHero intro={intro} ownerId={tournamentId} decorative /></div>
              )}
              {page.length > 0 && (
                <section className={layout.summary} aria-label="賽制摘要">
                  <h3>賽制摘要</h3>
                  {page.map((stage) => (
                    <div key={stage.id}>
                      <h4>{stage.name} · {stage.displayFormatLabel}</h4>
                      <p>{stage.formatLine}</p>
                    </div>
                  ))}
                </section>
              )}
              {index === 0 && share && (
                <div className={layout.link}>
                  <div className={layout.qr}><PublicQrCode name={name} share={share} variant="poster" /></div>
                  <p className={layout.url}>{share.url.replace(/^https:\/\//, '')}</p>
                </div>
              )}
            </div>
          </PrintPage>
        ))}
      </PrintDocument>
    </div>
  </div>;
}
