/** Settings → Receipt printer: find and choose a Bluetooth printer, paper width, automatic printing. */
import { errorMessage, escpos } from '@chimppos/core';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Switch, Text, View } from 'react-native';
import { Banner, Button, C, Card, s } from '../ui';
import { looksLikePrinter, sortFound, type Found } from './ble';
import { bluetooth, dropConnection, savePrinter, sendToPrinter, testPage, usePrinterConfig, type PrinterConfig } from './index';

const SCAN_SECONDS = 8;

export function PrinterCard() {
  const cfg = usePrinterConfig();
  const [why, setWhy] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [found, setFound] = useState<Found[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    void bluetooth.unavailable().then((w) => alive.current && setWhy(w));
    return () => {
      alive.current = false;
      void bluetooth.stopScan();
    };
  }, []);

  async function scan() {
    setMsg(null);
    const w = await bluetooth.unavailable();
    setWhy(w);
    if (w) return;
    if (!(await bluetooth.permit())) {
      setMsg({ tone: 'danger', text: 'ChimpPOS needs the Nearby devices (Bluetooth) permission to find printers. Allow it in the phone\'s settings.' });
      return;
    }
    const seen: Found[] = [];
    setFound([]);
    setScanning(true);
    try {
      await bluetooth.scan(SCAN_SECONDS, (f) => {
        seen.push(f);
        if (alive.current) setFound(sortFound(seen));
      });
    } catch (e) {
      setMsg({ tone: 'danger', text: errorMessage(e) });
    } finally {
      if (alive.current) setScanning(false);
    }
  }

  async function choose(f: Found) {
    setBusy(f.id);
    setMsg(null);
    await bluetooth.stopScan();
    setScanning(false);
    try {
      await dropConnection();
      const next: PrinterConfig = { ...cfg, bluetooth: { id: f.id, name: f.name } };
      // connecting proves it is a printer we can send to; the test page shows the paper width is right
      await sendToPrinter(f.id, escpos.encode(testPage(f.name, next.width), { width: next.width }));
      await savePrinter(next);
      setFound(null);
      setMsg({ tone: 'success', text: `Receipts now print on ${f.name}. A test page was printed.` });
    } catch (e) {
      await dropConnection();
      setMsg({ tone: 'danger', text: errorMessage(e) });
    } finally {
      setBusy(null);
    }
  }

  async function test() {
    if (!cfg.bluetooth) return;
    setBusy('test');
    setMsg(null);
    try {
      await sendToPrinter(cfg.bluetooth.id, escpos.encode(testPage(cfg.bluetooth.name, cfg.width), { width: cfg.width }));
      setMsg({ tone: 'success', text: 'Test page sent.' });
    } catch (e) {
      setMsg({ tone: 'danger', text: errorMessage(e) });
    } finally {
      setBusy(null);
    }
  }

  async function forget() {
    await dropConnection();
    await savePrinter({ ...cfg, bluetooth: null, autoPrint: false, drawer: false });
    setMsg(null);
  }

  return (
    <Card>
      <Text style={s.h2}>Receipt printer</Text>
      {cfg.bluetooth ? (
        <Text style={s.text} testID="printer-current">Bluetooth: {cfg.bluetooth.name}</Text>
      ) : (
        <Text style={s.text} testID="printer-current">The phone's print service (AirPrint, or Android's printing). Share sends the receipt as a PDF.</Text>
      )}
      {msg && <Banner tone={msg.tone} testID="printer-message">{msg.text}</Banner>}
      {why ? (
        <Text style={s.hint} testID="printer-unavailable">{why}</Text>
      ) : (
        <>
          {cfg.bluetooth && (
            <>
              <Text style={s.label}>Paper width</Text>
              <View style={s.row}>
                {([58, 80] as const).map((w) => (
                  <Button key={w} title={`${w} mm`} pressed={cfg.width === w} onPress={() => void savePrinter({ ...cfg, width: w })} />
                ))}
              </View>
              <Toggle label="Print every receipt automatically" value={cfg.autoPrint} onChange={(v) => void savePrinter({ ...cfg, autoPrint: v })} />
              <Toggle label="Open the cash drawer on cash sales" hint="For a drawer plugged into the printer." value={cfg.drawer} onChange={(v) => void savePrinter({ ...cfg, drawer: v })} />
              <Button title="Print a test page" loading={busy === 'test'} onPress={() => void test()} />
              <Button variant="ghost" title="Use the phone's print service" onPress={() => void forget()} />
            </>
          )}
          <Button title={cfg.bluetooth ? 'Choose a different printer' : 'Find a Bluetooth printer'} disabled={scanning || !!busy} onPress={() => void scan()} />
          {scanning && (
            <View style={[s.row, { alignItems: 'center' }]}>
              <ActivityIndicator color={C.primary} />
              <Text style={s.hint}>Looking for printers… switch the printer on and keep it near the phone.</Text>
            </View>
          )}
          {found && !scanning && found.length === 0 && (
            <Text style={s.hint} testID="printer-none">No printers found. Switch the printer on (and off and on again if it was connected to another phone), then look again. Printers that only do classic Bluetooth cannot be used; most receipt printers sold with "BLE" or "iOS" support work.</Text>
          )}
          {found?.map((f) => (
            <Button key={f.id} label={`Use ${f.name}`} title={`${f.name}${looksLikePrinter(f.name) ? '' : ' (may not be a printer)'}`}
              loading={busy === f.id} disabled={!!busy && busy !== f.id} onPress={() => void choose(f)} />
          ))}
        </>
      )}
    </Card>
  );
}

function Toggle({ label, hint, value, onChange }: { label: string; hint?: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <View style={[s.row, { alignItems: 'center', justifyContent: 'space-between' }]}>
      <View style={{ flex: 1 }}>
        <Text style={s.text}>{label}</Text>
        {hint && <Text style={s.hint}>{hint}</Text>}
      </View>
      <Switch value={value} onValueChange={onChange} accessibilityLabel={label} trackColor={{ false: C.border, true: C.primary }} thumbColor="#ffffff" />
    </View>
  );
}
