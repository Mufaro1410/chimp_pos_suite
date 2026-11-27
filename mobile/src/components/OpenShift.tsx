import { P, d, errorMessage, isDecimalString } from '@chimppos/core';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Text } from 'react-native';
import { useTill } from '../lib/till';
import { useApi, useAuth, useCurrencies } from '../session';
import { Banner, Button, Field, s } from '../ui';

/** Opens the register's shift with the float counted in each currency. */
export function OpenShift() {
  const api = useApi();
  const qc = useQueryClient();
  const { can } = useAuth();
  const till = useTill();
  const cur = useCurrencies();
  const [float, setFloat] = useState('');
  const [others, setOthers] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const open = useMutation({
    mutationFn: () => api.cash.open(till.register!.id, {
      opening_float: d(float || 0).toFixed(),
      currency_floats: Object.entries(others).filter(([, v]) => v.trim()).map(([currency_code, amount]) => ({ currency_code, amount: d(amount).toFixed() })),
    }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['open-session'] });
      setFloat('');
      setOthers({});
    },
    onError: (e) => setError(errorMessage(e)),
  });
  if (!till.register) return null;
  if (!can(P.cashOpen)) return <Text style={s.muted}>{till.register.name} is closed, and your role cannot open it. Ask a manager.</Text>;
  return (
    <>
      <Text style={s.muted}>{till.register.name} is closed. Count the cash in the drawer to open it.</Text>
      {error && <Banner tone="danger">{error}</Banner>}
      <Field label={`Opening float (${cur.base})`} value={float} onChangeText={setFloat} keyboardType="decimal-pad" placeholder="0.00" />
      {cur.sellable.map((c) => (
        <Field key={c.currency_code} label={`Opening float (${c.currency_code})`} value={others[c.currency_code] ?? ''} keyboardType="decimal-pad" placeholder="0.00"
          onChangeText={(v) => setOthers((o) => ({ ...o, [c.currency_code]: v }))} />
      ))}
      <Button variant="primary" title="Open shift" loading={open.isPending} onPress={() => {
        setError(null);
        for (const v of [float, ...Object.values(others)]) {
          if (v.trim() && !isDecimalString(v.trim(), 2)) return setError('Enter amounts in units and cents, e.g. 20 or 20.50.');
        }
        open.mutate();
      }} />
    </>
  );
}
