import { P, TIMING, type CashRegister, type Location } from '@chimppos/core';
import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import { useApi, useAuth, useConfig, useOffline } from '../session';

/**
 * This phone's register (if any), its open shift, and the stock location sales come out of. Without a
 * connection the phone's own copy answers: the registers and locations it last saw, and whether the
 * register's shift was open then.
 */
export function useTill(opts: { watchShift?: boolean } = {}) {
  const api = useApi();
  const { can } = useAuth();
  const [config] = useConfig();
  const off = useOffline();
  const cat = off.engine.getCatalog();
  const registers = useQuery({ queryKey: ['registers'], queryFn: () => api.cash.registers(), enabled: can(P.cashView) });
  const locations = useQuery({ queryKey: ['locations'], queryFn: () => api.locations.list(), staleTime: 5 * 60_000 });
  const registerList: CashRegister[] = registers.data ?? (Object.values(cat.registers) as CashRegister[]);
  const locationList: Location[] = locations.data ?? (Object.values(cat.locations) as Location[]);
  const register = registerList.find((r) => r.id === config.registerId && r.is_active) ?? null;
  const session = useQuery({
    queryKey: ['open-session', register?.id],
    enabled: !!register,
    queryFn: () => api.cash.openSession(register!.id),
    // re-checked only while the Sell tab is showing (the till passes watchShift)
    refetchInterval: opts.watchShift ? TIMING.shiftCheck : false,
  });
  // remember the shift for when the connection drops
  useEffect(() => {
    if (register && session.isSuccess) off.engine.noteShift(register.id, !!session.data);
  }, [register, session.isSuccess, session.data, off.engine]);
  const cashOpen = register ? (session.isSuccess && off.online ? !!session.data : off.shifts[register.id] ?? false) : false;
  const active = locationList.filter((l) => l.is_active);
  const locationId = register?.location_id ?? active.find((l) => l.id === config.locationId)?.id ?? active.find((l) => l.is_default)?.id ?? active[0]?.id ?? null;
  const location = active.find((l) => l.id === locationId) ?? null;
  return { registers, locations, registerList, locationList, register, session, cashOpen, locationId, location };
}

/** Units that allow fractions (kg, litre): the rest are sold in whole numbers. */
export function useUnits() {
  const api = useApi();
  const off = useOffline();
  const q = useQuery({ queryKey: ['units'], queryFn: () => api.units.list(), staleTime: 10 * 60_000 });
  const units = q.data ?? off.engine.getCatalog().units;
  return (unitId: number) => units.find((u) => u.id === unitId)?.allows_decimal ?? true;
}
