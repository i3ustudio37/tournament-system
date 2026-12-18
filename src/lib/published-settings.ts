export type PublishedSettingsPage = 'resources' | 'allocation' | 'teams' | 'stages' | 'generate';

export interface PublishedSettingsPolicy {
  addDisabled: boolean;
  deleteDisabled: boolean;
  importDisabled: boolean;
  reorderDisabled: boolean;
  seedDisabled: boolean;
  structureFieldsDisabled: boolean;
  generateDisabled: boolean;
  textFieldsDisabled: false;
  /**
   * 規程資訊（組別的隊數上限、比賽型式、目標球距離；賽事的報名與頒獎）：說明
   * 文字，不影響賽程、排名或晉級，發布後仍可改（#14 計畫 §8）。
   */
  rulesFieldsDisabled: false;
}

/** UI affordances for settings that become immutable after publication. */
export function publishedSettingsPolicy(
  page: PublishedSettingsPage,
  isPublished: boolean,
): PublishedSettingsPolicy {
  return {
    addDisabled: isPublished && page !== 'generate',
    deleteDisabled: isPublished && page !== 'generate',
    importDisabled: isPublished && page === 'teams',
    reorderDisabled: isPublished && ['allocation', 'teams', 'stages'].includes(page),
    seedDisabled: isPublished && page === 'teams',
    structureFieldsDisabled: isPublished && page !== 'generate',
    generateDisabled: isPublished && page === 'generate',
    textFieldsDisabled: false,
    rulesFieldsDisabled: false,
  };
}
