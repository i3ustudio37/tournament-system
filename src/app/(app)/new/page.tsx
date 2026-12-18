import type { Metadata } from 'next';
import { requireUser } from '@/lib/supabase/auth';

import { QuickSetupPageClient } from './QuickSetupPageClient';

export const metadata: Metadata = { title: '快速建立賽事 · 賽事資訊' };

export default async function NewTournamentPage() {
  const user = await requireUser();
  return <QuickSetupPageClient key={user.id} userId={user.id} />;
}
