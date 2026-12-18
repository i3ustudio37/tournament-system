import type { Metadata } from 'next';
import { TiebreakOrderSpecimen } from './TiebreakOrderSpecimen';

export const metadata: Metadata = { title: '比序設定' };

export default async function TiebreakOrderSpecimenPage({ searchParams }: {
  searchParams: Promise<{ case?: string }>;
}) {
  const { case: board } = await searchParams;
  return <TiebreakOrderSpecimen key={board} board={board} />;
}
