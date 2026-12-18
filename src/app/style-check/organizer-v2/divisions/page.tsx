import type { Metadata } from 'next';
import { DivisionsSpecimenClient, type DivisionsSpecimenCase } from './DivisionsSpecimenClient';

export const metadata: Metadata = {
  title: 'S06 組別步驟樣本（468、469、472、473）',
};

function resolveCase(rawCase: string | string[] | undefined): DivisionsSpecimenCase {
  const value = Array.isArray(rawCase) ? rawCase[0] : rawCase;
  if (value === '469' || value === '472' || value === '473') return value;
  return '468';
}

export default async function DivisionsSpecimenPage({
  searchParams,
}: {
  searchParams: Promise<{ case?: string | string[] }>;
}) {
  const query = await searchParams;
  const activeCase = resolveCase(query.case);
  return <DivisionsSpecimenClient activeCase={activeCase} />;
}
