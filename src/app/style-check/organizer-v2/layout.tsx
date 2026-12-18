import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';

export default function OrganizerV2SpecimenLayout({ children }: { children: ReactNode }) {
  if (process.env.NEXT_PUBLIC_DEPLOY_ENV === 'production') notFound();
  return children;
}
