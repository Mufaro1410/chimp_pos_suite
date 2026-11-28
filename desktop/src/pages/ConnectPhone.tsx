/**
 * "Connect a phone": a QR code the ChimpPOS phone app scans to find this server and shop. It holds no
 * secret (each person still signs in with their own password), only the address and the shop ID.
 */
import { connectCode, isLoopback, normalizeBaseUrl } from '@chimppos/core';
import QRCode from 'qrcode';
import { useEffect, useState } from 'react';
import { browserLink } from '../lib/config';
import { useConfig } from '../lib/session';
import { Alert, Card, TextField } from '../ui';

export function ConnectPhoneCard() {
  const config = useConfig();
  const local = isLoopback(config.baseUrl);
  const [address, setAddress] = useState(local ? '' : config.baseUrl);
  const [qr, setQr] = useState<string | null>(null);
  const server = normalizeBaseUrl(address);
  const usable = !!server && !isLoopback(server);
  const code = usable ? connectCode(server, config.companyId) : null;

  useEffect(() => {
    let live = true;
    if (!code) return setQr(null);
    QRCode.toDataURL(code, { margin: 2, width: 220, errorCorrectionLevel: 'M' }).then((url) => live && setQr(url)).catch(() => live && setQr(null));
    return () => {
      live = false;
    };
  }, [code]);

  return (
    <Card title="Connect a phone">
      <div className="row wrap" style={{ alignItems: 'flex-start', gap: 24 }}>
        <div className="stack" style={{ flex: '1 1 320px' }}>
          <p className="muted" style={{ margin: 0 }}>
            Open the ChimpPOS app on the phone, tap “Scan connect code” and point it at this code. The phone must reach the
            server: on the shop network, or over the internet when the server is hosted. Staff then sign in on the phone with their own username and password.
          </p>
          {local && (
            <Alert tone="info">
              This computer reaches the server as {config.baseUrl}, which a phone cannot use. Enter the server computer’s address on
              the shop network instead, e.g. 192.168.1.5:3000 (on the server computer, run <span className="mono">ipconfig</span> on
              Windows or <span className="mono">ip addr</span> on Linux to find it).
            </Alert>
          )}
          <TextField label="Server address for phones" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="192.168.1.5:3000"
            error={address && !server ? 'Enter an address like 192.168.1.5:3000.' : address && server && isLoopback(server) ? 'Phones cannot use this computer’s own address: use its network address.' : undefined} />
          <dl className="dl">
            <dt>Shop ID</dt><dd className="mono" data-testid="shop-id">{config.companyId}</dd>
            {server && usable && (
              <>
                <dt>In a browser</dt>
                <dd className="mono" data-testid="browser-link" style={{ wordBreak: 'break-all' }}>{browserLink(server, config.companyId)}</dd>
              </>
            )}
          </dl>
          {server && usable && (
            <div className="muted" style={{ fontSize: 13 }}>
              The browser link opens ChimpPOS in Chrome, Edge or Safari on any computer, tablet or phone, when the server serves the
              web app (a hosted server does).
            </div>
          )}
          <div className="muted" style={{ fontSize: 13 }}>No camera on the phone? Type the server address and shop ID into the app instead.</div>
        </div>
        <div style={{ width: 220, minHeight: 220, display: 'grid', placeItems: 'center', border: '1px dashed var(--border)', borderRadius: 8 }}>
          {qr ? <img src={qr} width={220} height={220} alt="Connect code for the phone app" data-code={code ?? ''} /> : <span className="muted" style={{ padding: 12, textAlign: 'center' }}>Enter the server address to show the code</span>}
        </div>
      </div>
    </Card>
  );
}
