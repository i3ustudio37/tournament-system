import type { Metadata } from 'next';
import {
  StageEditorSpecimenClient,
  type StageEditorSpecimenCase,
} from './StageEditorSpecimenClient';

export const metadata: Metadata = {
  title: 'S09 B 賽制編輯畫面樣本（525–528 · 530 · 475–481）',
};

const VALID_CASES = new Set<StageEditorSpecimenCase>([
  'template-empty',
  'template-filled',
  'template-menu',
  'template-expanded',
  'template-preview',
  'template-clear',
  'quick-recompute',
  '475',
  '476',
  '477',
  '478',
  '479',
  '481',
  '525',
  '526',
  '527',
  '528',
  '528-collapsed',
  '530',
  'custom',
  'unequal',
  'field-error',
  'three-stages',
  'four-stages',
  'long-names',
  'sync',
  'apply-menu',
  'apply-menu-one',
  'rr-ends',
  'ranking-help',
  'de-advanced',
  'swiss',
  'saved',
  'saving',
  'error',
  'invalid',
  'locked',
]);

function resolveCase(rawCase: string | string[] | undefined): StageEditorSpecimenCase {
  const val = Array.isArray(rawCase) ? rawCase[0] : rawCase;
  if (val && VALID_CASES.has(val as StageEditorSpecimenCase)) {
    return val as StageEditorSpecimenCase;
  }
  return '475';
}

export default async function StageEditorSpecimenPage({
  searchParams,
}: {
  searchParams: Promise<{ case?: string | string[] }>;
}) {
  const query = await searchParams;
  const activeCase = resolveCase(query.case);
  return <StageEditorSpecimenClient activeCase={activeCase} />;
}
