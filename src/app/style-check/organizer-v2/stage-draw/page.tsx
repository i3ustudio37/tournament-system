import type { Metadata } from 'next';
import {
  StageDrawSpecimenClient,
  type StageDrawSpecimenCase,
} from './StageDrawSpecimenClient';

export const metadata: Metadata = {
  title: 'S09 C 抽籤區樣本（452 · 480 · 525–528）',
};

const VALID_CASES = new Set<StageDrawSpecimenCase>([
  'drawn',
  'drawn-single',
  'undrawn',
  'undrawn-confirmed',
  'stale',
  'all-no-draw',
  'swiss',
]);

function resolveCase(rawCase: string | string[] | undefined): StageDrawSpecimenCase {
  const val = Array.isArray(rawCase) ? rawCase[0] : rawCase;
  if (val && VALID_CASES.has(val as StageDrawSpecimenCase)) {
    return val as StageDrawSpecimenCase;
  }
  return 'drawn';
}

export default async function StageDrawSpecimenPage({
  searchParams,
}: {
  searchParams: Promise<{ case?: string | string[] }>;
}) {
  const query = await searchParams;
  return <StageDrawSpecimenClient activeCase={resolveCase(query.case)} />;
}
