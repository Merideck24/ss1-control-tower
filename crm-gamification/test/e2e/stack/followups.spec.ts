/**
 * Seguimientos contra web + PostgreSQL: se crean desde Perfil 360 con el jugador precargado; si la respuesta se
 * pierde después de registrarse, reintentar desde el mismo formulario NO duplica (mismo request_id); queda en la
 * base y sigue ahí al recargar; resolver exige el resultado y vuelve al origen.
 */
import { expect, test } from '@playwright/test';
import pg from 'pg';
import { api, event } from '../lib/stack.ts';
import { main, open, uid } from './_main.ts';

test('Seguimiento: respuesta perdida → reintento sin duplicar → persiste tras recargar → resuelto con resultado', async ({ page }) => {
  const { base, dbUrl } = main();
  const p = uid('pfu');
  expect((await api(base, 'tenant_admin', 'POST', '/events', event('player.registered', p, { email_masked: 'f***@x.test', country: 'CO', locale: 'es', timezone: 'America/Bogota' }, `${p}-1`))).status).toBeLessThan(300);
  await open(page, base, 'perfil-360', 'support', `&jugador=${p}`);
  await page.click('[data-fu-new]');
  await expect(page.locator('#fuform [name="player_id"]')).toHaveValue(p);
  // la primera respuesta se pierde DESPUÉS de que el servidor registró el seguimiento
  let lost = 0;
  await page.route('**/api/followups', async (route) => {
    if (route.request().method() === 'POST' && lost === 0) { lost++; await route.fetch(); return route.abort('connectionreset'); }
    return route.continue();
  });
  await page.fill('#fuform [name="title"]', 'Llamar por el depósito revertido');
  await page.click('#fuform [type="submit"]');
  await expect(page.locator('#fuout')).not.toBeEmpty({ timeout: 15_000 });
  await expect(page.locator('#fuform [name="title"]'), 'lo escrito no se pierde').toHaveValue('Llamar por el depósito revertido');
  await page.click('#fuform [type="submit"]');
  await expect(page.locator('.fu-created')).toContainText(/Seguimiento creado/, { timeout: 15_000 });
  await page.unroute('**/api/followups');
  const listed = (await api(base, 'support', 'GET', `/followups?player=${p}&status=all`)).body.items as { id: string }[];
  expect(listed, 'un solo seguimiento aunque hubo dos envíos').toHaveLength(1);
  // en la base (no solo en memoria)
  const db = new pg.Client({ connectionString: dbUrl }); await db.connect();
  try {
    await expect.poll(async () => Number((await db.query(`SELECT count(*) FROM gamification_definitions WHERE kind = 'followup' AND definition->>'player_id' = $1`, [p])).rows[0].count), { timeout: 10_000 }).toBe(1);
  } finally { await db.end(); }
  // recargar: sigue en Seguimientos con el jugador
  await open(page, base, 'seguimientos', 'support', `&jugador=${p}`);
  await page.reload(); await page.waitForSelector('#fulist');
  await expect(page.locator('#fulist')).toContainText('Llamar por el depósito revertido');
  // resolver exige resultado; después aparece en resueltos con su resultado
  await page.click('#fulist [data-fu-act="resolve"]');
  await expect(page.locator('#fulist [data-fu-act="resolve"]')).toBeVisible();
  await page.fill('#fulist [data-fu-out]', 'Contactado: depósito acreditado de nuevo');
  await page.click('#fulist [data-fu-act="resolve"]');
  await expect.poll(async () => ((await api(base, 'support', 'GET', `/followups?player=${p}&status=done`)).body.items as unknown[]).length).toBe(1);
  // volver al origen: el perfil del jugador
  await page.click('[data-fu-st="done"]');
  await page.click('#fulist [data-fu-player]');
  await expect(page).toHaveURL(new RegExp(`jugador=${p}`));
});
