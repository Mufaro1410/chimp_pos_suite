import { useQuery } from '@tanstack/react-query';
import { useApi, useAuth } from './session';

export { lineVat, taxFor, taxLabel, type LineTaxInfo } from '@chimppos/core';

export function useTaxRates(enabled = true) {
  const api = useApi();
  return useQuery({ queryKey: ['tax-rates'], queryFn: () => api.tax.rates(), staleTime: 5 * 60_000, enabled });
}

/** How this shop charges VAT (from the signed-in user's company info). */
export function useTaxMode() {
  const { user } = useAuth();
  const c = user?.company;
  return { vatRegistered: !!c?.vat_registered, inclusive: c?.prices_include_tax ?? true };
}
