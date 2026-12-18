import { describe, expect, it } from 'vitest';

import { deriveAutoBlocks, type RulesSourceInput } from './derive';
import { createDefaultRulesDocument, numberSections } from './model';
import { buildRenderedRules, isEmptyBuiltinChapter, tocMarker } from './render-model';

const source: RulesSourceInput = {
  tournament: { name: '春季盃', venue: '台北滾球場', units: { host: ['A 協會'] } },
  registration: null,
  awardRule: null,
  eventDays: null,
  divisions: null,
};

describe('buildRenderedRules', () => {
  it('numbers visible chapters, skips hidden ones and 附件 numbering, and flags appendices', () => {
    const document = createDefaultRulesDocument();
    document.sections[0].body = '推廣滾球';
    document.sections[1].hidden = true; // organizers hidden: its auto lines must not appear
    document.sections[2].body = '協辦：B 協會';
    document.sections[13].body = '未盡事宜另行公告';
    document.sections.push({ key: 'custom:7f3a9c21', hidden: false, title: '附件：同意書', body: '同意書內容' });
    document.sections.push({ key: 'custom:7f3a9c22', hidden: true, title: '附件：隱藏', body: 'x' });

    const rendered = buildRenderedRules({
      document,
      auto: deriveAutoBlocks(source),
      title: '春季盃',
      updatedAt: '2026-10-08T00:00:00Z',
    });

    expect(rendered.title).toBe('春季盃');
    expect(rendered.updatedAt).toBe('2026-10-08T00:00:00Z');
    expect(rendered.chapters[0]).toEqual({
      key: 'purpose',
      no: '一',
      title: '目的',
      autoLines: [],
      body: '推廣滾球',
      appendix: false,
    });
    expect(rendered.chapters.map((chapter) => [chapter.key, chapter.no])).toEqual([
      ['purpose', '一'],
      ['coHosts', '二'],
      ['venue', '三'],
      ['supplementary', '四'],
      ['custom:7f3a9c21', null],
    ]);
    expect(rendered.chapters[4]).toMatchObject({ appendix: true, autoLines: [], body: '同意書內容' });
  });

  it('leaves out built-in chapters with no text and no system data, but keeps custom chapters', () => {
    const document = createDefaultRulesDocument();
    document.sections[0].body = '   \n  '; // whitespace only counts as empty
    document.sections.push({ key: 'custom:7f3a9c21', hidden: false, title: '補充', body: '' });

    const rendered = buildRenderedRules({ document, auto: deriveAutoBlocks(source), title: 't', updatedAt: null });

    expect(rendered.chapters.map((chapter) => [chapter.key, chapter.no])).toEqual([
      ['organizers', '一'],
      ['venue', '二'],
      ['custom:7f3a9c21', '三'],
    ]);
  });

  it('puts auto lines before the body', () => {
    const rendered = buildRenderedRules({
      document: createDefaultRulesDocument(),
      auto: deriveAutoBlocks(source),
      title: 't',
      updatedAt: null,
    });
    expect(rendered.chapters.find((chapter) => chapter.key === 'organizers')?.autoLines).toEqual(['主辦單位：A 協會']);
    expect(rendered.chapters.find((chapter) => chapter.key === 'venue')?.autoLines).toEqual(['台北滾球場']);
  });

  it('gives the awards chapter table rows and keeps organizer-only lines apart', () => {
    const awardRule = [{ minTeams: 3, places: 1 }, { minTeams: 6, places: 2 }];
    const withTeams: RulesSourceInput = {
      ...source,
      awardRule,
      divisions: [
        { order: 1, name: '公開組', teamCap: null, playFormat: null, playFormatCustom: null, targetDistance: null, days: [], stages: [], teamCount: 8 },
      ],
    };
    const rendered = buildRenderedRules({
      document: createDefaultRulesDocument(),
      auto: deriveAutoBlocks(withTeams),
      title: 't',
      updatedAt: null,
      awardRule,
    });
    const awards = rendered.chapters.find((chapter) => chapter.key === 'awards');

    expect(awards?.awardRows).toEqual([
      { teams: '3–5 隊', places: '取 1 名' },
      { teams: '6 隊以上', places: '取 2 名' },
    ]);
    expect(awards?.organizerLines).toEqual(['公開組：本組 8 隊，取前 2 名']);
    // Without the rule there is nothing extra on any chapter.
    const plain = buildRenderedRules({ document: createDefaultRulesDocument(), auto: deriveAutoBlocks(source), title: 't', updatedAt: null });
    expect(plain.chapters.every((chapter) => chapter.awardRows === undefined && chapter.organizerLines === undefined)).toBe(true);
  });
});

describe('tocMarker (#93 W2)', () => {
  it('marks empty built-in chapters with a neutral 「—」 instead of 「附」, and keeps 附 for appendices', () => {
    const document = createDefaultRulesDocument();
    document.sections[0].body = '推廣滾球';
    document.sections[1].hidden = true;
    document.sections.push({ key: 'custom:7f3a9c21', hidden: false, title: '附件：同意書', body: '' });
    const auto = deriveAutoBlocks(source);
    const numbers = new Map(numberSections(document, (section) => isEmptyBuiltinChapter(section, auto)).map((entry) => [entry.key, entry]));
    const marker = (key: string) => {
      const section = document.sections.find((entry) => entry.key === key)!;
      return tocMarker(section, auto, numbers.get(key));
    };

    expect(marker('purpose')).toEqual({ text: '一', note: null });
    expect(marker('organizers')).toEqual({ text: '—', note: null });
    expect(marker('venue')).toEqual({ text: '二', note: null });
    expect(marker('supplementary')).toEqual({ text: '—', note: '不顯示' });
    expect(marker('custom:7f3a9c21')).toEqual({ text: '附', note: null });
    expect(document.sections.filter((section) => marker(section.key).text === '附').map((section) => section.key))
      .toEqual(['custom:7f3a9c21']);
  });
});
