// Cash registers can be switched off (not while a shift is open) and back on. A switched-off register
// cannot open a shift and stops being this computer's till.
//   node e2e/registers.mjs   (backend running; `npx vite build` done)
import { T, api, finish, newShop, nav, openAs, section, shot, startBrowser, step } from './harness.mjs';

const { companyId, token } = await newShop('Register Shop');
const loc = (await api('/locations', { token }))[0].id;
const till = await api('/cash-registers', { method: 'POST', token, body: { location_id: loc, code: 'T1', name: 'Front counter' } });
await api('/cash-registers', { method: 'POST', token, body: { location_id: loc, code: 'T2', name: 'Old till' } });

await startBrowser();
const page = await openAs(companyId, 'owner');
await page.evaluate(([c, id]) => localStorage.setItem(`chimppos.till.${c}`, String(id)), [companyId, till.id]);
await page.reload();
await page.locator('aside').waitFor(T);

section('Switching a register off');
await step('a register with an open shift has no "Switch off" button', async () => {
  await nav('Cash registers');
  await page.getByRole('tab', { name: /Front counter/ }).click();
  await page.getByRole('button', { name: 'Open shift' }).click();
  await page.getByRole('dialog').getByLabel('Opening float').fill('20');
  await page.getByRole('dialog').getByRole('button', { name: 'Open shift' }).click();
  await page.getByRole('button', { name: 'Close shift' }).waitFor(T);
  if (await page.getByRole('button', { name: 'Switch off…' }).count()) throw new Error('offered while the shift is open');
});
await step('"Old till" is switched off after a confirmation', async () => {
  await page.getByRole('tab', { name: /Old till/ }).click();
  await page.getByRole('button', { name: 'Switch off…' }).click();
  await page.getByText(/Switch off Old till\?/).waitFor(T);
  await page.getByRole('button', { name: 'Switch off', exact: true }).click();
  await page.getByRole('tab', { name: /Old till.*Switched off/ }).waitFor(T);
  await page.getByText('This register is switched off').waitFor(T);
  if (await page.getByRole('button', { name: 'Open shift' }).count()) throw new Error('a shift can still be opened');
  await shot('G1-register-off');
});
await step('this computer’s till stops using a register that is switched off', async () => {
  const s = await api(`/cash-registers/${till.id}/sessions/open`, { token });
  const sum = await api(`/cash-sessions/${s.id}/summary`, { token });
  await api(`/cash-sessions/${s.id}/close`, { method: 'POST', token, body: { closing_cash_count: sum.calculated_expected_cash, idempotency_key: crypto.randomUUID() } });
  await page.reload();
  await page.getByRole('tab', { name: /Front counter.*This computer/ }).click();
  await page.getByRole('button', { name: 'Switch off…' }).click();
  await page.getByRole('button', { name: 'Switch off', exact: true }).click();
  await page.getByRole('tab', { name: /Front counter.*Switched off/ }).waitFor(T);
  if (await page.getByRole('tab', { name: /This computer/ }).count()) throw new Error('still this computer’s till');
});

section('Switching it back on');
await step('"Switch back on" and a shift can be opened again', async () => {
  await page.getByRole('tab', { name: /Old till/ }).click();
  await page.getByRole('button', { name: 'Switch back on' }).click();
  await page.getByRole('tab', { name: /Old till.*Closed/ }).waitFor(T);
  await page.getByRole('button', { name: 'Open shift' }).waitFor(T);
});

await finish();
