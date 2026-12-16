/** "Print invoice": an A4 invoice for a sale, previewed first (also from the till after a sale). */
import type { Sale } from '@chimppos/core';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { errorMessage } from '../lib/errors';
import { useSaleInvoice } from '../lib/fiscal';
import { useShopBasics } from '../lib/hooks';
import { useMoneyIn } from '../lib/currency';
import { useCustomer } from '../lib/lookup';
import { useApi } from '../lib/session';
import { useShopLogo } from '../layout/Brand';
import { A4Preview, InvoiceDocument, invoiceQr } from '../ui/A4';
import { Button, ErrorBox, Modal, Spinner } from '../ui';

export function InvoicePreview({ saleId, onClose }: { saleId: number; onClose: () => void }) {
  const api = useApi();
  const shop = useShopBasics();
  const logo = useShopLogo();
  const moneyIn = useMoneyIn();
  const sale = useQuery({ queryKey: ['sale', saleId], queryFn: () => api.sales.get(saleId) });
  const s = sale.data;
  const customer = useCustomer(s?.customer_id);
  const fiscal = useSaleInvoice(s && s.status !== 'draft' ? saleId : null);
  const account = useQuery({ queryKey: ['sale-account', saleId], enabled: !!s?.customer_id && s.status !== 'draft', queryFn: () => api.sales.account(saleId) });
  const [qr, setQr] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    if (fiscal.isLoading) return;
    let live = true;
    void invoiceQr(fiscal.invoice).then((q) => live && setQr(q));
    return () => { live = false; };
  }, [fiscal.isLoading, fiscal.invoice]);

  if (sale.isError) return <Modal title="Invoice" onClose={onClose}><ErrorBox message={errorMessage(sale.error)} onRetry={() => sale.refetch()} /></Modal>;
  const loading = !s || fiscal.isLoading || qr === undefined || (!!s.customer_id && (customer.isLoading || account.isLoading));
  if (loading) return <Modal title="Invoice" onClose={onClose}><Spinner /></Modal>;
  return (
    <A4Preview title={`Invoice for sale #${s.sale_number}`} onClose={onClose}
      doc={<InvoiceDocument sale={s} customer={customer.data} fiscal={fiscal.invoice} account={account.data ?? null} qrSrc={qr}
        lh={{ shop, logo }} money={(v) => moneyIn(v, s.currency_code)} />} />
  );
}

/** A button that opens the invoice preview for a completed sale. */
export function InvoiceButton({ sale, variant }: { sale: Pick<Sale, 'id' | 'status'>; variant?: 'primary' | 'secondary' }) {
  const [open, setOpen] = useState(false);
  if (sale.status === 'draft') return null;
  return (
    <>
      <Button variant={variant} onClick={() => setOpen(true)}>Print invoice</Button>
      {open && <InvoicePreview saleId={sale.id} onClose={() => setOpen(false)} />}
    </>
  );
}
