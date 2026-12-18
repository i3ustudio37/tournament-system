import type { Metadata } from 'next';
import {
  StageTemplatesSpecimenClient,
  type StageTemplatesSpecimenCase,
} from './StageTemplatesSpecimenClient';

export const metadata: Metadata = {
  title: 'S08 賽制範本樣本（474 上半）',
};

function resolveCase(rawN: string | string[] | undefined): {
  activeCase: StageTemplatesSpecimenCase;
  rosterCount: number | null;
} {
  const value = Array.isArray(rawN) ? rawN[0] : rawN;
  if (value === undefined) return { activeCase: '12', rosterCount: 12 };
  const trimmed = value.trim();
  if (trimmed === '' || trimmed === 'unknown') {
    return { activeCase: 'unknown', rosterCount: null };
  }
  if (trimmed === '32') return { activeCase: '32', rosterCount: 32 };
  if (trimmed === '14') return { activeCase: '14', rosterCount: 14 };
  if (trimmed === '12') return { activeCase: '12', rosterCount: 12 };
  const parsed = Number(trimmed);
  if (Number.isSafeInteger(parsed) && parsed >= 0) {
    return { activeCase: 'custom', rosterCount: parsed };
  }
  return { activeCase: '12', rosterCount: 12 };
}

export default async function StageTemplatesSpecimenPage({
  searchParams,
}: {
  searchParams: Promise<{ n?: string | string[] }>;
}) {
  const query = await searchParams;
  const { activeCase, rosterCount } = resolveCase(query.n);
  return (
    <StageTemplatesSpecimenClient
      activeCase={activeCase}
      rosterCount={rosterCount}
    />
  );
}
