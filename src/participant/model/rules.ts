/**
 * 競賽規程（App 1.1.0 S6，契約 `rules`，web v1.5.0 起）。所有文字都是純文字；只有兩種
 * 東西會變成可點的連結，而且都要再檢查一次：
 *
 * - 報名連結：只接受 `https:`、沒有帳密的網址（同網頁 `safeRegistrationHref`）。
 * - 聯絡人 Email：嚴格格式（不含 `?`、`&`、`%`…）才給 `mailto:`。
 *
 * 連結只在文字「剛好等於」伺服器給的那個網址或 Email 時才標出，不從文字裡猜網址。
 */
import type { PublicRulesV1, PublicTournamentV1 } from '@contract/v1';
import { dateKey } from './format';

/** `https://host[:port][/path?query#hash]`，沒有帳密、沒有空白。 */
const HTTPS_URL = /^https:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?(?:[/?#][^\s]*)?$/;
const EMAIL = /^[A-Za-z0-9._+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;

export function safeHttpsUrl(url: unknown): string | null {
  return typeof url === 'string' && HTTPS_URL.test(url) ? url : null;
}

export function safeMailto(email: unknown): string | null {
  return typeof email === 'string' && EMAIL.test(email) ? `mailto:${email}` : null;
}

export interface TextSegment {
  text: string;
  href: string | null;
}

export interface RulesChapter {
  key: string;
  /** 「一、目的」；附件不編號。 */
  title: string;
  /** 頒獎名額表；不是頒獎章節時為 `null`。 */
  awards: { teams: string; places: string }[] | null;
  /** 每行拆成文字與連結片段。 */
  lines: TextSegment[][];
  /** 主辦方寫的文字，`\n` 換行。 */
  body: string;
}

export interface RulesView {
  updated: string | null;
  chapters: RulesChapter[];
}

/** 「3–7 隊」「8 隊以上」，同網頁頒獎名額表。 */
export function awardRows(rule: { minTeams: number; places: number }[]): { teams: string; places: string }[] {
  const sorted = [...rule].sort((a, b) => a.minTeams - b.minTeams);
  return sorted.map((row, i) => {
    const next = sorted[i + 1];
    const teams = next === undefined ? `${row.minTeams} 隊以上` : next.minTeams - 1 === row.minTeams ? `${row.minTeams} 隊` : `${row.minTeams}–${next.minTeams - 1} 隊`;
    return { teams, places: `取 ${row.places} 名` };
  });
}

/** 把一行裡剛好等於已知網址或 Email 的部分標成連結。 */
export function linkify(line: string, links: { text: string; href: string }[]): TextSegment[] {
  let segments: TextSegment[] = [{ text: line, href: null }];
  for (const link of links) {
    segments = segments.flatMap((seg) => {
      if (seg.href !== null || !seg.text.includes(link.text)) return [seg];
      const parts = seg.text.split(link.text);
      return parts.flatMap((part, i) => [
        ...(part !== '' ? [{ text: part, href: null }] : []),
        ...(i < parts.length - 1 ? [{ text: link.text, href: link.href }] : []),
      ]);
    });
  }
  return segments;
}

/** 頒獎章節：自動帶入的行數和級距數一樣、每行都是「…取 N 名」。 */
function isAwardChapter(lines: string[], rule: PublicRulesV1['awardRule']): boolean {
  return Array.isArray(rule) && rule.length > 0 && lines.length === rule.length && lines.every((l) => /取 \d+ 名$/.test(l));
}

export function buildRules(snapshot: Pick<PublicTournamentV1, 'rules' | 'timeZone'>): RulesView | null {
  const rules = snapshot.rules;
  if (!rules || !Array.isArray(rules.chapters)) return null;
  const links: { text: string; href: string }[] = [];
  const url = safeHttpsUrl(rules.registration?.url);
  if (url) links.push({ text: url, href: url });
  for (const contact of rules.registration?.contacts ?? []) {
    const href = safeMailto(contact.email);
    if (href && contact.email) links.push({ text: contact.email, href });
  }
  const day = typeof rules.updatedAt === 'string' ? dateKey(rules.updatedAt, snapshot.timeZone) : null;
  const updated = day ? day.replace(/^(\d{4})-0?(\d+)-0?(\d+)$/, '$1 年 $2 月 $3 日') : null;
  return {
    updated,
    chapters: rules.chapters.map((chapter, i) => {
      const autoLines = Array.isArray(chapter.autoLines) ? chapter.autoLines.filter((l) => typeof l === 'string') : [];
      const award = isAwardChapter(autoLines, rules.awardRule);
      return {
        key: `${i}:${chapter.no ?? 'x'}`,
        title: chapter.no ? `${chapter.no}、${chapter.title}` : chapter.title,
        awards: award ? awardRows(rules.awardRule!) : null,
        lines: award ? [] : autoLines.map((line) => linkify(line, links)),
        body: typeof chapter.body === 'string' ? chapter.body : '',
      };
    }),
  };
}

/** 「列印／PDF」：用系統瀏覽器開網頁版規程頁。 */
export function rulesPrintUrl(siteUrl: string, code: string): string {
  return `${siteUrl}/p/${encodeURIComponent(code)}/rules`;
}
