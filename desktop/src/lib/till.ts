import { useQuery } from '@tanstack/react-query';
import { useCallback, useState } from 'react';
import { useApi, useConfig } from './session';

/** Which cash register this computer is (a per-device setting, kept with the server/company config). */
const key = (companyId: string) => `chimppos.till.${companyId}`;

export function useTill() {
  const { companyId } = useConfig();
  const [registerId, setState] = useState<number | null>(() => {
    const v = localStorage.getItem(key(companyId));
    return v ? Number(v) : null;
  });
  const setRegisterId = useCallback((id: number | null) => {
    if (id === null) localStorage.removeItem(key(companyId));
    else localStorage.setItem(key(companyId), String(id));
    setState(id);
  }, [companyId]);
  return { registerId, setRegisterId };
}

export function useRegisters(enabled = true) {
  const api = useApi();
  return useQuery({ queryKey: ['registers'], queryFn: () => api.cash.registers(), enabled });
}

/** The open session of a register (null when closed). */
export function useOpenSession(registerId: number | null | undefined) {
  const api = useApi();
  return useQuery({
    queryKey: ['open-session', registerId],
    enabled: !!registerId,
    queryFn: () => api.cash.openSession(registerId!),
  });
}
