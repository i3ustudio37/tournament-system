import { notFound } from 'next/navigation';
import { deployment } from '@/lib/deployment';
import type { ReactNode } from 'react';
import { OrganizerDeviceGate } from '@/components/OrganizerDeviceGate';

export default function SpecimenLayout({ children }: { children: ReactNode }) {
  if (!deployment.styleCheck) notFound();
  return <OrganizerDeviceGate>{children}</OrganizerDeviceGate>;
}
