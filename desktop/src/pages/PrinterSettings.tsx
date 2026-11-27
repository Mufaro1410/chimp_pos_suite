import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { columns } from '../lib/escpos';
import { errorMessage } from '../lib/errors';
import { canPrintDirect, listSystemPrinters, openCashDrawer, targetOf, usePrinterSettings, type PrinterMode, type PrinterSettings } from '../lib/printer';
import type { Doc } from '../lib/receipt-doc';
import { Alert, Button, Card, CheckField, SelectField, TextField } from '../ui';
import { printDocument } from '../ui/Receipt';
import { useToast } from '../ui/toast';

function testPage(s: PrinterSettings): Doc {
  const cols = columns(s.width);
  return {
    testId: 'printer-test',
    blocks: [
      { t: 'text', text: 'ChimpPOS', align: 'center', big: true },
      { t: 'text', text: 'Printer test', align: 'center' },
      { t: 'rule' },
      { t: 'pair', left: 'Paper', right: `${s.width} mm, ${cols} characters` },
      { t: 'text', text: '1234567890'.repeat(Math.ceil(cols / 10)).slice(0, cols) },
      { t: 'pair', left: 'Bold total', right: '$12.34', big: true },
      { t: 'qr', data: 'https://chimppos.example/printer-test', alt: 'Test QR code' },
      { t: 'text', text: 'If this page shows a QR code and the paper was cut, the printer is ready.', align: 'center' },
    ],
  };
}

const MODES: { id: PrinterMode; label: string; direct: boolean }[] = [
  { id: 'dialog', label: 'Print dialog (any printer)', direct: false },
  { id: 'network', label: 'Network receipt printer (IP address)', direct: true },
  { id: 'system', label: 'Receipt printer installed on this computer', direct: true },
  { id: 'device', label: 'USB or serial port', direct: true },
];

/** This computer's receipt printer and cash drawer. */
export function PrinterSettingsCard() {
  const toast = useToast();
  const [saved, save] = usePrinterSettings();
  const [f, setF] = useState(saved);
  const [busy, setBusy] = useState<'test' | 'drawer' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const direct = canPrintDirect();
  const printers = useQuery({ queryKey: ['system-printers'], queryFn: listSystemPrinters, enabled: direct && f.mode === 'system' });
  const set = <K extends keyof PrinterSettings>(k: K, v: PrinterSettings[K]) => setF({ ...f, [k]: v });

  function check(): string | null {
    if (f.mode === 'network' && (!f.host.trim() || !/^\d{1,5}$/.test(f.port) || Number(f.port) < 1 || Number(f.port) > 65535)) return 'Enter the printer’s IP address and port (usually 9100).';
    if (f.mode === 'system' && !f.printerName.trim()) return 'Choose the printer.';
    if (f.mode === 'device' && !f.devicePath.trim()) return 'Enter the port, e.g. /dev/usb/lp0 or COM3.';
    return null;
  }
  async function run(kind: 'test' | 'drawer') {
    setError(null);
    const e = check();
    if (e) return setError(e);
    setBusy(kind);
    try {
      if (kind === 'test') {
        await printDocument(testPage(f), {}, f);
        if (targetOf(f)) toast.success('Test page sent to the printer');
      } else if (!(await openCashDrawer(f))) setError('The cash drawer opens through a receipt printer: choose one of the receipt printer connections first.');
      else toast.success('Drawer opened');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  }
  function onSave() {
    setError(null);
    const e = check();
    if (e) return setError(e);
    save(f);
    toast.success('Printer settings saved for this computer');
  }

  return (
    <Card title="Receipt printer">
      <div className="stack">
        <p className="muted" style={{ margin: 0 }}>
          For this computer only. A thermal receipt printer (ESC/POS: Epson TM, Xprinter, Rongta, …) prints receipts straight away with
          their QR code, cuts the paper and opens the cash drawer connected to it.
        </p>
        {!direct && <Alert tone="info">Printing straight to a receipt printer needs the ChimpPOS desktop app. Here, receipts open the print dialog.</Alert>}
        {error && <Alert>{error}</Alert>}
        <SelectField label="Connection" value={f.mode} onChange={(e) => set('mode', e.target.value as PrinterMode)}>
          {MODES.map((m) => <option key={m.id} value={m.id} disabled={m.direct && !direct}>{m.label}</option>)}
        </SelectField>
        {f.mode === 'network' && (
          <div className="form-grid">
            <TextField label="Printer IP address" className="mono" placeholder="192.168.1.50" value={f.host} onChange={(e) => set('host', e.target.value)} hint="Print the printer’s self-test page to see it" />
            <TextField label="Port" className="mono" inputMode="numeric" value={f.port} onChange={(e) => set('port', e.target.value)} hint="Usually 9100" />
          </div>
        )}
        {f.mode === 'system' && (
          <div className="row" style={{ alignItems: 'flex-end' }}>
            {printers.data?.length ? (
              <SelectField label="Printer" value={f.printerName} onChange={(e) => set('printerName', e.target.value)} className="grow">
                <option value="">Choose…</option>
                {printers.data.map((p) => <option key={p} value={p}>{p}</option>)}
              </SelectField>
            ) : (
              <TextField label="Printer name" value={f.printerName} onChange={(e) => set('printerName', e.target.value)} className="grow"
                hint={printers.isError ? errorMessage(printers.error) : 'As it is named in the computer’s printer settings'} />
            )}
            <Button small onClick={() => void printers.refetch()} loading={printers.isFetching}>Refresh</Button>
          </div>
        )}
        {f.mode === 'device' && (
          <TextField label="Port" className="mono" placeholder="/dev/usb/lp0" value={f.devicePath} onChange={(e) => set('devicePath', e.target.value)}
            hint="Linux: /dev/usb/lp0 (USB) or /dev/ttyUSB0 (serial). Windows: COM3." />
        )}
        {f.mode !== 'dialog' && (
          <>
            <SelectField label="Paper width" value={String(f.width)} onChange={(e) => set('width', Number(e.target.value) as 58 | 80)}>
              <option value="80">80 mm (48 characters)</option>
              <option value="58">58 mm (32 characters)</option>
            </SelectField>
            <CheckField label="Print the receipt by itself when a sale is completed" checked={f.autoPrint} onChange={(e) => set('autoPrint', e.target.checked)} />
            <CheckField label="Open the cash drawer when a sale takes cash" checked={f.openDrawer} onChange={(e) => set('openDrawer', e.target.checked)} />
            {f.openDrawer && (
              <SelectField label="Drawer connector" value={String(f.drawerPin)} onChange={(e) => set('drawerPin', Number(e.target.value) as 2 | 5)}>
                <option value="2">Pin 2 (most drawers)</option>
                <option value="5">Pin 5</option>
              </SelectField>
            )}
          </>
        )}
        <div className="row wrap">
          <Button variant="primary" onClick={onSave}>Save</Button>
          <Button loading={busy === 'test'} onClick={() => void run('test')}>Print a test page</Button>
          {f.mode !== 'dialog' && <Button loading={busy === 'drawer'} onClick={() => void run('drawer')}>Open the drawer</Button>}
        </div>
      </div>
    </Card>
  );
}
