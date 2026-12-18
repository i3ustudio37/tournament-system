import type { ReactElement, ReactNode, TableHTMLAttributes } from 'react';

export interface PrintTableProps extends TableHTMLAttributes<HTMLTableElement> {
  heading?: ReactNode;
  /** One or more tr elements. Supply the same header on continuation pages. */
  header?: ReactNode;
  /** Table sections (tbody or tfoot). Mark a separator row with data-print-separator. */
  children: ReactNode;
}

export function PrintTable(props: PrintTableProps): ReactElement;
