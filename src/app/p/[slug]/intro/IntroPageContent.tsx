import type { ReactNode } from 'react';
import { Badge, Button, Card } from '@/ds';
import { BrandFooter } from '@/components/AppIdentity';
import { formatEventDayTitle } from '@participant/model/event-day-title';
import { safeRegistrationHref } from '@/lib/rules/registration-draft';
import { publicPath } from '@/lib/tournaments/format';
import { listTournamentUnits } from '@/lib/tournaments/units';
import { formatIntroMinute, introPhaseLabel, introUrl, type TournamentIntro } from '@/lib/intro/model';
import { IntroContent } from './IntroContent';
import { IntroHero } from './IntroHero';
import { IntroNavigationLink } from './IntroNavigationLink';
import { IntroRegistrationCta } from './IntroRegistrationCta';
import { IntroShare } from './IntroShare';
import styles from './intro.module.css';

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return <div className={styles.detail}><dt>{label}</dt><dd>{children}</dd></div>;
}

export function IntroPageContent({ intro, ownerId }: { intro: TournamentIntro; ownerId?: string }) {
  const preview = ownerId !== undefined;
  const { code, name, venue, dates, divisionNames, registration, rulesPublic, schedulePublished } = intro;
  const dateLabel = formatEventDayTitle(dates);
  const units = listTournamentUnits(intro.units);
  const phaseText = introPhaseLabel(registration);
  const href = registration.phase === 'open' ? safeRegistrationHref(registration.url) : null;
  const opens = registration.opensImmediately ? '即日起' : formatIntroMinute(registration.opensAt);
  const closes = formatIntroMinute(registration.closesAt);
  const registrationPeriod = opens && closes ? `${opens} – ${closes}` : opens || closes;
  const hasRegistration = registrationPeriod || registration.entryFee || registration.contacts.length > 0;
  const boardPath = publicPath(code);
  const rulesLink = rulesPublic && <IntroNavigationLink href={`${boardPath}/rules`}>競賽規程</IntroNavigationLink>;
  const publishedLinks = schedulePublished && <>
    <IntroNavigationLink href={boardPath}>賽程與成績</IntroNavigationLink>
    <IntroNavigationLink href={`${boardPath}?view=info&info=roster`}>隊伍名單</IntroNavigationLink>
    {rulesLink}
  </>;
  const registrationDetails = hasRegistration && <dl>
    {registrationPeriod && <Detail label="報名期間">{registrationPeriod}</Detail>}
    {registration.entryFee && <Detail label="報名費">{registration.entryFee}</Detail>}
    {registration.contacts.length > 0 && <Detail label="聯絡人">
      <ul className={styles.contacts}>{registration.contacts.map((contact, index) =>
        <li key={index}><span>{contact.name}{contact.phone && <>　{contact.phone}</>}</span>
          {contact.email && <span>{contact.email}</span>}</li>)}</ul>
    </Detail>}
  </dl>;
  const registrationSection = href ? <IntroRegistrationCta href={href}>{registrationDetails}</IntroRegistrationCta>
    : (hasRegistration || registration.phase === 'closed') &&
    <section className={styles.section} aria-labelledby="intro-registration">
      <h2 id="intro-registration">報名</h2>
      <Card padding="var(--space-4)">
        <div className={styles.registrationCard}>
          {registrationDetails}
          {registration.phase === 'closed' && <Button disabled variant="secondary" size="lg" block>報名已截止</Button>}
        </div>
      </Card>
    </section>;
  const content = intro.content && <IntroContent content={intro.content} code={code} ownerId={ownerId} />;

  return <div className={`${styles.page} ${href ? styles.withCta : ''}`} data-intro-page>
    <div className={styles.container}>
      <IntroHero intro={intro} ownerId={ownerId} decorative compact={schedulePublished} />
      <main className={styles.main}>
        <section className={styles.summary} aria-labelledby="intro-title">
          <div className={styles.headingRow}>
            <div className={styles.heading}>
              {phaseText && registration.phase !== 'closed' && <Badge size="md" tone={registration.phase === 'open' ? 'success' : 'neutral'}>{phaseText}</Badge>}
              <h1 id="intro-title">{name}</h1>
            </div>
            {!preview && <IntroShare name={name} url={introUrl(code)} />}
          </div>
          {(dateLabel || venue || divisionNames.length > 0) && <Card className={styles.details} padding="var(--space-4)">
            <dl>
              {dateLabel && <Detail label="日期">{dateLabel}</Detail>}
              {venue && <Detail label="地點">{venue}</Detail>}
              {divisionNames.length > 0 && <Detail label="組別"><div className={styles.divisions}>
                {divisionNames.map((division, index) => <Badge key={index} tone="neutral" variant="outline" size="md">{division}</Badge>)}
              </div></Detail>}
            </dl>
          </Card>}
        </section>

        {schedulePublished ? <nav className={styles.links} aria-label="賽事連結">
          {registration.phase === 'closed' && rulesPublic
            ? <Card className={styles.closedLinks} padding="0">{publishedLinks}</Card>
            : publishedLinks}
        </nav> : <>{registrationSection}{content}</>}

        {units.length > 0 && <section className={`${styles.section} ${styles.units}`} aria-labelledby="intro-units">
          <h2 id="intro-units">賽事單位</h2>
          <Card className={styles.details} padding="var(--space-4)"><dl>{units.map(({ category, label, names }) =>
            <Detail key={category} label={label}>{names.join('、')}</Detail>)}</dl></Card>
        </section>}

        {schedulePublished ? <>{registrationSection}{content}</> : rulesPublic &&
          <nav className={styles.links} aria-label="賽事連結">{rulesLink}</nav>}
      </main>
    </div>
    {!preview && <div data-intro-footer><BrandFooter /></div>}
  </div>;
}
