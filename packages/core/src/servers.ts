/** The hosted ChimpPOS server: the web app and the API (https://app.chimppos.com). */
export const CHIMPPOS_SERVER = 'https://app.chimppos.com';

/**
 * The server address a new install starts with: the hosted server in release builds, empty (or the
 * developer's own) in development builds, or whatever a build sets on purpose (`override`).
 */
export function defaultServer(opts: { dev: boolean; override?: string | null }): string {
  const o = opts.override?.trim();
  if (o) return o;
  return opts.dev ? '' : CHIMPPOS_SERVER;
}
