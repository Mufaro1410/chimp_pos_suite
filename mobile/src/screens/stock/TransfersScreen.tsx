/** Move stock between locations: send from here, or check in what is on its way here. */
import { P, errorMessage, formatDateTime, formatQty, uuid, type Location, type StockTransfer, type StockTransferSummary } from '@chimppos/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { FlatList, KeyboardAvoidingView, Platform, Pressable, ScrollView, Switch, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ReceiveList } from '../../components/ReceiveList';
import { Scanner } from '../../components/Scanner';
import { Choice, ProductSearch, QtyRow } from '../../components/StockUi';
import type { Pick } from '../../lib/cart';
import { findByCode, pickName } from '../../lib/lookup';
import { receiveLinesFromTransfer, sendItems, sendOne, sendProblem, setSendQty, stepSend, transferReceiptItems, type ReceiveLine, type SendLine } from '../../lib/stock';
import { useUnits } from '../../lib/till';
import { useApi, useAuth } from '../../session';
import { Banner, Button, C, Field, Header, Loading, s } from '../../ui';

const AFTER = ['incoming-transfers', 'transfers', 'stock', 'movements', 'dashboard', 'alerts'];

export function TransfersScreen({ location, locations, onBack }: { location: Location; locations: Location[]; onBack: () => void }) {
  const api = useApi();
  const { can } = useAuth();
  const [view, setView] = useState<{ name: 'list' } | { name: 'send' } | { name: 'receive'; id: number }>({ name: 'list' });
  const list = useQuery({
    queryKey: ['incoming-transfers', location.id],
    queryFn: () => api.inventory.transfers({ status: 'in_transit', locationId: location.id, limit: 100 }),
  });

  if (view.name === 'send') return <SendStock from={location} locations={locations} onDone={() => setView({ name: 'list' })} />;
  if (view.name === 'receive') return <ReceiveTransfer id={view.id} location={location} onDone={() => setView({ name: 'list' })} />;

  const incoming = (list.data ?? []).filter((t) => t.to_location_id === location.id);
  const outgoing = (list.data ?? []).filter((t) => t.from_location_id === location.id);
  return (
    <SafeAreaView style={s.screen} edges={['top', 'bottom']}>
      <Header title="Transfers" left={<Button small variant="ghost" title="Back" onPress={onBack} />} />
      <ScrollView contentContainerStyle={s.pad}>
        {can(P.inventoryTransfer) && <Button variant="primary" title={`Send stock from ${location.name}`} label="Send stock" onPress={() => setView({ name: 'send' })} />}
        {list.isPending ? <Loading /> : list.isError ? <Banner tone="danger">{errorMessage(list.error)}</Banner> : (
          <>
            <Text style={[s.h2, { marginTop: 8 }]}>On the way to {location.name}</Text>
            {incoming.length === 0 && <Text style={s.muted}>Nothing on its way here.</Text>}
            {incoming.map((t) => (
              <TransferRow key={t.id} t={t} text={`From ${t.from_location_name}`} onPress={can(P.inventoryReceive) ? () => setView({ name: 'receive', id: t.id }) : undefined} />
            ))}
            {outgoing.length > 0 && (
              <>
                <Text style={[s.h2, { marginTop: 8 }]}>Sent from here, not yet received</Text>
                {outgoing.map((t) => <TransferRow key={t.id} t={t} text={`To ${t.to_location_name}`} />)}
              </>
            )}
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

function TransferRow({ t, text, onPress }: { t: StockTransferSummary; text: string; onPress?: () => void }) {
  const body = (
    <>
      <View style={s.spread}>
        <Text style={s.h2}>Transfer #{t.transfer_number}</Text>
        {onPress && <Text style={{ color: C.primary, fontWeight: '600' }}>Receive ›</Text>}
      </View>
      <Text style={s.muted}>{text} · {t.item_count} product{t.item_count === 1 ? '' : 's'} · sent {formatDateTime(t.sent_at)}{t.sent_by_name ? ` by ${t.sent_by_name}` : ''}</Text>
    </>
  );
  const style = { backgroundColor: C.surface, borderRadius: 12, borderWidth: 1, borderColor: C.border, padding: 14, gap: 4 };
  return onPress ? (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={`Receive transfer ${t.transfer_number}`} style={({ pressed }) => [style, pressed && { backgroundColor: C.primarySoft }]}>{body}</Pressable>
  ) : <View style={style}>{body}</View>;
}

function SendStock({ from, locations, onDone }: { from: Location; locations: Location[]; onDone: () => void }) {
  const api = useApi();
  const qc = useQueryClient();
  const allowsDecimal = useUnits();
  // stock can be sent to any branch, also one this person doesn't work at
  const everywhere = useQuery({ queryKey: ['locations', 'all'], queryFn: () => api.locations.listAll() });
  const others = (everywhere.data ?? locations).filter((l) => l.id !== from.id && l.is_active);
  const [to, setTo] = useState<number | null>(others.length === 1 ? others[0]!.id : null);
  const [lines, setLines] = useState<SendLine[]>([]);
  const ref = useRef(lines);
  ref.current = lines;
  const [now, setNow] = useState(false);
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [sent, setSent] = useState<StockTransfer | null>(null);
  const [key] = useState(uuid);

  async function add(pick: Pick): Promise<{ ok: boolean; message: string }> {
    if (!pick.p.track_inventory) return { ok: false, message: `Stock is not tracked for ${pickName(pick)}.` };
    let available = ref.current.find((l) => l.variantId === pick.v.id)?.available;
    if (available === undefined) {
      try {
        const page = await api.inventory.stockPage({ locationId: from.id, variantId: pick.v.id, pageSize: 1 });
        available = page.items[0]?.available_quantity ?? '0';
      } catch (e) {
        return { ok: false, message: errorMessage(e) };
      }
    }
    const next = sendOne(ref.current, pick, available, allowsDecimal(pick.v.unit_id));
    ref.current = next;
    setLines(next);
    const l = next.find((x) => x.variantId === pick.v.id)!;
    return { ok: true, message: `${l.name}: ${l.qty} to send (${formatQty(l.available)} here)` };
  }

  async function send() {
    if (!to) return setError('Choose where the stock is going.');
    setBusy(true);
    setError(null);
    try {
      const t = await api.inventory.sendTransfer({ from_location_id: from.id, to_location_id: to, notes: notes.trim() || null, items: sendItems(lines), idempotency_key: key, receive_now: now });
      for (const k of AFTER) void qc.invalidateQueries({ queryKey: [k] });
      setSent(t);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  if (sent) {
    return (
      <SafeAreaView style={s.screen} edges={['top', 'bottom']}>
        <Header title={`Transfer #${sent.transfer_number}`} />
        <View style={s.pad}>
          <Banner tone="success" testID="transfer-sent">
            {sent.status === 'received' ? `Moved to ${sent.to_location_name}.` : `Sent to ${sent.to_location_name}. It shows there as on its way until someone receives it.`}
          </Banner>
          <Button variant="primary" title="Done" onPress={onDone} />
        </View>
      </SafeAreaView>
    );
  }

  if (scanning) {
    return (
      <Scanner title="Scan what you are sending" hint="Each scan adds one." keepScanning repeatSameCode onClose={() => setScanning(false)}
        onCode={async (code) => { const r = await findByCode(api, code); return r.ok ? add(r.pick) : r; }} />
    );
  }

  const problems = lines.map(sendProblem);
  const valid = lines.length > 0 && problems.every((p) => !p) && !!to;
  return (
    <SafeAreaView style={s.screen} edges={['top', 'bottom']}>
      <Header title={`Send from ${from.name}`} left={<Button small variant="ghost" title="Back" disabled={busy} onPress={onDone} />} />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <FlatList
          contentContainerStyle={[s.pad, { paddingBottom: 24 }]}
          data={lines}
          keyExtractor={(l) => String(l.variantId)}
          keyboardShouldPersistTaps="handled"
          ListHeaderComponent={
            <View style={{ gap: 10 }}>
              <Choice label="Send to" options={others.map((l) => ({ id: l.id, name: l.name }))} value={to} onChange={setTo} />
              {error && <Banner tone="danger" testID="send-error">{error}</Banner>}
              <ProductSearch onPick={(p) => void add(p).then((r) => setError(r.ok ? null : r.message))} onScan={() => setScanning(true)} />
            </View>
          }
          renderItem={({ item: l, index }) => (
            <QtyRow testID="send-line" label="Quantity" name={l.name} value={l.qty} allowsDecimal={l.allowsDecimal}
              onChange={(q) => setLines(setSendQty(lines, l.variantId, q))} onStep={(by) => setLines(stepSend(lines, l.variantId, by))}
              sub={`${formatQty(l.available)} ${l.unit} here`} error={problems[index]} />
          )}
          ListFooterComponent={
            <View style={{ gap: 10, marginTop: 8 }}>
              <View style={s.spread}>
                <Text style={[s.text, { flex: 1 }]}>Already there (same building): receive it now</Text>
                <Switch value={now} onValueChange={setNow} accessibilityLabel="Receive it now" trackColor={{ false: C.border, true: C.primary }} thumbColor="#ffffff" />
              </View>
              <Field label="Notes" value={notes} onChangeText={setNotes} placeholder="e.g. Weekly restock" />
            </View>
          }
        />
        <View style={{ padding: 12, backgroundColor: C.surface, borderTopWidth: 1, borderTopColor: C.border }}>
          <Button variant="primary" title={now ? 'Move stock' : 'Send stock'} label="Send transfer" loading={busy} disabled={!valid} onPress={() => void send()} />
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function ReceiveTransfer({ id, location, onDone }: { id: number; location: Location; onDone: () => void }) {
  const api = useApi();
  const qc = useQueryClient();
  const t = useQuery({ queryKey: ['transfer', id], queryFn: () => api.inventory.transfer(id), staleTime: 0 });
  const [lines, setLines] = useState<ReceiveLine[] | null>(null);
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<StockTransfer | null>(null);

  if (t.isPending) return <Loading />;
  if (t.isError) return <SafeAreaView style={s.screen}><View style={s.pad}><Banner tone="danger">{errorMessage(t.error)}</Banner><Button title="Back" onPress={onDone} /></View></SafeAreaView>;
  const current = lines ?? receiveLinesFromTransfer(t.data);

  if (done) {
    const short = Number(done.quantity_short);
    return (
      <SafeAreaView style={s.screen} edges={['top', 'bottom']}>
        <Header title={`Transfer #${done.transfer_number} received`} />
        <View style={s.pad}>
          <Banner tone={short > 0 ? 'warn' : 'success'} testID="transfer-received">
            {short > 0 ? `Received into ${location.name}, ${formatQty(done.quantity_short)} short. The shortfall is recorded on the transfer.` : `Everything received into ${location.name}.`}
          </Banner>
          <Button variant="primary" title="Done" onPress={onDone} />
        </View>
      </SafeAreaView>
    );
  }

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const r = await api.inventory.receiveTransfer(id, { expected_version: t.data!.version, items: transferReceiptItems(current), notes: notes.trim() || null });
      for (const k of AFTER) void qc.invalidateQueries({ queryKey: [k] });
      setDone(r);
    } catch (e) {
      setError(errorMessage(e));
      void t.refetch();
    } finally {
      setBusy(false);
    }
  }

  return (
    <ReceiveList
      title={`Transfer #${t.data.transfer_number}`}
      intro={<Text style={s.muted}>From {t.data.from_location_name}{t.data.notes ? ` · ${t.data.notes}` : ''}</Text>}
      lines={current}
      setLines={setLines}
      error={error}
      busy={busy}
      submitTitle="Receive transfer"
      canSubmit={() => true}
      onSubmit={() => void submit()}
      onBack={onDone}
      footer={<Field label="Notes" value={notes} onChangeText={setNotes} placeholder="e.g. One bottle broken" />}
    />
  );
}
