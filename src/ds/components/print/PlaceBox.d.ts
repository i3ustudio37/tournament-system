import type { HTMLAttributes, ReactElement, ReactNode } from 'react';

export interface PlaceBoxProps extends HTMLAttributes<HTMLDivElement> {
  label: ReactNode;
}

export function PlaceBox(props: PlaceBoxProps): ReactElement;
