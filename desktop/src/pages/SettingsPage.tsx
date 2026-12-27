import { P } from '@chimppos/core';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { errorMessage } from '../lib/errors';
import { useShop } from '../lib/hooks';
import { useApi, useAuth, useClient, useConfig } from '../lib/session';
import { useRegisters, useTill } from '../lib/till';
import { Alert, Button, Card, ErrorBox, PageHeader, Spinner, TextField } from '../ui';
import { useToast } from '../ui/toast';
import { TaxSettingsCard } from './TaxSettings';
import { CurrencySettingsCard } from './CurrencySettings';
import { PrinterSettingsCard } from './PrinterSettings';
import { ConnectPhoneCard } from './ConnectPhone';
import { WorkingOfflineCard } from '../layout/Offline';
import { ShopLogoCard, TillCustomersCard } from '../layout/Brand';
import { LaybyRulesCard } from './LaybysPage';

export function SettingsPage() {
  const { can } = useAuth();
  return (
    <>
      <PageHeader title="Settings" subtitle="Your shop’s details and how this computer is set up." />
      <div className="stack">
        <WorkingOfflineCard />
        {can(P.settingsView) && <ShopSettings />}
        {can(P.settingsView) && <ShopLogoCard />}
        {can(P.settingsView) && <TillCustomersCard />}
        {can(P.settingsView) && <LaybyRulesCard />}
        {can(P.settingsView) && <TaxSettingsCard />}
        {can(P.productsView) && <CurrencySettingsCard />}
        <ThisComputer />
        <ConnectPhoneCard />
        <PrinterSettingsCard />
      </div>
    </>
  );
}

function ShopSettings() {
  const shop = useShop();
  if (shop.isError) return <ErrorBox message={errorMessage(shop.error)} onRetry={() => shop.refetch()} />;
  if (!shop.data) return <Spinner />;
  return <ShopForm key={shop.data.version} shop={shop.data} />;
}

function ShopForm({ shop }: { shop: NonNullable<ReturnType<typeof useShop>['data']> }) {
  const api = useApi();
  const { can, user } = useAuth();
  const { auth } = useClient();
  const toast = useToast();
  const qc = useQueryClient();
  const canEdit = can(P.settingsManage);
  const [f, setF] = useState({
    name: shop.name, business_type: shop.business_type ?? '', description: shop.description ?? '', email: shop.email ?? '', phone: shop.phone ?? '',
    address: shop.address ?? '', city: shop.city ?? '', country_code: shop.country_code, timezone: shop.timezone, locale: shop.locale, default_currency: shop.default_currency,
  });
  const [error, setError] = useState<string | null>(null);
  const m = useMutation({
    mutationFn: () => api.shop.update({
      expected_version: shop.version, name: f.name.trim(), business_type: f.business_type.trim() || null, description: f.description.trim() || null,
      email: f.email.trim() || null, phone: f.phone.trim() || null, address: f.address.trim() || null, city: f.city.trim() || null,
      country_code: f.country_code.trim().toUpperCase(), timezone: f.timezone.trim(), locale: f.locale.trim(), default_currency: f.default_currency.trim().toUpperCase(),
    }),
    onSuccess: async () => {
      toast.success('Shop details saved');
      void qc.invalidateQueries({ queryKey: ['shop'] });
      await auth.reloadUser().catch(() => undefined); // refresh the name/currency shown everywhere
    },
    onError: (e) => setError(errorMessage(e)),
  });
  const field = (k: keyof typeof f, label: string, hint?: string, cls?: string) => (
    <TextField className={cls} label={label} hint={hint} value={f[k]} disabled={!canEdit} onChange={(e) => setF({ ...f, [k]: e.target.value })} />
  );
  return (
    <Card title="Shop">
      <div className="stack" aria-label="Shop details">
        {error && <Alert>{error}</Alert>}
        <div className="form-grid">
          {field('name', 'Shop name', undefined, 'full')}
          {field('business_type', 'Type of business')}
          {field('phone', 'Phone')}
          {field('email', 'Email')}
          {field('city', 'City')}
          {field('address', 'Address', undefined, 'full')}
          {field('country_code', 'Country code', 'Two letters, e.g. ZW')}
          {field('timezone', 'Time zone', 'e.g. Africa/Harare: decides what “today” means in reports')}
          {field('locale', 'Locale', 'e.g. en-ZW: number and date format')}
          {field('default_currency', 'Currency', 'Three letters, e.g. USD or ZWG')}
        </div>
        <div className="muted">Company ID (needed when setting up another device): <span className="mono" data-testid="settings-company-id">{user?.company_id}</span></div>
        {canEdit && <div><Button variant="primary" loading={m.isPending} onClick={() => { setError(null); if (!f.name.trim()) return setError('Enter the shop name.'); m.mutate(); }}>Save shop details</Button></div>}
      </div>
    </Card>
  );
}

function ThisComputer() {
  const config = useConfig();
  const { can } = useAuth();
  const registers = useRegisters(can(P.cashView));
  const { registerId } = useTill();
  const reg = (registers.data ?? []).find((r) => r.id === registerId);
  return (
    <Card title="This computer">
      <dl className="dl">
        <dt>Server</dt><dd className="mono">{config.baseUrl}</dd>
        <dt>Device name</dt><dd>{config.deviceLabel}</dd>
        <dt>Cash register</dt><dd>{reg ? reg.name : 'None (choose one on the Cash registers page)'}</dd>
      </dl>
      <div className="muted" style={{ marginTop: 10 }}>To connect this computer to a different server, sign out and choose “Change server” on the sign-in screen.</div>
    </Card>
  );
}
