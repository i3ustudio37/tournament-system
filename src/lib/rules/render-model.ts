/**
 * 規程的呈現模型（#14）：文件＋自動帶入 → 編輯頁預覽、PDF、公開頁與契約共用的章節清單。
 *
 * 隱藏的章節不進來（連同它的帶入資料）；沒有內容的內建章節也不進來、編號接續。
 * 自訂章節沒有帶入區塊。
 */

import { describeAwardRuleRows, type AwardTier } from './awards';
import type { AutoBlocks } from './derive';
import { isBuiltinKey, numberSections, type RulesDocument, type RulesSection } from './model';

/**
 * A built-in chapter with no organizer text and no system data is left out of
 * the printed and public rules, and the numbering closes up (user decision
 * 2026-10-08). Custom chapters always show: the organizer added them on purpose.
 */
export function isEmptyBuiltinChapter(section: RulesSection, auto: AutoBlocks): boolean {
  if (!isBuiltinKey(section.key)) return false;
  if (section.body.trim() !== '') return false;
  return (auto[section.key]?.lines.length ?? 0) === 0;
}

/**
 * The editor's chapter-list marker (#93 W2). Hidden chapters and empty built-in
 * chapters are both left out of the rules, so they share the neutral 「—」
 * instead of borrowing the appendix marker; `note` says why an empty one is left out. Only a chapter the
 * numbering actually calls an appendix shows 「附」.
 */
export function tocMarker(
  section: RulesSection,
  auto: AutoBlocks,
  numbered: { no: string | null } | undefined,
): { text: string; note: string | null } {
  if (section.hidden) return { text: '—', note: null }; // already struck through
  if (isEmptyBuiltinChapter(section, auto)) return { text: '—', note: '不顯示' };
  return { text: numbered?.no ?? '附', note: null };
}

export interface RenderedChapter {
  /** Anchor key; the public contract (B6) does not expose it. */
  key: string;
  /** 一、二… ; null for appendix chapters. */
  no: string | null;
  title: string;
  autoLines: string[];
  body: string;
  /** Starts on a new page when printed. */
  appendix: boolean;
  /**
   * Awards chapter only: the rule as table rows. When present, the first
   * `awardRows.length` entries of `autoLines` are the same rule in prose.
   */
  awardRows?: { teams: string; places: string }[];
  /** Awards chapter only: organizer-only lines (「本組 8 隊，取前 2 名」); never shown on the public side. */
  organizerLines?: string[];
}

export interface RenderedRules {
  title: string;
  updatedAt: string | null;
  chapters: RenderedChapter[];
}

export function buildRenderedRules(input: {
  document: RulesDocument;
  auto: AutoBlocks;
  title: string;
  updatedAt: string | null;
  /** The saved award rule; adds the table rows to the awards chapter. */
  awardRule?: readonly AwardTier[] | null;
}): RenderedRules {
  const awardRows = describeAwardRuleRows(input.awardRule ?? null);
  return {
    title: input.title,
    updatedAt: input.updatedAt,
    chapters: numberSections(input.document, (section) => isEmptyBuiltinChapter(section, input.auto)).map(({ section, key, title, no, appendix }) => {
      const autoLines = isBuiltinKey(key) ? [...(input.auto[key]?.lines ?? [])] : [];
      const chapter: RenderedChapter = { key, no, title, autoLines, body: section.body, appendix };

      if (key === 'awards' && awardRows.length > 0) {
        chapter.awardRows = awardRows;
        chapter.organizerLines = autoLines.slice(awardRows.length);
      }

      return chapter;
    }),
  };
}
