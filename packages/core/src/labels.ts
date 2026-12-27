/** Words shown to people, shared by every app. */
export const PAYMENT_LABEL: Record<string, string> = {
  cash: 'Cash', card: 'Card', mobile_money: 'Mobile money', other: 'Other', bank_transfer: 'Bank transfer', cash_office: 'Cash (back office)', layby: 'Lay-by',
};
export const payLabel = (m: string) => PAYMENT_LABEL[m] ?? m;

/** "26 Nov 2026, 14:05" in the device's locale; "—" when missing or invalid. */
export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}
