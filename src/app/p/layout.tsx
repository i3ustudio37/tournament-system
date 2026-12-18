import type { ReactNode } from 'react';
import { ViewerServiceWorker } from '../_viewer/ViewerServiceWorker';

export default function PublicViewerLayout({ children }: { children: ReactNode }) {
  return <><ViewerServiceWorker />{children}</>;
}
