import { d, formatQty } from '@chimppos/core';
import { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { lineTotal, validDiscount, validLine, validPrice, validQty, type Line } from '../lib/cart';
import { Banner, Button, Card, Field, Header, s } from '../ui';

/** One cart line: how many, and (with permission) a lower price or money off. */
export function LineEditor({ line, canDiscount, money, onSave, onRemove, onBack }: {
  line: Line;
  canDiscount: boolean;
  money: (v: string) => string;
  onSave: (patch: { qty: string; unitPrice: string; discount: string }) => void;
  onRemove: () => void;
  onBack: () => void;
}) {
  const [qty, setQty] = useState(line.qty);
  const [price, setPrice] = useState(line.unitPrice);
  const [discount, setDiscount] = useState(line.discount);
  const draft: Line = { ...line, qty: qty.trim(), unitPrice: price.trim(), discount: discount.trim() };
  const name = `${line.name}${line.variantName && line.variantName !== 'Default' ? ` ${line.variantName}` : ''}`;
  return (
    <SafeAreaView style={s.screen} edges={['top', 'bottom']}>
      <Header title="Edit line" left={<Button small variant="ghost" title="Back" onPress={onBack} />} />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={s.pad} keyboardShouldPersistTaps="handled">
          <Text style={s.h2}>{name}</Text>
          <Text style={s.muted}>List price {money(line.listPrice)}{line.unit ? ` / ${line.unit}` : ''}</Text>
          <Card>
            <Field label="Quantity" value={qty} onChangeText={setQty} keyboardType={line.allowsDecimal ? 'decimal-pad' : 'number-pad'}
              error={validQty(draft) ? null : line.allowsDecimal ? 'Enter a quantity above zero.' : 'Whole numbers only.'} />
            {canDiscount ? (
              <>
                <Field label="Price each" value={price} onChangeText={setPrice} keyboardType="decimal-pad"
                  error={validPrice(draft) ? null : `Up to the list price, ${money(line.listPrice)}.`} />
                <Field label="Discount on this line" value={discount} onChangeText={setDiscount} keyboardType="decimal-pad" placeholder="0.00"
                  error={validDiscount(draft) ? null : 'Enter money off, e.g. 0.50, no more than the line value.'} hint="Money off the whole line." />
              </>
            ) : (
              <Text style={s.hint}>Your role cannot change prices or give discounts.</Text>
            )}
            {validLine(draft) && (
              <View style={s.spread}>
                <Text style={s.text}>Line total</Text>
                <Text style={[s.h2]} testID="line-total">{money(lineTotal(draft).toFixed(2))}</Text>
              </View>
            )}
          </Card>
          {validLine(draft) && d(draft.unitPrice).lt(d(line.listPrice)) && (
            <Banner tone="info">{formatQty(draft.qty)} × {money(draft.unitPrice)} instead of {money(line.listPrice)}.</Banner>
          )}
          <Button variant="primary" title="Save" disabled={!validLine(draft)} onPress={() => onSave({ qty: draft.qty, unitPrice: d(draft.unitPrice).toFixed(), discount: draft.discount && !d(draft.discount).isZero() ? d(draft.discount).toFixed(2) : '' })} />
          <Button variant="danger" title="Remove from sale" label={`Remove ${line.name}`} onPress={onRemove} />
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
