import { saleReceipt, type Sale } from '@chimppos/core';
import { useQuery } from '@tanstack/react-query';
import { useApi, useShop } from '../session';

/** A sale's receipt, with its fiscal tax invoice when the shop fiscalises. */
export function useSaleReceipt(sale: Sale | undefined, cashier: string | null, customerName: string | null = null) {
  const api = useApi();
  const shop = useShop();
  const fiscal = useQuery({
    queryKey: ['sale-fiscal', sale?.id],
    enabled: !!sale,
    queryFn: () => api.fiscal.forSale(sale!.id),
    retry: 1,
  });
  const invoice = fiscal.data?.find((x) => x.source_type === 'sale') ?? null;
  const doc = sale
    ? saleReceipt({ sale, shop: { name: shop?.name ?? '', currency: shop?.default_currency ?? 'USD', locale: shop?.locale?.replace('_', '-') }, cashier, customerName, fiscal: invoice })
    : null;
  return { doc, invoice, loading: fiscal.isPending };
}
