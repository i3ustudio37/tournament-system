/**
 * 規程編輯頁的草稿操作（#14 計畫 §4.1、§4.2）：排序、隱藏、標題、文字、自訂章節。
 *
 * Pure。所有變更只改本頁草稿，按「儲存」才經 `saveRules` 寫入。每個函式都回傳新物件，
 * 不改傳入的文件。
 */

import { trimPublicText } from '@/lib/text/public-text';

import {
  DEFAULT_SECTION_TITLES,
  RULES_LIMITS,
  effectiveTitle,
  isBuiltinKey,
  isCustomKey,
  jsonbText,
  toStoredRules,
  type RulesDocument,
  type RulesSection,
} from './model';
import type { CopiedRulesFields } from './records';

/** `list` with the item at `from` moved to `to`; the same order (copied) when either index is out of range. */
export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  const result = [...list];

  if (from < 0 || from >= list.length || to < 0 || to >= list.length || from === to) return result;

  const [item] = result.splice(from, 1);

  result.splice(to, 0, item);

  return result;
}

/**
 * The index a keyboard key moves a chapter to: ↑/↓ one place, Home/End to the
 * ends. `null` when the key is not a move key or the chapter would not move.
 */
export function keyboardMoveTarget(key: string, index: number, count: number): number | null {
  let target: number;

  switch (key) {
    case 'ArrowUp':
      target = index - 1;
      break;
    case 'ArrowDown':
      target = index + 1;
      break;
    case 'Home':
      target = 0;
      break;
    case 'End':
      target = count - 1;
      break;
    default:
      return null;
  }

  return target < 0 || target >= count || target === index ? null : target;
}

/** Where a dragged chapter lands when dropped on the chapter at `over`; `null` = no move. */
export function dropTargetIndex(from: number, over: number, count: number): number | null {
  if (from < 0 || over < 0 || from >= count || over >= count || from === over) return null;

  return over;
}

function mapSection(document: RulesDocument, key: string, update: (section: RulesSection) => RulesSection): RulesDocument {
  return { version: 1, sections: document.sections.map((section) => (section.key === key ? update(section) : section)) };
}

export function moveSection(document: RulesDocument, key: string, to: number): RulesDocument {
  const from = document.sections.findIndex((section) => section.key === key);

  return { version: 1, sections: moveItem(document.sections, from, to) };
}

export function setSectionHidden(document: RulesDocument, key: string, hidden: boolean): RulesDocument {
  return mapSection(document, key, (section) => ({ ...section, hidden }));
}

export function setSectionTitle(document: RulesDocument, key: string, title: string): RulesDocument {
  return mapSection(document, key, (section) => ({ ...section, title }));
}

/** Built-in chapters only: drop the custom title so the default shows. */
export function restoreDefaultTitle(document: RulesDocument, key: string): RulesDocument {
  if (!isBuiltinKey(key)) return document;

  return mapSection(document, key, (section) => ({ key: section.key, hidden: section.hidden, body: section.body }));
}

export function setSectionBody(document: RulesDocument, key: string, body: string): RulesDocument {
  return mapSection(document, key, (section) => ({ ...section, body }));
}

export function canAddSection(document: RulesDocument): boolean {
  return document.sections.length < RULES_LIMITS.maxSections;
}

/** Appends an empty, visible custom chapter (the caller then focuses its title). */
export function addCustomSection(document: RulesDocument, key: string): RulesDocument {
  if (!isCustomKey(key) || !canAddSection(document) || document.sections.some((section) => section.key === key)) {
    return document;
  }

  return { version: 1, sections: [...document.sections, { key, hidden: false, title: '', body: '' }] };
}

/** Custom chapters only; built-in chapters can be hidden but not removed. */
export function removeSection(document: RulesDocument, key: string): RulesDocument {
  if (!isCustomKey(key)) return document;

  return { version: 1, sections: document.sections.filter((section) => section.key !== key) };
}

/** Whether a built-in chapter shows a title other than its default. */
export function hasCustomTitle(section: RulesSection): boolean {
  return isBuiltinKey(section.key) && section.title !== undefined && section.title !== DEFAULT_SECTION_TITLES[section.key];
}

/**
 * The document as it is sent: titles trimmed, a blank or default built-in
 * title dropped (= default), line endings `\n`. Validation still runs on the
 * server; a blank custom title stays blank so the server names that chapter.
 */
export function prepareDocumentForSave(document: RulesDocument): RulesDocument {
  return {
    version: 1,
    sections: document.sections.map((section) => {
      const body = section.body.replace(/\r\n?/g, '\n');
      const title = section.title === undefined ? undefined : trimPublicText(section.title);
      const keepTitle =
        title !== undefined &&
        !(isBuiltinKey(section.key) && (title === '' || title === DEFAULT_SECTION_TITLES[section.key]));

      return { key: section.key, hidden: section.hidden, ...(keepTitle ? { title } : {}), body };
    }),
  };
}

/** UTF-8 size of what would be stored, measured like SQL's `octet_length(sections::text)`. */
export function rulesDocumentBytes(document: RulesDocument): number {
  return new TextEncoder().encode(jsonbText(toStoredRules(prepareDocumentForSave(document)))).length;
}

export function isOverTotalLimit(document: RulesDocument): boolean {
  return rulesDocumentBytes(document) > RULES_LIMITS.maxTotalBytes;
}

/** Equal for two drafts that would save the same thing; drives 「尚未儲存」. */
export function draftFingerprint(document: RulesDocument, copiedFields: CopiedRulesFields): string {
  return JSON.stringify([toStoredRules(prepareDocumentForSave(document)), Object.keys(copiedFields).sort(), copiedFields]);
}

/** Plain text of every chapter (hidden ones marked), for the clipboard when a save conflicts. */
export function draftPlainText(document: RulesDocument): string {
  return document.sections
    .map((section) => {
      const title = effectiveTitle(section).trim() || '（未命名章節）';

      return `${title}${section.hidden ? '（隱藏）' : ''}\n${section.body}`;
    })
    .join('\n\n');
}

/** 「目的 移到第 3 章」 for the live region. */
export function moveAnnouncement(document: RulesDocument, key: string): string {
  const index = document.sections.findIndex((section) => section.key === key);
  const section = document.sections[index];

  if (section === undefined) return '';

  const title = effectiveTitle(section).trim() || (isBuiltinKey(section.key) ? DEFAULT_SECTION_TITLES[section.key] : '未命名章節');

  return `${title} 移到第 ${index + 1} 章`;
}
