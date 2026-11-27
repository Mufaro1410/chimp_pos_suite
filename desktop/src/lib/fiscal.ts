import type { FiscalDocument } from '@chimppos/core';
import { useQuery } from '@tanstack/react-query';
import { useApi } from './session';

/** Every fiscal document issued for a sale: its tax invoice and any credit notes (returns, void). */
export function useSaleFiscal(saleId: number | null | undefined) {
  const api = useApi();
  return useQuery({
    queryKey: ['sale-fiscal', saleId],
    queryFn: () => api.fiscal.forSale(saleId!),
    enabled: !!saleId,
    staleTime: 0,
    retry: 1,
  });
}

/** The fiscal tax invoice for a sale (null when the shop has no fiscal device). */
export function useSaleInvoice(saleId: number | null | undefined): { invoice: FiscalDocument | null; isLoading: boolean; docs: FiscalDocument[] } {
  const q = useSaleFiscal(saleId);
  const docs = q.data ?? [];
  return { invoice: docs.find((x) => x.source_type === 'sale') ?? null, isLoading: q.isLoading, docs };
}
