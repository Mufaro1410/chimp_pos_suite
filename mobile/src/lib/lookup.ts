import { NetworkError, errorMessage, type Api } from '@chimppos/core';
import { matchCode, sellable, type Pick } from './cart';

export type Lookup = { ok: true; pick: Pick } | { ok: false; message: string; /** the server could not be reached */ network?: boolean };

/** The one product a scanned or typed code names (barcode or SKU), or why there isn't one. */
export async function findByCode(api: Api, code: string): Promise<Lookup> {
  try {
    const page = await api.products.page({ search: code, pageSize: 10 });
    const pick = matchCode(sellable(page.items), code);
    if (pick) return { ok: true, pick };
    return { ok: false, message: page.items.length ? `More than one product matches “${code}”. Search for it instead.` : `No product has the code “${code}”.` };
  } catch (e) {
    return { ok: false, message: errorMessage(e), network: e instanceof NetworkError };
  }
}

export const pickName = ({ p, v }: Pick) => `${p.name}${v.name && v.name !== 'Default' ? ` ${v.name}` : ''}`;
