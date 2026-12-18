import type { Metadata } from 'next';
import { isSettingsSubStepKey } from '@/lib/settings-steps';
import { SettingsSpecimenClient, type SettingsSpecimenCase } from './SettingsSpecimenClient';

export const metadata: Metadata = {
  title: 'S04 賽事設定樣本（465–467）',
};

function resolveCase(rawCase: string | string[] | undefined): SettingsSpecimenCase {
  const value = Array.isArray(rawCase) ? rawCase[0] : rawCase;
  if (value === '466' || value === '467') return value;
  return '465';
}

export default async function SettingsSpecimenPage({
  searchParams,
}: {
  searchParams: Promise<{ case?: string | string[]; sub?: string | string[] }>;
}) {
  const query = await searchParams;
  const activeCase = resolveCase(query.case);
  const rawSub = Array.isArray(query.sub) ? query.sub[0] : query.sub;
  const subOverride = isSettingsSubStepKey(rawSub) ? rawSub : null;

  return <SettingsSpecimenClient activeCase={activeCase} subOverride={subOverride} />;
}
