import type { RenderedChapter } from '@/lib/rules/render-model';

export type AwardRow = NonNullable<RenderedChapter['awardRows']>[number];

export type RulesPrintBlock = { chapterLabel: string } & (
  | { kind: 'heading'; text: string }
  | { kind: 'paragraph'; text: string; award: boolean }
  | { kind: 'awards'; rows: readonly AwardRow[] });

interface RulesMeasurement {
  heading: (text: string) => number;
  paragraph: (text: string) => number;
  awards: (rows: readonly AwardRow[]) => number;
}

const segmenter = new Intl.Segmenter('zh-TW', { granularity: 'grapheme' });

function longestPrefix(text: string, ends: readonly number[], fits: (text: string) => boolean) {
  let low = 0;
  let high = ends.length;
  while (low < high) {
    const middle = Math.floor((high + low) / 2);
    if (fits(text.slice(0, ends[middle]))) low = middle + 1;
    else high = middle;
  }
  return low === 0 ? 0 : ends[low - 1];
}

function characterPrefix(text: string, fits: (text: string) => boolean) {
  const ends = Array.from(segmenter.segment(text), ({ index, segment }) => index + segment.length);
  return longestPrefix(text, ends, fits);
}

export function rulesChapterBlocks(chapter: RenderedChapter): RulesPrintBlock[] {
  const { no, title, body, autoLines, organizerLines, awardRows } = chapter;
  const chapterLabel = no ?? title;
  const award = Boolean(awardRows?.length);
  const paragraphs = [...(award ? organizerLines ?? [] : autoLines), ...(body === '' ? [] : [body])];
  return [
    { kind: 'heading', text: no === null ? title : `${no}、${title}`, chapterLabel },
    ...(award && awardRows ? [{ kind: 'awards' as const, rows: awardRows, chapterLabel }] : []),
    ...paragraphs.map(text => ({ kind: 'paragraph' as const, text, award, chapterLabel })),
  ];
}

export function rulesBlockGap(block: RulesPrintBlock) {
  if (block.kind === 'heading') return 16;
  return block.kind === 'awards' || block.award ? 8 : 4;
}

export function paginateRules(
  chapters: readonly RenderedChapter[],
  budgets: { first: number; continuation: number },
  measure: RulesMeasurement,
): RulesPrintBlock[][] {
  const pages: RulesPrintBlock[][] = [];
  let page: RulesPrintBlock[] = [];
  let used = 0;

  const gap = (block: RulesPrintBlock) => page.length ? rulesBlockGap(block) : 0;
  const available = (block: RulesPrintBlock) => (pages.length ? budgets.continuation : budgets.first) - used - gap(block);

  function add(block: RulesPrintBlock, height: number) {
    used += gap(block) + height;
    page.push(block);
  }

  function advance(keepHeading = false) {
    const last = page.at(-1);
    const lead = keepHeading && last?.kind === 'heading' ? last : undefined;
    if (page.length <= (lead ? 1 : 0)) return false;
    if (lead) page.pop();
    pages.push(page);
    page = [];
    used = 0;
    if (lead) add(lead, measure.heading(lead.text));
    return true;
  }

  function fullPageSpace(block: RulesPrintBlock) {
    const last = page.at(-1);
    return budgets.continuation - (last?.kind === 'heading' ? measure.heading(last.text) + rulesBlockGap(block) : 0);
  }

  function addParagraph(block: Extract<RulesPrintBlock, { kind: 'paragraph' }>) {
    let text = block.text;
    for (;;) {
      const height = measure.paragraph(text);
      const space = available(block);
      if (height <= space) {
        add({ ...block, text }, height);
        return;
      }

      const fits = (part: string) => measure.paragraph(part) <= space;
      const stops = Array.from(text.matchAll(/[。！？]+/gu), match => match.index + match[0].length);
      let split = longestPrefix(text, stops, fits);
      if (!split) {
        if (height <= fullPageSpace(block) && advance(true)) continue;
        split = characterPrefix(text, fits);
      }
      if (!split) {
        if (advance(true)) continue;
        throw new RangeError('The rules page has no room for a line of text.');
      }

      const prefix = text.slice(0, split);
      add({ ...block, text: prefix }, measure.paragraph(prefix));
      text = text.slice(split);
      if (text === '') return;
      advance();
    }
  }

  function addAwards(block: Extract<RulesPrintBlock, { kind: 'awards' }>) {
    const pending = [...block.rows];
    let batch: AwardRow[] = [];

    for (let index = 0; index < pending.length;) {
      const row = pending[index];
      const candidate = [...batch, row];
      const height = measure.awards(candidate);
      const space = available(block);
      if (height <= space) {
        batch = candidate;
        index++;
        continue;
      }

      if (batch.length) {
        add({ ...block, rows: batch }, measure.awards(batch));
        batch = [];
        advance();
        continue;
      }
      if (height <= fullPageSpace(block) && advance(true)) continue;

      const teamsEnd = characterPrefix(row.teams, teams => measure.awards([{ teams, places: '' }]) <= space);
      const placesEnd = characterPrefix(row.places, places => measure.awards([{ teams: '', places }]) <= space);
      if (teamsEnd === 0 && placesEnd === 0) {
        if (advance(true)) continue;
        throw new RangeError('The rules page has no room for an award row.');
      }

      const part = { teams: row.teams.slice(0, teamsEnd), places: row.places.slice(0, placesEnd) };
      add({ ...block, rows: [part] }, measure.awards([part]));
      pending[index] = { teams: row.teams.slice(teamsEnd), places: row.places.slice(placesEnd) };
      advance();
    }

    if (batch.length) add({ ...block, rows: batch }, measure.awards(batch));
  }

  for (const chapter of chapters) {
    if (chapter.appendix) advance();
    for (const block of rulesChapterBlocks(chapter)) {
      switch (block.kind) {
        case 'heading': {
          const height = measure.heading(block.text);
          if (height > available(block)) advance();
          add(block, height);
          break;
        }
        case 'paragraph':
          addParagraph(block);
          break;
        case 'awards':
          addAwards(block);
          break;
      }
    }
  }
  if (page.length || pages.length === 0) pages.push(page);
  return pages;
}
