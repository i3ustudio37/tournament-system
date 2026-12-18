'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ButtonLink, Card } from '@/ds';
import styles from './intro.module.css';

export function IntroRegistrationCta({ href, children }: { href: string; children: ReactNode }) {
  const region = useRef<HTMLElement>(null);
  const [sticky, setSticky] = useState(false);

  useEffect(() => {
    if (!region.current || typeof IntersectionObserver === 'undefined') return;
    const element = region.current;
    const footer = element.closest('[data-intro-page]')?.querySelector('[data-intro-footer]');
    const mobile = window.matchMedia('(width < 48rem)');
    const update = () => {
      const beforeFooter = !footer || footer.getBoundingClientRect().top >= window.innerHeight;
      setSticky(mobile.matches && beforeFooter && element.getBoundingClientRect().bottom <= 0);
    };
    const observer = new IntersectionObserver(update, { threshold: 0 });
    observer.observe(element);
    if (footer) observer.observe(footer);
    mobile.addEventListener('change', update);
    update();
    return () => {
      observer.disconnect();
      mobile.removeEventListener('change', update);
    };
  }, []);

  const link = { href, nativeLink: true, target: '_blank', rel: 'noopener noreferrer nofollow',
    iconRight: 'external-link', size: 'lg' } as const;

  return <>
    <section ref={region} className={styles.section} aria-labelledby="intro-registration">
      <h2 id="intro-registration">報名</h2>
      <Card padding="var(--space-4)">
        <div className={styles.registrationCard}>
          {children}
          <ButtonLink {...link} className={styles.inlineCta} tabIndex={sticky ? -1 : undefined} aria-hidden={sticky || undefined}>前往報名</ButtonLink>
        </div>
      </Card>
    </section>
    {sticky && <div className={styles.sticky}><ButtonLink {...link} block>前往報名</ButtonLink></div>}
  </>;
}
