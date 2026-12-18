'use client';

import { useSyncExternalStore } from 'react';
import type { ThemePreference } from '@/lib/ui/theme';
import {
  currentThemePreference,
  serverThemePreference,
  setThemePreference,
  subscribeThemePreference,
} from '@/lib/ui/theme-preference';
import styles from './phone.module.css';

/** 順序與文字同 App `APPEARANCE_OPTIONS`。 */
export const APPEARANCE_OPTIONS: readonly { value: ThemePreference; label: string }[] = [
  { value: 'light', label: '淺色' },
  { value: 'dark', label: '深色' },
  { value: 'system', label: '系統' },
];

/** 迷你頁面：標題列、兩條字、一顆強調色按鈕。系統＝左上淺、右下深，斜切。 */
function MiniPage({ tone }: { tone: 'light' | 'dark' }) {
  const t = tone === 'light' ? styles.miniLight : styles.miniDark;

  return (
    <g className={t}>
      <rect className={styles.miniBg} x={0} y={0} width={90} height={60} />
      <rect className={styles.miniSurface} x={10} y={10} width={70} height={40} rx={4} />
      <rect className={styles.miniText} x={16} y={17} width={36} height={5} rx={2.5} />
      <rect className={styles.miniMuted} x={16} y={27} width={52} height={4} rx={2} opacity={0.5} />
      <rect className={styles.miniAccent} x={16} y={36} width={22} height={7} rx={3.5} />
    </g>
  );
}

function AppearanceThumb({ value }: { value: ThemePreference }) {
  return (
    <svg className={styles.thumbSvg} viewBox="0 0 90 60" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">
      {value === 'system' ? (
        <>
          <defs>
            <clipPath id="phone-appearance-dark-half">
              <polygon points="90,0 90,60 0,60" />
            </clipPath>
          </defs>
          <MiniPage tone="light" />
          <g clipPath="url(#phone-appearance-dark-half)">
            <MiniPage tone="dark" />
          </g>
        </>
      ) : (
        <MiniPage tone={value} />
      )}
    </svg>
  );
}

export function AppearanceCards() {
  const preference = useSyncExternalStore(subscribeThemePreference, currentThemePreference, serverThemePreference);

  return (
    <div role="radiogroup" aria-label="外觀" className={styles.cards}>
      {APPEARANCE_OPTIONS.map(({ value, label }) => {
        const selected = value === preference;

        return (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={label}
            className={styles.card}
            onClick={() => setThemePreference(value)}
          >
            <span className={styles.thumb} data-selected={selected || undefined}>
              <AppearanceThumb value={value} />
            </span>
            <span className={styles.cardLabel} data-selected={selected || undefined}>{label}</span>
          </button>
        );
      })}
    </div>
  );
}
