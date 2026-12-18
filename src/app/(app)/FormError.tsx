'use client';

import { Callout } from '@/components/Callout';

export function FormError({ message }: { message: string | null }) {
  if (message === null) return null;
  return <Callout tone="danger" title="操作未完成" body={message} />;
}
