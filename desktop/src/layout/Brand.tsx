/** The shop's logo and name at the top of the sidebar, and the Settings card that sets the logo. */
import { P } from '@chimppos/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { errorMessage } from '../lib/errors';
import { useShopBasics } from '../lib/hooks';
import { useApi, useAuth, useClient } from '../lib/session';
import { Alert, Button, Card, CheckField } from '../ui';
import { useToast } from '../ui/toast';

/** ChimpPOS's own mark, used when the shop has no logo (or it cannot be loaded). */
export const CHIMP_MARK = '/chimppos-mark.svg';

const cacheKey = (company: string) => `chimppos.logo.${company}`;
function readCache(company: string): { version: number; data_url: string } | null {
  try {
    const v = localStorage.getItem(cacheKey(company));
    return v ? JSON.parse(v) : null;
  } catch {
    return null;
  }
}
function writeCache(company: string, value: { version: number; data_url: string } | null) {
  try {
    if (value) localStorage.setItem(cacheKey(company), JSON.stringify(value));
    else localStorage.removeItem(cacheKey(company));
  } catch {
    /* storage full or blocked: the logo is simply fetched again next time */
  }
}

/** The shop's logo as a data URL, or null when it has none. Kept on this computer so it shows offline too. */
export function useShopLogo(): string | null {
  const api = useApi();
  const shop = useShopBasics();
  const company = shop?.id ?? '';
  const version = shop?.logo_version ?? 0;
  const cached = company ? readCache(company) : null;
  const q = useQuery({
    queryKey: ['shop-logo', company, version],
    enabled: !!company && version > 0 && cached?.version !== version,
    staleTime: Infinity,
    queryFn: async () => {
      const r = await api.shop.logo();
      writeCache(company, r.data_url ? { version: r.version, data_url: r.data_url } : null);
      return r.data_url;
    },
  });
  if (!company || version === 0) return null;
  if (cached?.version === version) return cached.data_url;
  return q.data ?? cached?.data_url ?? null;
}

export function SidebarBrand() {
  const shop = useShopBasics();
  const logo = useShopLogo();
  const [broken, setBroken] = useState(false);
  const name = shop?.name ?? 'ChimpPOS';
  return (
    <div className="brand" data-testid="sidebar-brand">
      <img className={logo && !broken ? 'brand-logo own' : 'brand-logo'} src={logo && !broken ? logo : CHIMP_MARK} alt={logo && !broken ? `${name} logo` : 'ChimpPOS'} onError={() => setBroken(true)} />
      <span className="brand-name" title={name}>{name}</span>
    </div>
  );
}

/** Reads an image file and scales it to fit 256×256, as PNG (WebP if the PNG would be too big). */
async function shrink(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((ok, fail) => {
      const i = new Image();
      i.onload = () => ok(i);
      i.onerror = () => fail(new Error('That file is not an image this app can read. Use a PNG, JPEG or WebP picture.'));
      i.src = url;
    });
    const scale = Math.min(1, 256 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.naturalWidth * scale));
    c.height = Math.max(1, Math.round(img.naturalHeight * scale));
    c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
    const png = c.toDataURL('image/png');
    return png.length < 340_000 ? png : c.toDataURL('image/webp', 0.9);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function ShopLogoCard() {
  const api = useApi();
  const { can } = useAuth();
  const { auth } = useClient();
  const toast = useToast();
  const qc = useQueryClient();
  const logo = useShopLogo();
  const file = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const canEdit = can(P.settingsManage);
  const done = async (msg: string) => {
    toast.success(msg);
    void qc.invalidateQueries({ queryKey: ['shop-logo'] });
    await auth.reloadUser().catch(() => undefined); // new logo version → every screen picks it up
  };
  const set = useMutation({
    mutationFn: async (f: File) => api.shop.setLogo(await shrink(f)),
    onSuccess: () => done('Logo saved'),
    onError: (e) => setError(errorMessage(e)),
  });
  const remove = useMutation({
    mutationFn: () => api.shop.removeLogo(),
    onSuccess: () => done('Logo removed: the ChimpPOS chimp shows instead'),
    onError: (e) => setError(errorMessage(e)),
  });
  return (
    <Card title="Logo">
      <div className="stack" aria-label="Shop logo">
        {error && <Alert>{error}</Alert>}
        <div className="row" style={{ gap: 16, alignItems: 'center' }}>
          <img className="logo-preview" src={logo ?? CHIMP_MARK} alt={logo ? 'Your logo' : 'ChimpPOS chimp'} data-testid="logo-preview" />
          <div className="muted">
            {logo ? 'Your logo shows at the top of the menu, next to the shop name, on every computer and in the web app.'
              : 'No logo yet: the ChimpPOS chimp shows next to the shop name. A square PNG with a transparent background looks best.'}
          </div>
        </div>
        {canEdit && (
          <div className="row">
            <input ref={file} type="file" accept="image/png,image/jpeg,image/webp" hidden aria-label="Logo image file"
              onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) { setError(null); set.mutate(f); } }} />
            <Button loading={set.isPending} onClick={() => file.current?.click()}>{logo ? 'Change logo…' : 'Choose logo…'}</Button>
            {logo && <Button variant="ghost" loading={remove.isPending} onClick={() => { setError(null); remove.mutate(); }}>Remove logo</Button>}
          </div>
        )}
      </div>
    </Card>
  );
}

/** Settings → Till: whether cashiers may add customers at the till (to put a name on the receipt). */
export function TillCustomersCard() {
  const api = useApi();
  const { user, can } = useAuth();
  const { auth } = useClient();
  const toast = useToast();
  const [on, setOn] = useState(!!user?.company?.till_can_add_customers);
  const save = useMutation({
    mutationFn: (enabled: boolean) => { setOn(enabled); return api.shop.setTillCustomers(enabled); },
    onSuccess: async (r) => {
      toast.success(r.till_can_add_customers ? 'Cashiers can now add customers at the till' : 'Only managers add customers now');
      await auth.reloadUser().catch(() => undefined);
    },
    onError: (e, enabled) => { setOn(!enabled); toast.error(errorMessage(e)); },
  });
  return (
    <Card title="Customers at the till">
      <div className="stack" aria-label="Customers at the till">
        <CheckField label="Cashiers can add a customer at the till" checked={on} disabled={!can(P.settingsManage) || save.isPending}
          onChange={(e) => save.mutate(e.target.checked)} />
        <p className="muted" style={{ margin: 0 }}>
          The cashier types the customer’s name, phone and (for VAT-registered businesses) TIN, and the name prints on the
          receipt. Cashiers cannot change customers or give credit: managers do that on the Customers page.
        </p>
      </div>
    </Card>
  );
}
