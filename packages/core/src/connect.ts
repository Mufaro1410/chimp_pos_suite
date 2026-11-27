/** Where a device connects: the server's address and the shop (company) on it. */

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Accepts "192.168.1.5:3000", "localhost:3000" or a full URL; returns a clean origin or null. */
export function normalizeBaseUrl(input: string): string | null {
  let s = input.trim();
  if (!s) return null;
  if (!/^https?:\/\//i.test(s)) s = `http://${s}`;
  try {
    const u = new URL(s);
    if (!u.hostname) return null;
    return `${u.protocol}//${u.host}`;
  } catch {
    return null;
  }
}

/** True for addresses that only mean "this same computer", which a phone cannot reach. */
export function isLoopback(baseUrl: string): boolean {
  try {
    const h = new URL(baseUrl).hostname.replace(/^\[|\]$/g, '');
    return h === 'localhost' || h === '::1' || h.startsWith('127.');
  } catch {
    return false;
  }
}

/**
 * The text in the "connect a phone" QR code shown by the desktop app:
 * `chimppos://connect?server=http%3A%2F%2F192.168.1.5%3A3000&company=<uuid>`. Holds no secret: people
 * still sign in with their own password.
 */
export function connectCode(server: string, companyId: string): string {
  return `chimppos://connect?server=${encodeURIComponent(server)}&company=${encodeURIComponent(companyId)}`;
}

/** Reads a connect code; null when the text is not one (or is malformed). */
export function parseConnectCode(text: string): { baseUrl: string; companyId: string } | null {
  const m = /^chimppos:\/\/connect\?(.*)$/i.exec(text.trim());
  if (!m) return null;
  const q = new Map<string, string>();
  for (const part of m[1]!.split('&')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    try {
      q.set(part.slice(0, i), decodeURIComponent(part.slice(i + 1)));
    } catch {
      return null;
    }
  }
  const baseUrl = normalizeBaseUrl(q.get('server') ?? '');
  const companyId = q.get('company') ?? '';
  return baseUrl && UUID_RE.test(companyId) ? { baseUrl, companyId: companyId.toLowerCase() } : null;
}
