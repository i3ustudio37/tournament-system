import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { IntroPageContent } from '@/app/p/[slug]/intro/IntroPageContent';
import { readOwnerIntro } from '@/lib/intro/owner-read';
import { requireUser } from '@/lib/supabase/auth';
import { parseTournamentId } from '@/lib/tournaments/validate';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: '落地頁預覽', robots: { index: false, follow: false } };

export default async function IntroPreview({ params }: { params: Promise<{ id: string }> }) {
  const [, { id: rawId }] = await Promise.all([requireUser(), params]);
  const id = parseTournamentId(rawId);
  if (id === null) notFound();
  const owner = await readOwnerIntro(id);
  if (owner === null) notFound();
  return <IntroPageContent intro={owner.intro} ownerId={id} />;
}
