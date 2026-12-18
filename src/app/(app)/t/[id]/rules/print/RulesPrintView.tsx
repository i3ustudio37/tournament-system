import { formatRulesUpdatedAt, RulesDocument } from '@/components/rules/RulesDocument';
import type { RenderedRules } from '@/lib/rules/render-model';
import shellStyles from '../../OrganizerFlowShell.module.css';
import { PrintRulesSheets } from './PrintRulesSheets';
import styles from './print.module.css';
import { RulesPrintToolbar } from './RulesPrintToolbar';

export function RulesPrintView({ tournamentId, name, rendered, draft }: {
  tournamentId: string;
  name: string;
  rendered: RenderedRules;
  draft: boolean;
}) {
  const updated = formatRulesUpdatedAt(rendered.updatedAt);
  return (
    <div className={styles.page} data-rules-print-page>
      <title>{name}</title>
      <style>{`@media print { html:has([data-rules-print-page]), body:has([data-rules-print-page]) { --bg: var(--n-0); --bg-elevated: var(--n-0); --surface: var(--n-0); background: var(--n-0) !important; } body:has([data-rules-print-page]) footer.${shellStyles.siteFooter} { display: none !important; } [data-rules-print-page] .no-print { display: none !important; } }`}</style>
      <RulesPrintToolbar tournamentId={tournamentId} draft={draft} />
      <div className={`${styles.sheet} no-print`}>
        <RulesDocument rules={rendered} organizerExtras />
      </div>
      <PrintRulesSheets rules={rendered} detail={updated === null ? undefined : `最後更新：${updated}`} />
    </div>
  );
}
