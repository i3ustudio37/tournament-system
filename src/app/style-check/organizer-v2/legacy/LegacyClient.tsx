'use client';

import type { ComponentProps, ReactNode } from 'react';
import { AuthFormView } from '@/components/auth/AuthFormView';
import { MatchScoreCard } from '@/app/(app)/t/[id]/scoring/MatchScoreCard';

/** Specimens allow opening controls while keeping every form submission local. */
export function SpecimenForms({ children }: { children: ReactNode }) {
  return <div onSubmitCapture={(event) => {
    event.preventDefault();
    event.stopPropagation();
  }}>{children}</div>;
}

export function LoginSpecimen({ failed = false }: { failed?: boolean }) {
  return <AuthFormView mode="login" action={() => {}} pending={false} autoFocus={false}
    error={failed ? '無法登入。請確認電子郵件與密碼後再試一次。' : null} redirectTo="/" />;
}

export function ScoreSpecimen({ match }: { match: ComponentProps<typeof MatchScoreCard> }) {
  return <MatchScoreCard {...match} submitAction={async (previous) => previous} />;
}
