import type { HttpClient, Query } from './http';
import type { Page } from './types';

/**
 * The backend returns either a bare array (products, sales, stock…) or `{ items, limit, offset }`
 * (statements, users, reports) and never a total. We over-fetch one row to know whether a next page exists.
 */
export async function fetchPage<T>(
  http: HttpClient,
  path: string,
  query: Query,
  page: number,
  pageSize: number,
  signal?: AbortSignal,
): Promise<Page<T>> {
  const res = await http.get<T[] | { items: T[] }>(
    path,
    { ...query, limit: pageSize + 1, offset: page * pageSize },
    { signal },
  );
  const all = Array.isArray(res) ? res : res.items;
  return { items: all.slice(0, pageSize), page, pageSize, hasMore: all.length > pageSize };
}
