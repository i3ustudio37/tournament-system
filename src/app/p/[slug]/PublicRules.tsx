import { Fragment } from 'react';

import { Icon } from '@/ds';
import { formatRulesUpdatedAt } from '@/components/rules/RulesDocument';
import type { PublicRules as PublicRulesData } from '@/lib/public/rules';
import { describeRegistrationLines } from '@/lib/rules/derive';
import { safeMailtoHref, safeRegistrationHref } from '@/lib/rules/public-links';
import type { RenderedChapter } from '@/lib/rules/render-model';
import type { RegistrationContact } from '@/lib/rules/validate';

import styles from './PublicRules.module.css';
import { RulesExpandAll } from './RulesExpandAll';

type Registration = PublicRulesData['source']['registration'];

function Lines({ lines }: { lines: readonly string[] }) {
  return lines.map((line, index) => <p key={index} className={styles.line}>{line}</p>);
}

function EmailText({ email }: { email: string }) {
  const href = safeMailtoHref(email);

  return href === null ? email : <a href={href} className={styles.link}>{email}</a>;
}

/** Same words as `contactText` in `@/lib/rules/derive`, with the email as a `mailto:` link when it is strictly valid. */
function ContactLine({ contact }: { contact: RegistrationContact }) {
  const details = [
    contact.phone === null ? null : <Fragment key="phone">電話 {contact.phone}</Fragment>,
    contact.email === null ? null : <Fragment key="email">Email <EmailText email={contact.email} /></Fragment>,
  ].filter((part) => part !== null);

  return (
    <p className={styles.line}>
      聯絡人：{contact.name}
      {details.length > 0 && <>（{details.flatMap((part, index) => (index === 0 ? [part] : ['、', part]))}）</>}
    </p>
  );
}

/** Chapter 八 with the registration link and the emails as anchors; everything else stays text. */
function RegistrationLines({ registration }: { registration: NonNullable<Registration> }) {
  return describeRegistrationLines(registration).map((line, index) => {
    if (line.kind === 'contact') return <ContactLine key={index} contact={line.contact} />;

    if (line.kind === 'url') {
      const href = safeRegistrationHref(line.url);

      return (
        <p key={index} className={styles.line}>
          報名連結：
          {href === null
            ? line.url
            : <a href={href} className={styles.link} target="_blank" rel="noopener noreferrer nofollow">{line.url}</a>}
        </p>
      );
    }

    return <p key={index} className={styles.line}>{line.text}</p>;
  });
}

function ChapterBody({ chapter, registration }: { chapter: RenderedChapter; registration: Registration }) {
  const table = chapter.awardRows;

  return (
    <div className={styles.chapterBody}>
      {table !== undefined ? (
        // Public side: the table only; the per-division lines are organizer extras.
        <table className={styles.awardTable}>
          <thead>
            <tr><th scope="col">參賽隊數</th><th scope="col">頒獎名額</th></tr>
          </thead>
          <tbody>
            {table.map((row) => <tr key={row.teams}><td>{row.teams}</td><td>{row.places}</td></tr>)}
          </tbody>
        </table>
      ) : chapter.key === 'registration' && registration !== null ? (
        <RegistrationLines registration={registration} />
      ) : (
        <Lines lines={chapter.autoLines} />
      )}
      {chapter.body !== '' && <p className={`${styles.line} ${styles.body}`}>{chapter.body}</p>}
    </div>
  );
}

/**
 * 公開的競賽規程（#14 §7.1）：章節目錄＝可展開的 `<details>`（第一章預設展開）、
 * 「全部展開」與「下載 PDF」。資訊分頁與規程模式共用。
 *
 * 只吃 `get_public_rules_v1` 的結果；所有文字都是 React 文字節點，只有驗證過的
 * `https:` 報名連結與嚴格格式的 Email 會變成連結。「下載 PDF」用一般 `<a>`：
 * 整頁載入規程專頁，不做 client 導覽與預先載入（避免本頁的列印樣式殘留過去）。
 */
export function PublicRules({ rules, pdfHref }: { rules: PublicRulesData; pdfHref: string }) {
  const { chapters } = rules.rendered;
  const updated = formatRulesUpdatedAt(rules.rendered.updatedAt);

  return (
    <section className={styles.rules} aria-labelledby="public-rules-title" data-public-rules>
      <div className={styles.head}>
        <h2 id="public-rules-title" className={styles.title}>競賽規程</h2>
        {updated !== null && <p className={styles.updated}>最後更新：{updated}</p>}
      </div>
      <div className={`no-print ${styles.actions}`}>
        {chapters.length > 1 && <RulesExpandAll initiallyAllOpen={false} />}
        <a href={pdfHref} className={styles.pdf}>
          <Icon name="5071-download" size={18} />下載 PDF
        </a>
        <span className={styles.hint}>在列印視窗選「另存為 PDF」</span>
      </div>
      {chapters.length === 0 ? (
        <p className={styles.empty}>主辦單位尚未公布規程內容。</p>
      ) : (
        <div className={styles.chapters}>
          {chapters.map((chapter, index) => (
            <details key={chapter.key} className={styles.chapter} open={index === 0}>
              <summary className={styles.summary}>
                <span>{chapter.no === null ? chapter.title : `${chapter.no}、${chapter.title}`}</span>
                <Icon name="5071-chevron-down" size={18} className={styles.chevron} color="var(--text-muted)" />
              </summary>
              <ChapterBody chapter={chapter} registration={rules.source.registration} />
            </details>
          ))}
        </div>
      )}
    </section>
  );
}
