import type { ReactNode } from 'react';
import { OrganizerDeviceGate } from '@/components/OrganizerDeviceGate';

export default function BoardLayout({ children }: { children: ReactNode }) {
  return <OrganizerDeviceGate minWidth={744}>{children}</OrganizerDeviceGate>;
}
