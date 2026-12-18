'use client';

import { useCallback, useRef, useState, type ReactNode, type Ref } from 'react';
import { PrintPage, PrintTable } from '@/ds';
import { rangeText } from '@/lib/print/page-range';
import { PrintDocument, usePrintMeasurement } from '@/lib/print/PrintDocument';
import type { RenderedRules } from '@/lib/rules/render-model';
import { paginateRules, rulesChapterBlocks, type RulesPrintBlock } from './rules-pagination';
import styles from './print.module.css';

function AwardsTable({ children }: { children: ReactNode }) {
  return <div className={styles.awardTable}>
    <PrintTable header={<tr><th scope="col">參賽隊數</th><th scope="col">頒獎名額</th></tr>}>
      {children}
    </PrintTable>
  </div>;
}

function RulesPage({ name, detail, range, continued = false, children }: {
  name: string;
  detail?: string;
  range?: string;
  continued?: boolean;
  children: ReactNode;
}) {
  return <PrintPage eventName={name} detail={detail} range={range}
    className={styles.rulesPage}
    data-print-continuation={continued || undefined}
    documentName="競賽規程">
    {children}
  </PrintPage>;
}

function RulesBody({ blocks }: { blocks: readonly RulesPrintBlock[] }) {
  return <div className={styles.rulesBody}>
    {blocks.map((block, index) => {
      if (block.kind === 'heading') return <h3 className={styles.chapterHeading} key={index}>{block.text}</h3>;
      if (block.kind === 'paragraph') return <p className={styles.paragraph} data-award={block.award || undefined} key={index}>{block.text}</p>;
      return <AwardsTable key={index}><tbody>{block.rows.map((row, index) =>
        <tr key={index}><td>{row.teams}</td><td>{row.places}</td></tr>,
      )}</tbody></AwardsTable>;
    })}
  </div>;
}

function RulesMeasurement({ name, detail, probe, read }: {
  name: string;
  detail?: string;
  probe: Ref<HTMLDivElement>;
  read: Parameters<typeof usePrintMeasurement>[0];
}) {
  usePrintMeasurement(read);
  return <div ref={probe}>
    <div className={styles.measurePages}>
      <RulesPage name={name} detail={detail}><div data-rules-first-budget="" className={styles.measureBudget} /></RulesPage>
      <RulesPage name={name} continued><div data-rules-next-budget="" className={styles.measureBudget} /></RulesPage>
    </div>
    <h3 className={styles.chapterHeading} data-measure-heading="" />
    <p className={styles.paragraph} data-measure-paragraph="" />
    <div data-measure-awards=""><AwardsTable><tbody /></AwardsTable></div>
  </div>;
}

export function PrintRulesSheets({ rules, detail }: { rules: RenderedRules; detail?: string }) {
  const probe = useRef<HTMLDivElement>(null);
  const [measuredPages, setMeasuredPages] = useState<RulesPrintBlock[][] | null>(null);
  const measure = useCallback(() => {
    const container = probe.current;
    if (!container) return;
    const first = container.querySelector('[data-rules-first-budget]')!;
    const continuation = container.querySelector('[data-rules-next-budget]')!;
    const heading = container.querySelector('[data-measure-heading]')!;
    const paragraph = container.querySelector('[data-measure-paragraph]')!;
    const award = container.querySelector('[data-measure-awards]')!;
    const body = award.querySelector('tbody')!;
    const budgets = {
      first: first.getBoundingClientRect().height - 2,
      continuation: continuation.getBoundingClientRect().height - 2,
    };
    if (Math.min(budgets.first, budgets.continuation) < 100) return;

    const heightOf = (element: Element, text: string) => {
      element.textContent = text;
      return element.getBoundingClientRect().height;
    };
    const pages = paginateRules(rules.chapters, budgets, {
      heading: text => heightOf(heading, text),
      paragraph: text => heightOf(paragraph, text),
      awards: rows => {
        body.replaceChildren(...rows.map(row => {
          const tr = body.ownerDocument.createElement('tr');
          tr.insertCell().textContent = row.teams;
          tr.insertCell().textContent = row.places;
          return tr;
        }));
        return award.getBoundingClientRect().height;
      },
    });
    return () => setMeasuredPages(pages);
  }, [rules]);

  const pages = measuredPages ?? [rules.chapters.flatMap(rulesChapterBlocks)];
  return <PrintDocument measure={<RulesMeasurement name={rules.title} detail={detail} probe={probe} read={measure} />}>
    {pages.map((blocks, index) => (
      <RulesPage key={index} name={rules.title} detail={detail} continued={index !== 0}
        range={blocks.length ? `章節 ${rangeText(blocks[0].chapterLabel, blocks[blocks.length - 1].chapterLabel)}` : undefined}>
        <RulesBody blocks={blocks} />
      </RulesPage>
    ))}
  </PrintDocument>;
}
