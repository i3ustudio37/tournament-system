import { describe, expect, it } from 'vitest';

import { publishedSettingsPolicy, type PublishedSettingsPage } from './published-settings';

const pages: readonly PublishedSettingsPage[] = [
  'resources',
  'allocation',
  'teams',
  'stages',
  'generate',
];

describe('publishedSettingsPolicy', () => {
  it('keeps every settings control available before publication', () => {
    for (const page of pages) {
      expect(publishedSettingsPolicy(page, false)).toEqual({
        addDisabled: false,
        deleteDisabled: false,
        importDisabled: false,
        reorderDisabled: false,
        seedDisabled: false,
        structureFieldsDisabled: false,
        generateDisabled: false,
        textFieldsDisabled: false,
        rulesFieldsDisabled: false,
      });
    }
  });

  it.each([
    ['resources', { addDisabled: true, deleteDisabled: true, structureFieldsDisabled: true }],
    ['allocation', { addDisabled: true, deleteDisabled: true, reorderDisabled: true, structureFieldsDisabled: true }],
    ['teams', { addDisabled: true, deleteDisabled: true, importDisabled: true, reorderDisabled: true, seedDisabled: true, structureFieldsDisabled: true }],
    ['stages', { addDisabled: true, deleteDisabled: true, reorderDisabled: true, structureFieldsDisabled: true }],
    ['generate', { generateDisabled: true }],
  ] satisfies readonly [PublishedSettingsPage, Partial<ReturnType<typeof publishedSettingsPolicy>>][]) (
    'disables structural controls for the published %s page while leaving text fields editable',
    (page, expectedDisabled) => {
      const policy = publishedSettingsPolicy(page, true);
      for (const [key, value] of Object.entries(expectedDisabled)) {
        expect(policy[key as keyof typeof policy]).toBe(value);
      }
      expect(policy.textFieldsDisabled).toBe(false);
      expect(policy.rulesFieldsDisabled).toBe(false);
    },
  );

  it('keeps the rules fields editable on every published page (#14 §8)', () => {
    for (const page of pages) {
      expect(publishedSettingsPolicy(page, true).rulesFieldsDisabled).toBe(false);
    }
  });
});
