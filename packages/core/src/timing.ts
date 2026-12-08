/**
 * How often the apps talk to the server, in one place. Change a number here and every app that
 * uses it follows (the desktop, web and phone apps all read these).
 *
 * An idle phone on the till (Sell tab showing) makes about 40–50 requests an hour with these values:
 * the catalogue refresh (1 request every 5 min), the shift check (1 every 5 min), the server check
 * only when nothing else reached the server for 2 minutes, exchange rates every 30 min, and the
 * sign-in renewal about every 48 min. In the background the phone makes none.
 */
const DEFAULTS = {
  /** Offline engine round: send sales made offline, then refresh or check if due. */
  engineTick: 60_000,
  /** Refresh the till's local copy of products, prices, stock, registers and VAT rates. */
  catalogRefresh: 5 * 60_000,
  /** Online: check the server is still there only after this long without any other contact. */
  serverCheckWhenIdle: 2 * 60_000,
  /** Data on the page you open is reloaded if it is older than this. */
  pageDataFresh: 45_000,
  /** Phone till: is this register's shift open (only while the Sell tab is showing). */
  shiftCheck: 5 * 60_000,
  /** Exchange rates (a changed rate is also caught at checkout). */
  currencies: 30 * 60_000,
  /** Phone Overview figures, while that tab is showing. */
  overview: 5 * 60_000,
  /** Desktop/web Dashboard, while it is open. */
  dashboard: 60_000,
  /** Fiscalisation page status, while it is open. */
  fiscalStatus: 2 * 60_000,
  /** Shift totals (Cash registers page, phone shift screen), while open. */
  shiftTotals: 3 * 60_000,
};

export type Timing = typeof DEFAULTS;

/**
 * The values in use: the defaults above, except where the page set `globalThis.__CHIMPPOS_TIMING__`
 * before the app loaded (the browser test suites do, to run at the old, faster pace).
 */
export const TIMING: Readonly<Timing> = Object.freeze({
  ...DEFAULTS,
  ...((globalThis as { __CHIMPPOS_TIMING__?: Partial<Timing> }).__CHIMPPOS_TIMING__ ?? {}),
});
