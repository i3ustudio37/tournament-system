'use client';

import { useState } from 'react';
import type { RulesChapter, RulesView } from '@participant/model/rules';
import styles from './info.module.css';

function Chapter({ chapter, open, onToggle }: { chapter: RulesChapter; open: boolean; onToggle: () => void }) {
  return (
    <section className={styles.card}>
      <button type="button" className={styles.chapterButton} aria-expanded={open} aria-label={chapter.title} onClick={onToggle}>
        <span className={styles.chapterTitle}>{chapter.title}</span>
        <span className={styles.chevron} aria-hidden="true">{open ? '▴' : '▾'}</span>
      </button>
      {open && (
        <div className={styles.chapterBody}>
          {chapter.awards && (
            <div>
              <div className={styles.awardRow} data-head>
                <span className={styles.awardCell}>參賽隊數</span>
                <span className={styles.awardCell}>頒獎名額</span>
              </div>
              {chapter.awards.map((row) => (
                <div key={row.teams} className={styles.awardRow}>
                  <span className={styles.awardCell}>{row.teams}</span>
                  <span className={styles.awardCell}>{row.places}</span>
                </div>
              ))}
            </div>
          )}
          {chapter.lines.map((segments, index) => (
            <p key={index} className={styles.ruleLine}>
              {segments.map((segment, at) => segment.href
                ? <a key={at} className={styles.link} href={segment.href} target="_blank" rel="noopener noreferrer">{segment.text}</a>
                : segment.text)}
            </p>
          ))}
          {chapter.body !== '' && <p className={styles.ruleLine}>{chapter.body}</p>}
        </div>
      )}
    </section>
  );
}

/**
 * 資訊分頁的「其他資訊」下方是競賽規程（同 App `RulesSection`）：章節可展開（第一章預設展開）、
 * 全部展開／收合、頒獎名額表；「列印／PDF」連到網頁既有的規程頁。
 */
export function RulesSection({ rules, printHref }: { rules: RulesView; printHref: string | null }) {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(rules.chapters.slice(0, 1).map((chapter) => chapter.key)));
  const allOpen = rules.chapters.length > 0 && rules.chapters.every((chapter) => open.has(chapter.key));
  const toggle = (key: string) =>
    setOpen((current) => {
      const next = new Set(current);

      if (next.has(key)) next.delete(key);
      else next.add(key);

      return next;
    });

  return (
    <div className={styles.rules} data-info-rules>
      <div className={styles.titleRow}>
        <h2 className={styles.sectionTitle}>競賽規程</h2>
        {rules.updated && <p className={styles.note}>最後更新：{rules.updated}</p>}
      </div>
      <div className={styles.actions}>
        {rules.chapters.length > 1 && (
          <button type="button" className={styles.action} onClick={() => setOpen(allOpen ? new Set() : new Set(rules.chapters.map((chapter) => chapter.key)))}>
            {allOpen ? '全部收合' : '全部展開'}
          </button>
        )}
        {/* 整頁載入規程專頁（同舊版面），不做 client 導覽。 */}
        {printHref && <a className={styles.action} href={printHref}>列印／PDF</a>}
      </div>
      {rules.chapters.length === 0
        ? <div className={styles.card}><p className={styles.note}>主辦單位尚未公布規程內容。</p></div>
        : rules.chapters.map((chapter) => (
          <Chapter key={chapter.key} chapter={chapter} open={open.has(chapter.key)} onToggle={() => toggle(chapter.key)} />
        ))}
    </div>
  );
}
