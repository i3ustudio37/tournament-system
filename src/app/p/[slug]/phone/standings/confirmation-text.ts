type Confirmation = 'reference' | 'confirmed';

export function confirmationText(confirmation: Confirmation | undefined): string | undefined {
  return confirmation === 'reference' ? '待大會確認' : confirmation === 'confirmed' ? '大會已確認' : undefined;
}

export function rankStatusWithConfirmation(status: string | undefined, confirmation: Confirmation | undefined): string {
  return [status, confirmationText(confirmation)].filter(Boolean).join(' · ');
}
