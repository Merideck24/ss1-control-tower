/**
 * Campaña guiada contra web + PostgreSQL: el borrador se guarda en cada paso y se retoma tras RECARGAR la página
 * (no es memoria del navegador); construir dos veces no crea dos recorridos.
 */
import { expect, test } from '@playwright/test';
import { api } from '../lib/stack.ts';
import { main, open, uid } from './_main.ts';

test('Campaña guiada: el borrador sobrevive a la recarga y el reintento de construir no duplica', async ({ page }) => {
  const { base } = main();
  const name = `Reactivar ${uid('e2e')}`;
  await open(page, base, 'campanas', 'crm_analyst');
  await page.fill('#cw-name', name); await page.selectOption('#cw-objective', 'reactivation');
  await page.click('#cwiz [type="submit"]');
  await expect(page).toHaveURL(/campana=cmp_/, { timeout: 15_000 });
  await page.waitForSelector('#cwRules');
  await page.click('#cwiz [type="submit"]'); // audiencia: todos
  await page.waitForSelector('#cw-channel'); await page.selectOption('#cw-channel', 'inapp');
  await page.click('#cwiz [type="submit"]');
  await page.waitForSelector('#cw-template');
  // recargar: el borrador viene de la base
  await page.reload(); await page.waitForSelector('#cw-template', { timeout: 60_000 });
  await expect(page.locator('.stepper [aria-current="step"]')).toContainText('Mensaje');
  await expect(page.locator('h2').first()).toContainText(name);
  const id = new URL(page.url().replace('#/', '')).searchParams.get('campana')!;
  // completar por API y construir dos veces
  expect((await api(base, 'crm_analyst', 'POST', '/campaigns', { id, template: 'welcome_message', schedule: { trigger_event: 'player.login', delay_hours: 0 }, measure: { event: 'deposit.settled', horizon_days: 14, control_group_pct: 10 }, step: 'preview' })).status).toBe(200);
  const b1 = await api(base, 'crm_analyst', 'POST', `/campaigns/${id}/build`);
  const b2 = await api(base, 'crm_analyst', 'POST', `/campaigns/${id}/build`);
  expect(b1.status).toBe(200);
  expect(b2.body.journey.id).toBe(b1.body.journey.id);
  const js = (await api(base, 'crm_analyst', 'GET', '/journeys')).body as { id: string }[];
  expect(js.filter((j) => j.id === b1.body.journey.id)).toHaveLength(1);
  await page.reload(); await expect(page.locator('[data-cw-journey]')).toBeVisible({ timeout: 60_000 });
});
