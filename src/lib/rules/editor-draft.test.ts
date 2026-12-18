import { describe, expect, it } from 'vitest';

import {
  addCustomSection,
  canAddSection,
  draftFingerprint,
  draftPlainText,
  dropTargetIndex,
  hasCustomTitle,
  isOverTotalLimit,
  keyboardMoveTarget,
  moveAnnouncement,
  moveItem,
  moveSection,
  prepareDocumentForSave,
  removeSection,
  restoreDefaultTitle,
  setSectionBody,
  setSectionHidden,
  setSectionTitle,
} from './editor-draft';
import { RULES_LIMITS, RULES_SECTION_KEYS, createDefaultRulesDocument, normalizeRulesDocument, toStoredRules } from './model';

describe('moveItem', () => {
  it('moves forward and backward', () => {
    expect(moveItem(['a', 'b', 'c', 'd'], 0, 2)).toEqual(['b', 'c', 'a', 'd']);
    expect(moveItem(['a', 'b', 'c', 'd'], 3, 0)).toEqual(['d', 'a', 'b', 'c']);
  });

  it('returns an unchanged copy for out-of-range or same index', () => {
    const list = ['a', 'b'];
    expect(moveItem(list, 0, 0)).toEqual(list);
    expect(moveItem(list, -1, 1)).toEqual(list);
    expect(moveItem(list, 0, 2)).toEqual(list);
    expect(moveItem(list, 0, 1)).not.toBe(list);
    expect(list).toEqual(['a', 'b']);
  });
});

describe('keyboardMoveTarget', () => {
  it.each([
    ['ArrowUp', 3, 2],
    ['ArrowDown', 3, 4],
    ['Home', 3, 0],
    ['End', 3, 13],
  ])('%s from %i → %i', (key, index, target) => {
    expect(keyboardMoveTarget(key, index, 14)).toBe(target);
  });

  it.each([
    ['ArrowUp', 0],
    ['Home', 0],
    ['ArrowDown', 13],
    ['End', 13],
    ['ArrowLeft', 5],
    ['Enter', 5],
  ])('%s at %i does not move', (key, index) => {
    expect(keyboardMoveTarget(key, index, 14)).toBeNull();
  });
});

describe('dropTargetIndex', () => {
  it('drops onto the row under the pointer', () => {
    expect(dropTargetIndex(0, 3, 5)).toBe(3);
    expect(dropTargetIndex(4, 1, 5)).toBe(1);
  });

  it('ignores the same row and rows outside the list', () => {
    expect(dropTargetIndex(2, 2, 5)).toBeNull();
    expect(dropTargetIndex(2, -1, 5)).toBeNull();
    expect(dropTargetIndex(-1, 2, 5)).toBeNull();
    expect(dropTargetIndex(0, 5, 5)).toBeNull();
  });
});

describe('section edits', () => {
  it('moves a section by key and announces its new place', () => {
    const moved = moveSection(createDefaultRulesDocument(), 'purpose', 2);
    expect(moved.sections.map((section) => section.key).slice(0, 3)).toEqual(['organizers', 'coHosts', 'purpose']);
    expect(moveAnnouncement(moved, 'purpose')).toBe('目的 移到第 3 章');
  });

  it('hides, titles, restores and writes without touching the input', () => {
    const base = createDefaultRulesDocument();
    const edited = setSectionBody(setSectionTitle(setSectionHidden(base, 'venue', true), 'venue', '比賽場地'), 'venue', '文字');
    const venue = edited.sections.find((section) => section.key === 'venue');

    expect(venue).toEqual({ key: 'venue', hidden: true, title: '比賽場地', body: '文字' });
    expect(hasCustomTitle(venue!)).toBe(true);
    expect(base.sections.find((section) => section.key === 'venue')).toEqual({ key: 'venue', hidden: false, body: '' });
    expect(restoreDefaultTitle(edited, 'venue').sections.find((section) => section.key === 'venue')).toEqual({
      key: 'venue',
      hidden: true,
      body: '文字',
    });
  });

  it('adds a custom chapter at the end and removes only custom chapters', () => {
    const added = addCustomSection(createDefaultRulesDocument(), 'custom:0a0b0c0d');
    expect(added.sections.at(-1)).toEqual({ key: 'custom:0a0b0c0d', hidden: false, title: '', body: '' });
    expect(addCustomSection(added, 'custom:0a0b0c0d')).toBe(added);
    expect(addCustomSection(added, 'bad')).toBe(added);
    expect(removeSection(added, 'custom:0a0b0c0d').sections).toHaveLength(14);
    expect(removeSection(added, 'purpose')).toBe(added);
  });

  it('stops adding at the chapter limit', () => {
    let document = createDefaultRulesDocument();
    for (let n = 0; n < 20; n += 1) document = addCustomSection(document, `custom:${(0x10000000 + n).toString(16)}`);
    expect(document.sections).toHaveLength(RULES_LIMITS.maxSections);
    expect(canAddSection(document)).toBe(false);
  });
});

