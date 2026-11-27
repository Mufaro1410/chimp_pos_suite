/**
 * Stock count: scan each item on the shelf (each scan counts one) or type the number counted, review the
 * differences, post. The count is kept on the phone until posted, so closing the app loses nothing.
 * Counting is blind: what the system expected is shown only on the review screen.
 */
import { d, errorMessage, formatQty, uuid, type Location, type StockCount } from '@chimppos/core';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { FlatList, KeyboardAvoidingView, Platform, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Scanner } from '../../components/Scanner';
import { ProductSearch, QtyRow } from '../../components/StockUi';
import type { Pick } from '../../lib/cart';
import { findByCode, pickName } from '../../lib/lookup';
import { countItems, countLineOk, countOne, countSummary, removeCount, reviewOrder, setCounted, stepCounted, variance, type CountLine } from '../../lib/stock';
import { useUnits } from '../../lib/till';
import { settings } from '../../platform';
import { useApi, useConfig, useMoneyIn } from '../../session';
import { Banner, Button, C, Card, Field, Header, Loading, s } from '../../ui';

interface Draft { key: string; lines: CountLine[]; notes: string }

export function CountScreen({ location, onBack }: { location: Location; onBack: () => void }) {
  const api = useApi();
  const qc = useQueryClient();
  const [config] = useConfig();
  const allowsDecimal = useUnits();
  const money = useMoneyIn();
  const storeKey = `chimppos.mobile.count.${config.companyId}.${location.id}`;

  const [draft, setDraft] = useState<Draft | null>(null);
  const draftRef = useRef<Draft | null>(null);
  draftRef.current = draft;
  const [phase, setPhase] = useState<'count' | 'scan' | 'review'>('count');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [posted, setPosted] = useState<StockCount | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  // pick up a count left unfinished on this phone
  useEffect(() => {
    void settings.get(storeKey).then((raw) => {
      try {
        const saved = raw ? (JSON.parse(raw) as Draft) : null;
        setDraft(saved && Array.isArray(saved.lines) && saved.key ? saved : { key: uuid(), lines: [], notes: '' });
      } catch {
        setDraft({ key: uuid(), lines: [], notes: '' });
      }
    });
  }, [storeKey]);

  function update(next: Draft) {
    setDraft(next);
    draftRef.current = next;
    void settings.set(storeKey, JSON.stringify(next));
  }
  const setLines = (f: (ls: CountLine[]) => CountLine[]) => draftRef.current && update({ ...draftRef.current, lines: f(draftRef.current.lines) });

  async function add(pick: Pick): Promise<{ ok: boolean; message: string }> {
    if (!pick.p.track_inventory) return { ok: false, message: `Stock is not tracked for ${pickName(pick)}.` };
    const cur = draftRef.current;
    if (!cur) return { ok: false, message: 'One moment…' };
    let system = cur.lines.find((l) => l.variantId === pick.v.id)?.system;
    if (system === undefined) {
      try {
        const page = await api.inventory.stockPage({ locationId: location.id, variantId: pick.v.id, pageSize: 1 });
        system = page.items[0]?.quantity_on_hand ?? '0';
      } catch (e) {
        return { ok: false, message: errorMessage(e) };
      }
    }
    const next = countOne(draftRef.current!.lines, pick, system, allowsDecimal(pick.v.unit_id));
    update({ ...draftRef.current!, lines: next });
    const line = next.find((l) => l.variantId === pick.v.id)!;
    return { ok: true, message: `${pickName(pick)}: ${line.counted} counted` };
  }

  async function post() {
    if (!draft) return;
    setBusy(true);
    setError(null);
    try {
      const c = await api.inventory.postCount({ location_id: location.id, notes: draft.notes.trim() || null, items: countItems(draft.lines), idempotency_key: draft.key });
      await settings.remove(storeKey);
      for (const k of ['stock', 'movements', 'dashboard', 'report', 'alerts']) void qc.invalidateQueries({ queryKey: [k] });
      setPosted(c);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  function discard() {
    void settings.remove(storeKey);
    update({ key: uuid(), lines: [], notes: '' });
    setPhase('count');
    setConfirmDiscard(false);
  }

  if (!draft) return <Loading />;

  if (posted) {
    return (
      <SafeAreaView style={s.screen} edges={['top', 'bottom']}>
        <Header title={`Count #${posted.count_number} posted`} />
        <ScrollView contentContainerStyle={s.pad}>
          <Banner tone="success" testID="count-posted">
            {posted.item_count} product{posted.item_count === 1 ? '' : 's'} counted at {posted.location_name}. {posted.items_with_variance === 0 ? 'Everything matched.' : `${posted.items_with_variance} differed; stock has been corrected.`}
          </Banner>
          {posted.items_with_variance > 0 && (
            <Card>
              <View style={s.spread}><Text style={s.h2}>Difference at cost</Text><Text style={s.h2} testID="count-value">{money(posted.variance_value)}</Text></View>
              {posted.items.filter((i) => !d(i.variance).isZero()).map((i) => (
                <View key={i.id} style={s.spread}>
                  <Text style={[s.text, { flex: 1 }]} numberOfLines={1}>{i.product_name}{i.variant_name !== 'Default' ? ` ${i.variant_name}` : ''}</Text>
                  <Text style={[s.text, { color: d(i.variance).lt(0) ? C.danger : C.success, fontWeight: '600' }]}>{d(i.variance).gt(0) ? '+' : ''}{formatQty(i.variance)} → {formatQty(i.quantity_after)}</Text>
                </View>
              ))}
            </Card>
          )}
        </ScrollView>
        <View style={[s.row, { padding: 12 }]}>
          <Button style={{ flex: 1 }} title="Back to stock" onPress={onBack} />
          <Button style={{ flex: 1 }} variant="primary" title="New count" onPress={() => { setPosted(null); update({ key: uuid(), lines: [], notes: '' }); setPhase('count'); }} />
        </View>
      </SafeAreaView>
    );
  }

  if (phase === 'scan') {
    return (
      <Scanner
        title={`Count at ${location.name}`}
        hint="Each scan counts one. Scan every item, then press Done."
        keepScanning
        repeatSameCode
        onClose={() => setPhase('count')}
        onCode={async (code) => {
          const r = await findByCode(api, code);
          return r.ok ? add(r.pick) : r;
        }}
      />
    );
  }

  const sum = countSummary(draft.lines);

  if (phase === 'review') {
    const lines = reviewOrder(draft.lines);
    return (
      <SafeAreaView style={s.screen} edges={['top', 'bottom']}>
        <Header title="Check the count" left={<Button small variant="ghost" title="Back" disabled={busy} onPress={() => setPhase('count')} />} />
        <FlatList
          contentContainerStyle={s.pad}
          data={lines}
          keyExtractor={(l) => String(l.variantId)}
          ListHeaderComponent={
            <View style={{ gap: 10 }}>
              {error && <Banner tone="danger">{error}</Banner>}
              <Banner tone={sum.withVariance ? 'warn' : 'success'} testID="count-review-summary">
                {sum.withVariance === 0 ? `All ${sum.products} products match the system.` : `${sum.withVariance} of ${sum.products} products differ from the system (${money(sum.value.toFixed(2))} at cost). Recount any that look wrong before posting.`}
              </Banner>
            </View>
          }
          renderItem={({ item: l }) => {
            const v = variance(l);
            return (
              <View style={[{ backgroundColor: C.surface, borderRadius: 10, borderWidth: 1, borderColor: v.isZero() ? C.border : C.warn, padding: 12, gap: 4 }]} testID="count-review-line">
                <Text style={[s.text, { fontWeight: '600' }]}>{l.name}</Text>
                <View style={s.spread}>
                  <Text style={s.muted}>Counted {formatQty(l.counted)} · system {formatQty(l.system)}</Text>
                  <Text style={[s.text, { fontWeight: '700', color: v.isZero() ? C.success : v.lt(0) ? C.danger : C.warn }]}>{v.isZero() ? 'OK' : `${v.gt(0) ? '+' : ''}${v.toFixed()}`}</Text>
                </View>
              </View>
            );
          }}
          ListFooterComponent={<Field label="Notes" value={draft.notes} onChangeText={(t) => update({ ...draft, notes: t })} placeholder="e.g. Month-end count, front shelves" />}
        />
        <View style={{ padding: 12 }}>
          <Button variant="primary" title="Post count" loading={busy} onPress={() => void post()} />
          <Text style={[s.hint, { textAlign: 'center', marginTop: 6 }]}>Stock changes by the difference; sales made while counting are kept.</Text>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={s.screen} edges={['top', 'bottom']}>
      <Header title={`Count · ${location.name}`} left={<Button small variant="ghost" title="Back" onPress={onBack} />}
        right={draft.lines.length ? <Button small variant="ghost" title="Discard" label="Discard count" onPress={() => setConfirmDiscard(true)} /> : undefined} />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={{ padding: 12, gap: 8, backgroundColor: C.surface, borderBottomWidth: 1, borderBottomColor: C.border }}>
          <ProductSearch onPick={(p) => void add(p).then((r) => setError(r.ok ? null : r.message))} onScan={() => setPhase('scan')} />
          {error && <Banner tone="danger">{error}</Banner>}
          {confirmDiscard && (
            <View style={{ gap: 8 }}>
              <Banner tone="warn">Throw away this count of {draft.lines.length} product{draft.lines.length === 1 ? '' : 's'}? Stock will not change.</Banner>
              <View style={s.row}>
                <Button style={{ flex: 1 }} title="Keep counting" onPress={() => setConfirmDiscard(false)} />
                <Button style={{ flex: 1 }} variant="danger" title="Throw away" onPress={discard} />
              </View>
            </View>
          )}
        </View>
        <FlatList
          style={{ flex: 1 }}
          contentContainerStyle={{ padding: 12, gap: 8, flexGrow: 1 }}
          data={draft.lines}
          keyExtractor={(l) => String(l.variantId)}
          keyboardShouldPersistTaps="handled"
          ListEmptyComponent={
            <View style={s.center}>
              <Text style={s.h2}>Nothing counted yet</Text>
              <Text style={[s.muted, { textAlign: 'center', marginTop: 6 }]}>Scan each item on the shelf: every scan counts one. Or search, then type how many there are.</Text>
            </View>
          }
          renderItem={({ item: l }) => (
            <QtyRow
              testID="count-line"
              label="Counted"
              name={l.name}
              value={l.counted}
              allowsDecimal={l.allowsDecimal}
              onChange={(q) => setLines((ls) => setCounted(ls, l.variantId, q))}
              onStep={(by) => setLines((ls) => stepCounted(ls, l.variantId, by))}
              sub={l.unit || undefined}
              right={<Button small variant="ghost" title="Remove" label={`Remove ${l.name}`} onPress={() => setLines((ls) => removeCount(ls, l.variantId))} />}
              error={countLineOk(l) ? null : l.allowsDecimal ? 'Enter how many (0 or more).' : 'Whole numbers only.'}
            />
          )}
        />
        <View style={{ padding: 12, gap: 6, backgroundColor: C.surface, borderTopWidth: 1, borderTopColor: C.border }}>
          <Button variant="primary" title={`Review ${sum.products} product${sum.products === 1 ? '' : 's'}`} label="Review count" disabled={!sum.valid} onPress={() => { setError(null); setPhase('review'); }} />
          {draft.lines.length > 0 && <Text style={[s.hint, { textAlign: 'center' }]}>Saved on this phone until you post it.</Text>}
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
