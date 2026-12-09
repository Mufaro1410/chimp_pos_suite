/** Which branch the Reports and Dashboard pages show, remembered on this computer. */
import { type Location } from '@chimppos/core';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { SelectField } from '../ui';
import { useLocations, useShopBasics } from './hooks';
import { useApi } from './session';

const key = (company: string) => `chimppos.reportBranch.${company}`;

export interface ReportBranch {
  /** The chosen branch, or undefined for all (the server then limits staff to their own branches). */
  branch: number | undefined;
  setBranch: (id: number | undefined) => void;
  /** The branches this user can choose from. */
  branches: Location[];
  /** True when the user works at only some of the shop's branches. */
  limited: boolean;
  name: (id: number | null | undefined) => string;
}

export function useReportBranch(): ReportBranch {
  const api = useApi();
  const company = useShopBasics()?.id ?? '';
  const mine = useLocations().data ?? [];
  const all = useQuery({ queryKey: ['locations', 'all'], queryFn: () => api.locations.listAll(), staleTime: 5 * 60_000 }).data;
  const [stored, setStored] = useState<number | undefined>(() => {
    try {
      const v = company ? localStorage.getItem(key(company)) : null;
      return v ? Number(v) : undefined;
    } catch {
      return undefined;
    }
  });
  const branches = mine.filter((l) => l.is_active || l.id === stored);
  // a remembered branch this user can no longer see (or that was closed) falls back to all
  const branch = stored !== undefined && mine.some((l) => l.id === stored) ? stored : undefined;
  const setBranch = (id: number | undefined) => {
    setStored(id);
    try {
      if (id === undefined) localStorage.removeItem(key(company));
      else localStorage.setItem(key(company), String(id));
    } catch {
      /* storage blocked: the choice lasts until the page closes */
    }
  };
  const byId = new Map([...(all ?? []), ...mine].map((l) => [l.id, l.name]));
  return {
    branch, setBranch, branches,
    limited: !!all && all.length > mine.length,
    name: (id) => (id == null ? '—' : byId.get(id) ?? `Branch ${id}`),
  };
}

/** The Branch drop-down: shown only when there is more than one branch to choose from. */
export function BranchPicker({ rb }: { rb: ReportBranch }) {
  if (rb.branches.length < 2) return null;
  return (
    <SelectField label="Branch" className="branch-picker" value={rb.branch ?? ''} onChange={(e) => rb.setBranch(e.target.value ? Number(e.target.value) : undefined)}>
      <option value="">{rb.limited ? 'All my branches' : 'All branches'}</option>
      {rb.branches.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
    </SelectField>
  );
}
