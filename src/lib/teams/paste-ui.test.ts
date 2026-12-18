import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { PastePreview } from '@/app/(app)/t/[id]/teams/PastePreview';
import { parsePastedTeams, validatePastedTeams } from './paste';

function render(text: string, existing: string[] = []): string {
  const parsed = parsePastedTeams(text);
  if (!parsed.ok) throw new Error(parsed.error);
  const preview = validatePastedTeams(parsed.value, '男子雙人', existing);
  return renderToStaticMarkup(createElement(PastePreview, { preview, divisionName: '男子雙人' }));
}

const SAMPLE = [
  '單位,隊伍名稱,領隊,管理,教練,隊員1,隊員2,隊員3,隊員4,種子序',
  '雲羽滾球促進協會,星谷 A,風虹君,風海君,海藍君,風松君,海葉君,風竹君,,1',
  '雲羽滾球促進協會,星谷 B,,,,海冬君,海虹君',
].join('\n');

describe('paste preview presentation', () => {
  it('prints the eight column headings in order, inside a focusable scroll region with a caption', () => {
    const html = render(SAMPLE);
    const headings = [...html.matchAll(/<th scope="col">([^<]*)<\/th>/g)].map((match) => match[1]);

    expect(headings).toEqual(['行', '單位', '隊伍名稱', '領隊', '管理', '教練', '隊員', '種子']);
    expect(html).toContain('role="region"');
    expect(html).toContain('tabindex="0"');
    expect(html).toContain('aria-label=');
    expect(html).toContain('<caption');
  });

  it('says what it understood: separator, header line and how many teams can go in', () => {
    const html = render(SAMPLE);

    expect(html).toContain('已判斷：逗號分隔');
    expect(html).toContain('第 1 行是標題列，不會匯入');
    expect(html).toContain('2 隊可匯入');
    expect(html).toContain('role="status"');
    expect(html).not.toContain('行有錯誤');
  });

  it('names the other separators and the missing header', () => {
    expect(render('北區\t甲隊')).toContain('已判斷：TAB 分隔');
    expect(render('北區\t甲隊')).toContain('沒有標題列，依固定順序對應');
    expect(render('北區\t甲隊\n北區,乙隊')).toContain('已判斷：逗號與 TAB 混合');
  });

  it('shows members joined with the enumeration comma and a dash for blanks', () => {
    const html = render(SAMPLE);

    expect(html).toContain('風松君、海葉君、風竹君');
    expect(html).toContain('海冬君、海虹君');
    expect(html).toContain('<td>—</td>');
    expect(html).toContain('<td>1</td>');
  });

  it('puts each row\'s problems in one full-width line below it, and counts the bad lines', () => {
    const html = render('北區,重複隊\n北區,重複隊\n"北區,壞行');

    // React writes the attribute as colSpan; HTML reads it case-insensitively.
    expect(html.match(/colspan="8"/gi)).toHaveLength(3);
    expect(html).toContain('3 行有錯誤');
    expect(html).toContain('引號沒有關閉');
    expect(html).toContain('0 隊無誤，修正錯誤後才能匯入');
    expect(html).not.toContain('隊可匯入');
  });

  it('keeps the success count out of green while any line has an error', () => {
    const html = render('北區,甲隊\n"北區,壞行');

    expect(html).toContain('1 隊無誤，修正錯誤後才能匯入');
    expect(html).not.toContain('chipSuccess');
    expect(render('北區,甲隊')).toMatch(/chipSuccess[^>]*>1 隊可匯入/);
  });

  it('shows an unreadable line as it was pasted instead of dashes', () => {
    const html = render('北區,甲隊\n"北區,壞行');

    expect(html).toMatch(/<td colSpan="7" class="[^"]*rawLine[^"]*">&quot;北區,壞行<\/td>/i);
  });

  it('explains a line skipped because only unrecognised columns have data', () => {
    const html = render('單位,隊伍名稱,備註\n北區,甲隊,\n,,只有備註');

    expect(html).toContain('這一行只有未辨識的欄位有資料，不會匯入。');
    expect(html).toContain('1 隊可匯入');
  });

  it('adds no extra line under a row without problems', () => {
    expect(render('北區,甲隊')).not.toMatch(/colspan/i);
  });

  it('lists unrecognised columns and the ignored division column', () => {
    const html = render('組別,隊伍名稱,備註\n女子組,甲隊,x');

    expect(html).toContain('未辨識的欄位：備註（不會匯入）');
    expect(html).toContain('「組別」欄不會匯入，所有隊伍都會加到「男子雙人」。');
  });

  it('explains how to paste only team names when every line has one column', () => {
    const html = render('台北磐石\n高雄海風');

    expect(html).toContain('已判斷：每行只有一欄');
    expect(html).toContain('依固定順序當成「單位」');
    expect(html).toContain(',台北磐石');
    expect(render(SAMPLE)).not.toContain('依固定順序當成「單位」');
  });
});
