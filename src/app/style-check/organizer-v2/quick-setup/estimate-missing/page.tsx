import { QuickSetupWizard } from '@/app/(app)/new/QuickSetupWizard';
import { INITIAL_FIELDS } from '@/lib/tournaments/quick-setup-draft';
import { DEFAULT_DAY_SLOTS } from '@/lib/tournaments/quick-setup-slots';

export default function MissingEstimateSpecimenPage() {
  return <QuickSetupWizard specimen initial={{
    ...INITIAL_FIELDS,
    name: '2026 星芽盃',
    firstDate: '2026-12-12',
    daySlots: [DEFAULT_DAY_SLOTS],
    courtCount: 8,
    divisions: ['公開組', '全齡組', 'U13組'].map((name) => ({
      name, teamCount: '12', templateId: null, dayNos: [1],
    })),
    step: 'estimate',
    answered: ['name', 'days', 'courts', 'divisions'],
  }} />;
}
