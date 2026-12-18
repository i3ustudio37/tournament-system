import type { Metadata } from 'next';
import { RulesPrintView } from '@/app/(app)/t/[id]/rules/print/RulesPrintView';
import { rulesPrintFixture } from './fixture';

export const metadata: Metadata = { title: '競賽規程' };

export default async function RulesPrintSample({ searchParams }: { searchParams: Promise<{ sample?: string }> }) {
  const { sample } = await searchParams;
  const selected = sample === 'long' || sample === 'unbroken' || sample === 'tall-row' ? sample : 'standard';
  const rules = rulesPrintFixture(selected);
  return <RulesPrintView tournamentId="sample" name="競賽規程" rendered={rules} draft={false} />;
}
