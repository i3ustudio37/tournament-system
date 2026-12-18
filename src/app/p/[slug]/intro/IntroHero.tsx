import { formatEventDayTitle } from '@participant/model/event-day-title';
import { introHeroMediaPath, type TournamentIntro } from '@/lib/intro/model';
import styles from './intro.module.css';

export function IntroHero({ intro, ownerId, decorative = false, compact = false }: {
  intro: Pick<TournamentIntro, 'code' | 'name' | 'dates' | 'heroAssetId'>;
  ownerId?: string;
  decorative?: boolean;
  compact?: boolean;
}) {
  const source = introHeroMediaPath(intro, ownerId);
  const dates = formatEventDayTitle(intro.dates);
  const label = `主視覺：${intro.name}`;
  return <div className={`${styles.titleBand} ${source ? styles.titleBandImage : ''}`} data-intro-hero
    data-intro-hero-compact={source && compact ? '' : undefined}
    role={!source && !decorative ? 'img' : undefined} aria-label={!source && !decorative ? [label, dates].filter(Boolean).join('，') : undefined}
    aria-hidden={decorative || undefined}>
    {source
      // Use the same-origin media route so every read reaches its current authorization check.
      // eslint-disable-next-line @next/next/no-img-element
      ? <img src={source} alt={decorative ? '' : label} width={1200} height={628} />
      : <><span>{intro.name}</span>{dates && <small>{dates}</small>}</>}
  </div>;
}
