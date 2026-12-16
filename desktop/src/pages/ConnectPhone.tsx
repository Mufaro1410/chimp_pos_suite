/**
 * "Connect a phone": a QR code the ChimpPOS phone app scans to find this server and shop. It holds no
 * secret (each person still signs in with their own password), only the address and the shop ID.
 */
import { connectCode, isLoopback, normalizeBaseUrl } from '@chimppos/core';
import QRCode from 'qrcode';
import { useEffect, useState } from 'react';
import { browserLink } from '../lib/config';
import { useConfig } from '../lib/session';
import { Alert, Button, Card, Modal, TextField } from '../ui';

export function ConnectPhoneCard() {
  const config = useConfig();
  const local = isLoopback(config.baseUrl);
  const [address, setAddress] = useState(local ? '' : config.baseUrl);
  const [qr, setQr] = useState<string | null>(null);
  const [big, setBig] = useState(false);
  const server = normalizeBaseUrl(address);
  const usable = !!server && !isLoopback(server);
  const code = usable ? connectCode(server, config.companyId) : null;

  useEffect(() => {
    let live = true;
    if (!code) return setQr(null);
    QRCode.toDataURL(code, { margin: 2, width: 800, errorCorrectionLevel: 'M' }).then((url) => live && setQr(url)).catch(() => live && setQr(null));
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
        <div className="stack" style={{ width: 280, alignItems: 'center', gap: 8 }}>
          <div style={{ width: 280, minHeight: 280, display: 'grid', placeItems: 'center', border: '1px dashed var(--border)', borderRadius: 8, background: '#fff' }}>
            {qr
              ? <img src={qr} width={264} height={264} alt="Connect code for the phone app" data-code={code ?? ''} title="Click to show larger"
                  style={{ cursor: 'zoom-in', imageRendering: 'pixelated' }} onClick={() => setBig(true)} />
              : <span className="muted" style={{ padding: 12, textAlign: 'center' }}>Enter the server address to show the code</span>}
          </div>
          {qr && <Button small onClick={() => setBig(true)} data-testid="qr-larger">Show larger</Button>}
        </div>
      </div>
      {big && qr && (
        <Modal title="Scan with the ChimpPOS phone app" onClose={() => setBig(false)} wide>
          <div style={{ display: 'grid', placeItems: 'center', background: '#fff', borderRadius: 8, padding: 12 }}>
            <img src={qr} alt="Large connect code for scanning" data-testid="qr-large"
              style={{ width: 'min(70vh, 80vw, 640px)', height: 'auto', aspectRatio: '1', imageRendering: 'pixelated' }} />
          </div>
          <p className="muted" style={{ textAlign: 'center', margin: '8px 0 0' }}>Hold the phone about 30 cm from the screen. Press Esc to close.</p>
        </Modal>
      )}
    </Card>
  );
}
