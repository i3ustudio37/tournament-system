import type { Metadata } from 'next';
import { PosterSheet } from '@/app/(app)/t/[id]/publish/poster/PosterSheet';
import '@/app/(app)/t/[id]/publish/poster/poster.css';
import { posterPrintFixture } from './fixture';

export const metadata: Metadata = { title: 'QR 海報' };

export default async function PosterPrintSample({ searchParams }: { searchParams: Promise<{ sample?: string }> }) {
  const { sample } = await searchParams;
  return <PosterSheet {...posterPrintFixture(sample)} />;
}
