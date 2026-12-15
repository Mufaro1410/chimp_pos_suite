import { ApiError, checkHealth, createSetupClient, defaultServer } from '@chimppos/core';
import { useState, type FormEvent } from 'react';
import { UUID_RE, defaultDeviceLabel, normalizeBaseUrl, saveConfig, type AppConfig, browserLink } from '../lib/config';
import { errorMessage } from '../lib/errors';
import { isWebApp, platformFetch } from '../lib/platform';
import { Alert, Button, SelectField, TextField } from '../ui';
import { CHIMP_MARK } from '../layout/Brand';

type Mode = 'join' | 'create';

export function SetupPage({ onDone, initialUrl = '' }: { onDone: (c: AppConfig) => void; initialUrl?: string }) {
  // release builds start with the hosted server; development builds with this computer's;
  // VITE_DEFAULT_SERVER chooses another for a build made for one shop
  const [url, setUrl] = useState(
    initialUrl || defaultServer({ dev: import.meta.env.DEV, override: import.meta.env.VITE_DEFAULT_SERVER }) || 'http://127.0.0.1:3000',
  );
  const web = isWebApp();
  const [connected, setConnected] = useState<string | null>(web ? window.location.origin : null);
  const [mode, setMode] = useState<Mode>('join');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [companyId, setCompanyId] = useState('');
  const [shop, setShop] = useState({ companyName: '', currency: 'USD', ownerName: '', username: '', email: '', password: '', confirm: '' });
  const [created, setCreated] = useState<string | null>(null);

  async function connect(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const base = normalizeBaseUrl(url);
    if (!base) return setError('Enter the server address, for example https://app.chimppos.com or 192.168.1.20:3000');
    setBusy(true);
    const h = await checkHealth(base, platformFetch());
    setBusy(false);
    if (!h.ok) return setError(h.error ?? 'Cannot connect');
    setConnected(base);
  }

  function finish(base: string, id: string) {
    const config: AppConfig = { baseUrl: base, companyId: id, deviceLabel: defaultDeviceLabel() };
    saveConfig(config);
    onDone(config);
  }

  async function join(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const id = companyId.trim();
    if (!UUID_RE.test(id)) return setError('The company ID looks like 123e4567-e89b-12d3-a456-426614174000. Ask your administrator.');
    finish(connected!, id);
  }

  async function createShop(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (shop.password.length < 15) return setError('The password must be at least 15 characters (a short sentence works well).');
    if (shop.password !== shop.confirm) return setError('The passwords do not match.');
    setBusy(true);
    try {
      const api = createSetupClient(connected!, platformFetch()).api;
      const res = await api.registerShop({
        companyName: shop.companyName.trim(), currency: shop.currency, ownerName: shop.ownerName.trim(),
        username: shop.username.trim(), email: shop.email.trim(), password: shop.password,
      });
      setCreated(res.company_id);
    } catch (err) {
      setError(err instanceof ApiError && err.status === 409 ? 'That username or email is already registered.' : errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-wrap">
      <div className="card auth-card stack">
        <img className="auth-mark" src={CHIMP_MARK} alt="" />
        <div><h1>Welcome to ChimpPOS</h1><p className="muted" style={{ margin: '6px 0 0' }}>{web ? 'Which shop is this?' : "Connect this device to your shop's server."}</p></div>
        {error && <Alert>{error}</Alert>}

        {!connected && (
          <form noValidate className="stack" onSubmit={connect}>
            <TextField label="Server address" value={url} onChange={(e) => setUrl(e.target.value)} hint="Where the ChimpPOS server runs, e.g. 192.168.1.20:3000" autoFocus />
            <Button variant="primary" type="submit" loading={busy}>Connect</Button>
          </form>
        )}

        {connected && !created && (
          <>
            {!web && <Alert tone="success">Connected to {connected}</Alert>}
            <div className="row" role="tablist" aria-label="Setup mode">
              <Button variant={mode === 'join' ? 'primary' : 'secondary'} onClick={() => setMode('join')} role="tab" aria-selected={mode === 'join'}>I have a shop</Button>
              <Button variant={mode === 'create' ? 'primary' : 'secondary'} onClick={() => setMode('create')} role="tab" aria-selected={mode === 'create'}>Create a new shop</Button>
            </div>
            {mode === 'join' ? (
              <form noValidate className="stack" onSubmit={join}>
                <TextField label="Company ID" value={companyId} onChange={(e) => setCompanyId(e.target.value)} hint="Shown in Settings → Shop once you are signed in elsewhere, or ask your administrator." className="mono" autoFocus />
                <Button variant="primary" type="submit">Continue</Button>
              </form>
            ) : (
              <form noValidate className="stack" onSubmit={createShop}>
                <TextField label="Shop name" value={shop.companyName} onChange={(e) => setShop({ ...shop, companyName: e.target.value })} required />
                <SelectField label="Currency" value={shop.currency} onChange={(e) => setShop({ ...shop, currency: e.target.value })}>
                  {['USD', 'ZWG', 'ZAR', 'EUR', 'GBP', 'BWP', 'MZN', 'ZMW'].map((c) => <option key={c}>{c}</option>)}
                </SelectField>
                <TextField label="Your name" value={shop.ownerName} onChange={(e) => setShop({ ...shop, ownerName: e.target.value })} required />
                <div className="form-grid">
                  <TextField label="Username" value={shop.username} onChange={(e) => setShop({ ...shop, username: e.target.value })} required autoCapitalize="none" />
                  <TextField label="Email" type="email" value={shop.email} onChange={(e) => setShop({ ...shop, email: e.target.value })} required />
                </div>
                <TextField label="Password" type="password" value={shop.password} onChange={(e) => setShop({ ...shop, password: e.target.value })} hint="At least 15 characters" required autoComplete="new-password" />
                <TextField label="Confirm password" type="password" value={shop.confirm} onChange={(e) => setShop({ ...shop, confirm: e.target.value })} required autoComplete="new-password" />
                <Button variant="primary" type="submit" loading={busy}>Create shop</Button>
              </form>
            )}
            {!web && <Button variant="ghost" onClick={() => setConnected(null)}>← Change server</Button>}
          </>
        )}

        {created && (
          <div className="stack">
            <Alert tone="success">Your shop is ready.</Alert>
            {web && (
              <div className="field">
                <span className="label">Your shop’s link: bookmark it, it opens your shop from any browser</span>
                <code className="mono" data-testid="shop-link" style={{ wordBreak: 'break-all' }}>{browserLink(window.location.origin, created)}</code>
              </div>
            )}
            <div className="field"><span className="label">Company ID — keep this safe, every device needs it</span><code className="mono" data-testid="company-id">{created}</code></div>
            <Button variant="primary" onClick={() => finish(connected!, created)}>Continue to sign in</Button>
          </div>
        )}
      </div>
    </div>
  );
}
