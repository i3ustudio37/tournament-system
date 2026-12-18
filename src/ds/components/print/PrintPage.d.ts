import type { HTMLAttributes, ReactElement, ReactNode } from 'react';

export interface PrintPageProps extends HTMLAttributes<HTMLElement> {
  eventName: string;
  documentName: string;
  detail?: ReactNode;
  range?: string;
  repeatEventName?: boolean;
}

export function PrintPage(props: PrintPageProps): ReactElement;
