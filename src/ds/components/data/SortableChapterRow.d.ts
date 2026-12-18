import React from 'react';

export interface SortableChapterRowProps extends Omit<React.LiHTMLAttributes<HTMLLIElement>, 'title' | 'onSelect'> {
  title: React.ReactNode;
  note?: React.ReactNode;
  selected?: boolean;
  hidden?: boolean;
  dragging?: boolean;
  insertPosition?: 'before' | 'after' | null;
  onSelect?: () => void;
  onToggleHidden?: () => void;
  handleProps?: React.ButtonHTMLAttributes<HTMLButtonElement> & Record<string, unknown>;
  eyeLabel?: string;
  disabled?: boolean;
  variant?: 'chapter' | 'tiebreak';
  locked?: boolean;
  number?: number;
  description?: string;
}

export function SortableChapterRow(props: SortableChapterRowProps): React.ReactElement;
