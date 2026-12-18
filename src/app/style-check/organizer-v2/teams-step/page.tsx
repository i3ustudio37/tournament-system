import type { Metadata } from 'next';
import {
  TeamsStepSpecimenClient,
  type TeamsStepSpecimenCase,
} from './TeamsStepSpecimenClient';

export const metadata: Metadata = {
  title: 'S07 隊伍步驟樣本（450、450c、451、457、unreadable）',
};

function resolveCase(rawCase: string | string[] | undefined): TeamsStepSpecimenCase {
  const value = Array.isArray(rawCase) ? rawCase[0] : rawCase;
  if (
    value === '450c'
    || value === '451'
    || value === '457'
    || value === 'unreadable'
    || value === 'extreme'
  ) {
    return value;
  }
  return '450';
}

export default async function TeamsStepSpecimenPage({
  searchParams,
}: {
  searchParams: Promise<{ case?: string | string[] }>;
}) {
  const query = await searchParams;
  const activeCase = resolveCase(query.case);
  return <TeamsStepSpecimenClient activeCase={activeCase} />;
}