describe('prepareDocumentForSave', () => {
  it('trims titles, drops blank or default built-in titles and normalizes line endings', () => {
    let document = createDefaultRulesDocument();
    document = setSectionTitle(document, 'purpose', '  ');
    document = setSectionTitle(document, 'venue', '活動地點');
    document = setSectionTitle(document, 'awards', ' 獎勵與獎品 ');
    document = setSectionBody(document, 'purpose', '一\r\n二\r三');
    document = addCustomSection(document, 'custom:12345678');
    document = setSectionTitle(document, 'custom:12345678', ' 附件：同意書 ');

    const prepared = prepareDocumentForSave(document);
    const byKey = new Map(prepared.sections.map((section) => [section.key, section]));

    expect(byKey.get('purpose')).toEqual({ key: 'purpose', hidden: false, body: '一\n二\n三' });
    expect(byKey.get('venue')).toEqual({ key: 'venue', hidden: false, body: '' });
    expect(byKey.get('awards')?.title).toBe('獎勵與獎品');
    expect(byKey.get('custom:12345678')?.title).toBe('附件：同意書');
    expect(normalizeRulesDocument(toStoredRules(prepared)).ok).toBe(true);
  });

  it('keeps a blank custom title so the server names that chapter', () => {
    const document = addCustomSection(createDefaultRulesDocument(), 'custom:12345678');
    const result = normalizeRulesDocument(toStoredRules(prepareDocumentForSave(document)));

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.pointer).toMatchObject({ key: 'custom:12345678', field: 'title' });
  });
});

describe('draft helpers', () => {
  it('fingerprints only what would be saved', () => {
    const base = createDefaultRulesDocument();
    expect(draftFingerprint(setSectionTitle(base, 'purpose', '目的'), {})).toBe(draftFingerprint(base, {}));
    expect(draftFingerprint(setSectionBody(base, 'purpose', 'x'), {})).not.toBe(draftFingerprint(base, {}));
    expect(draftFingerprint(base, { entryFee: null })).not.toBe(draftFingerprint(base, {}));
  });

  it('flags a document over the total size like SQL', () => {
    let document = createDefaultRulesDocument();
    for (const key of RULES_SECTION_KEYS) document = setSectionBody(document, key, '中'.repeat(5000));
    // 14 full chapters (≈ 210 KB) are still within 256 KiB.
    expect(isOverTotalLimit(document)).toBe(false);
    for (let n = 0; n < 4; n += 1) {
      const key = `custom:${(0x20000000 + n).toString(16)}`;
      document = setSectionBody(setSectionTitle(addCustomSection(document, key), key, `附件 ${n}`), key, '中'.repeat(5000));
    }
    expect(isOverTotalLimit(document)).toBe(true);
    expect(normalizeRulesDocument(toStoredRules(prepareDocumentForSave(document)))).toMatchObject({ ok: false, error: '規程總長已達上限。' });
    expect(isOverTotalLimit(createDefaultRulesDocument())).toBe(false);
  });

  it('turns the draft into plain text for the clipboard', () => {
    const document = setSectionHidden(setSectionBody(createDefaultRulesDocument(), 'purpose', '推廣'), 'venue', true);
    const text = draftPlainText(document);
    expect(text.startsWith('目的\n推廣\n\n主辦單位\n')).toBe(true);
    expect(text).toContain('活動地點（隱藏）');
  });
});
