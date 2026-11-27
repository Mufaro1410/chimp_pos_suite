import { P } from '@chimppos/core';
import { useQuery } from '@tanstack/react-query';
import { useApi, useAuth, useConfig } from '../session';

/** This phone's register (if any), its open shift, and the stock location sales come out of. */
export function useTill() {
  const api = useApi();
  const { can } = useAuth();
  const [config] = useConfig();
  const registers = useQuery({ queryKey: ['registers'], queryFn: () => api.cash.registers(), enabled: can(P.cashView) });
  const locations = useQuery({ queryKey: ['locations'], queryFn: () => api.locations.list(), staleTime: 5 * 60_000 });
  const register = (registers.data ?? []).find((r) => r.id === config.registerId && r.is_active) ?? null;
  const session = useQuery({
    queryKey: ['open-session', register?.id],
    enabled: !!register,
    queryFn: () => api.cash.openSession(register!.id),
    refetchInterval: 60_000,
  });
  const active = (locations.data ?? []).filter((l) => l.is_active);
  const locationId = register?.location_id ?? active.find((l) => l.id === config.locationId)?.id ?? active.find((l) => l.is_default)?.id ?? active[0]?.id ?? null;
  const location = active.find((l) => l.id === locationId) ?? null;
  return { registers, locations, register, session, cashOpen: !!session.data, locationId, location };
}

/** Units that allow fractions (kg, litre): the rest are sold in whole numbers. */
export function useUnits() {
  const api = useApi();
  const q = useQuery({ queryKey: ['units'], queryFn: () => api.units.list(), staleTime: 10 * 60_000 });
  return (unitId: number) => q.data?.find((u) => u.id === unitId)?.allows_decimal ?? true;
}
