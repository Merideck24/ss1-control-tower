/**
 * Canje del jugador contra web + PostgreSQL: si la respuesta se pierde después de registrarse, el botón queda en
 * «Reintentar canje» y el reintento usa la misma clave → un solo canje y un solo cobro; el recibo aparece solo cuando
 * el servidor confirmó; tras recargar el canje sigue en «Mis canjes» con su referencia.
 */
import { expect, test } from '@playwright/test';
import pg from 'pg';
import { api, event } from '../lib/stack.ts';
import { main, open, uid } from './_main.ts';

test('Canje: respuesta perdida → reintento sin cobrar dos veces → recibo → persiste tras recargar', async ({ page }) => {
  const { base, dbUrl } = main();
  const p = uid('prd');
  const send = async (type: string, payload: Record<string, unknown>, n: number) => expect((await api(base, 'tenant_admin', 'POST', '/events', event(type, p, payload, `${p}-${n}`))).status).toBeLessThan(300);
  await send('player.registered', { email_masked: 'r***@x.test', country: 'CO', locale: 'es', timezone: 'America/Bogota' }, 1);
  await send('rg.status_changed', { status: 'none' }, 2);
  await send('player.verified', { kyc_status: 'verified' }, 3);
  expect((await api(base, 'tenant_admin', 'POST', `/players/${p}/coins`, { amount: 1000, reason: 'Saldo de prueba e2e', request_id: `adj-${p}` })).status).toBeLessThan(300);
  // artículo propio de la prueba (la pila con PostgreSQL no trae la tienda sembrada de la demo)
  expect((await api(base, 'tenant_admin', 'POST', '/gamification/store/items', { id: `it_${p}`.slice(0, 40), name: 'Camiseta e2e', price_coins: 300, stock: 5, per_player_limit: 2, active: true, reward: { xp: 10 } })).status).toBe(201);
  await open(page, base, 'fidelidad', 'tenant_admin');
  await page.fill('#lpq', p); await page.press('#lpq', 'Enter');
  const item = `it_${p}`.slice(0, 40);
  await page.waitForSelector(`[data-redeem="${item}"]`, { timeout: 30_000 });
  await expect(page.locator('[data-receipt]'), 'sin recibo antes de canjear').toHaveCount(0);
  let lost = 0;
  await page.route('**/api/gamification/store/redeem', async (route) => {
    if (route.request().method() === 'POST' && lost === 0) { lost++; await route.fetch(); return route.abort('connectionreset'); }
    return route.continue();
  });
  await page.click(`[data-redeem="${item}"]`);
  await expect(page.locator(`[data-redeem="${item}"]`)).toHaveText('Reintentar canje', { timeout: 15_000 });
  await expect(page.locator('#flash')).toContainText(/no se cobrará dos veces/);
  await expect(page.locator('[data-receipt]'), 'sin confirmación hasta que el servidor responde').toHaveCount(0);
  await page.click(`[data-redeem="${item}"]`);
  await expect(page.locator('[data-receipt]')).toContainText(/Recibo de canje/, { timeout: 15_000 });
  await page.unroute('**/api/gamification/store/redeem');
  const view = (await api(base, 'tenant_admin', 'GET', `/players/${p}`)).body as { gamification: { redemptions: { request_id: string }[]; coins: number } };
  expect(view.gamification.redemptions, 'un solo canje aunque hubo dos envíos').toHaveLength(1);
  const ref = view.gamification.redemptions[0].request_id;
  await expect(page.locator('[data-receipt]')).toContainText(ref);
  const db = new pg.Client({ connectionString: dbUrl }); await db.connect();
  try {
    await expect.poll(async () => Number((await db.query("SELECT count(*) FROM gamification_progress WHERE kind = 'store_redemption' AND player_id = $1", [p])).rows[0].count), { timeout: 10_000 }).toBe(1);
  } finally { await db.end(); }
  // recargar: el canje sigue en «Mis canjes» con la misma referencia
  await page.reload(); await page.waitForSelector('#lpq', { timeout: 60_000 });
  await page.fill('#lpq', p); await page.press('#lpq', 'Enter');
  await page.waitForSelector('[data-receipts]', { timeout: 30_000 });
  await expect(page.locator('[data-receipt-row]')).toHaveCount(1);
  await page.click('[data-receipts] summary');
  await expect(page.locator('[data-receipt-row]')).toContainText(ref);
});
