import type { Metadata } from 'next';
import {
  StageCrossApplySpecimenClient,
  type StageCrossApplySpecimenCase,
} from './StageCrossApplySpecimenClient';

export const metadata: Metadata = {
  title: 'S09 C 跨組套用樣本（474 · 494）',
};

const VALID_CASES = new Set<StageCrossApplySpecimenCase>([
  'menu-divisions',
  'menu-many-divisions',
  'confirm-sheet',
  'conflict',
  'invalid',
  'locked',
  'error',
  'empty-target',
]);

function resolveCase(rawCase: string | string[] | undefined): StageCrossApplySpecimenCase {
  const val = Array.isArray(rawCase) ? rawCase[0] : rawCase;
  if (val && VALID_CASES.has(val as StageCrossApplySpecimenCase)) {
    return val as StageCrossApplySpecimenCase;
  }
  return 'menu-divisions';
}

export default async function StageCrossApplySpecimenPage({
  searchParams,
}: {
  searchParams: Promise<{ case?: string | string[] }>;
}) {
  const query = await searchParams;
  return <StageCrossApplySpecimenClient activeCase={resolveCase(query.case)} />;
}
