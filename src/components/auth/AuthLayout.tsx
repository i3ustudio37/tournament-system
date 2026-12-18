import type { ReactNode } from 'react';
import { AppIdentity, BrandFooter } from '@/components/AppIdentity';
import Link from 'next/link';
import { Icon } from '@/ds';
import { ForgotPassword } from './ForgotPassword';
import { ThemeToggle } from '@/components/ThemeToggle';
import styles from './auth.module.css';

export function AuthLayout({ title, description, children, footer, mode = 'login' }: {
  title: string;
  description: string;
  children: ReactNode;
  footer?: ReactNode;
  mode?: 'login' | 'reset';
}) {
  return (
    <div className={styles.page}>
      <div className={`${styles.theme} ${mode === 'login' ? styles.loginTheme : ''}`}>
        {mode === 'login' && <Link href="/" className={styles.backLink}>
          <Icon name="chevron-left" size={18} />觀看賽事
        </Link>}
        <ThemeToggle />
      </div>
      <main className={styles.main}>
        <div className={styles.content}>
          <header className={styles.header}>
            <AppIdentity productName={mode === 'login' ? '' : undefined}
              className={`${styles.brand} ${mode === 'reset' ? styles.resetBrand : ''}`} />
            <h1 className={mode === 'reset' ? styles.resetTitle : styles.title}>{title}</h1>
            <p className={styles.description}>{description}</p>
          </header>
          <div className={styles.formGroup}>
            <div className={styles.formFields}>{children}</div>
            {mode === 'login' && <ForgotPassword />}
          </div>
          {footer && <p className={styles.footer}>{footer}</p>}
        </div>
      </main>
      <BrandFooter className={styles.brandFooter} />
    </div>
  );
}
