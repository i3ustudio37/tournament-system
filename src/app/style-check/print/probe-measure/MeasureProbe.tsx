'use client';

import { useRef, useState } from 'react';
import { PrintPage, PrintTable } from '@/ds';
import { PrintDocument, usePrintMeasurement } from '@/lib/print/PrintDocument';
import { paginate } from '@/lib/print/paginate';
import styles from './probe.module.css';

const sections = ['賽事', '隊伍', '名次'] as const;
const budgets = { first: 870, continuation: 900 };

function Content({ section }: { section: string }) {
  return <div className={styles.block}>
    <PrintTable heading={section} header={<tr><th scope="col">隊伍</th><th scope="col">名次</th></tr>}>
      <tbody><tr><td>溪光04隊</td><td>第 1 名</td></tr></tbody>
    </PrintTable>
  </div>;
}

function Measurement({ commit }: { commit: (pages: string[][]) => void }) {
  const root = useRef<HTMLDivElement>(null);
  usePrintMeasurement(() => {
    if (!root.current) return;
    const blocks = Array.from(root.current.children, (element, index) => ({
      height: element.getBoundingClientRect().height,
      section: sections[index],
    }));
    const pages = paginate(blocks, budgets).map(page => page.map(({ block }) => block.section));
    return () => commit(pages);
  });
  return <div ref={root}>{sections.map(section => <Content key={section} section={section} />)}</div>;
}

export function MeasureProbe() {
  const [pages, setPages] = useState<string[][]>([[sections[0], sections[1]], [sections[2]]]);
  return <PrintDocument measure={<Measurement commit={setPages} />}>
    {pages.map(page => <PrintPage key={page[0]} eventName="星芽盃全國石球錦標賽" documentName="競賽規程">
      {page.map(section => <Content key={section} section={section} />)}
    </PrintPage>)}
  </PrintDocument>;
}
