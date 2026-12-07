/**
 * Recorridos del operador contra la pila real (web + worker + PostgreSQL de prueba):
 *  · Perfil 360 → seguimiento con el jugador; la primera respuesta se pierde en la red (la petición llega
 *    al servidor) y el reintento con la misma Idempotency-Key no duplica;
 *  · el seguimiento sigue tras recargar y vuelve al jugador con «Ver origen»;
 *  · Analítica → siguiente acción recomendada con las cinco partes y acceso directo con contexto;
 *  · Constructor: simulación del borrador sin efectos (no escribe auditoría ni guarda).
 */
import { expect, test } from '@playwright/test';
import { api, event } from '../lib/stack.ts';
import { main, open, uid } from './_main.ts';

const idle = (page: import('@playwright/test').Page) => page.waitForFunction(() => !/Cargando…/.test(document.querySelector('#view')?.textContent ?? ''), null, { timeout: 60_000 });

test('Perfil 360 → seguimiento: respuesta perdida, reintento sin duplicado, recarga y vuelta al origen', async ({ page }) => {
  const { base } = main();
  const errs: string[] = []; page.on('pageerror', (e) => errs.push(e.message));
  const pid = uid('ux');
  for (const [t, pl, i] of [['player.registered', { email_masked: 'u***@x.test', country: 'CO', locale: 'es', timezone: 'America/Bogota' }, 1], ['rg.status_changed', { status: 'none' }, 2]] as const)
    expect((await api(base, 'tenant_admin', 'POST', '/events', event(t, pid, pl, `${pid}-${i}`))).status).toBeLessThan(300);
  await open(page, base, 'perfil-360', 'crm_analyst', `&jugador=${pid}`);
  const d = page.locator('#pdetail');
  await expect(d.locator('#pdetail-h')).toContainText(pid);
  for (const q of ['¿Qué pasó?', '¿En qué recorrido está?', '¿Qué acción está permitida ahora?']) await expect(d.getByRole('heading', { name: q })).toBeVisible();
  await expect(d.locator('.tl li').first()).toContainText('PAM');
  await d.getByRole('button', { name: 'Crear seguimiento' }).click();
  const form = page.locator('#fuform');
  await expect(form.locator('[name=player_id]')).toHaveValue(pid);
  await form.locator('[name=title]').fill('Llamar para confirmar el contacto');
  // la petición llega al servidor y la respuesta se pierde
  let lost = false;
  await page.route('**/api/actions', async (route) => {
    if (!lost && route.request().method() === 'POST') { lost = true; await route.fetch(); return route.abort('connectionreset'); }
    return route.continue();
  });
  await form.locator('button[type=submit]').click();
  await expect(page.locator('#fu-gen')).toContainText('no se creará dos veces');
  await form.getByRole('button', { name: 'Reintentar' }).click();
  await expect(page.locator('.furesult')).toContainText('ya existía (no se duplicó)');
  const list = await api(base, 'crm_analyst', 'GET', `/actions?player=${pid}`);
  expect(list.body.items.length).toBe(1);
  const id = list.body.items[0].id;
  expect(list.body.items[0].context.player_id).toBe(pid);
  await page.unroute('**/api/actions');
  await page.getByRole('button', { name: 'Ver en el Centro de acciones' }).click(); await idle(page);
  await expect(page.locator(`[data-arow="${id}"]`)).toContainText('Seguimiento de jugador');
  // tras recargar sigue (estado del servidor) y «Ver origen» vuelve al jugador
  await page.reload(); await page.waitForSelector('#tabs [data-k]'); await idle(page);
  if (!(await page.locator(`[data-adet="${id}"]`).isVisible())) await page.locator(`[data-aopen="${id}"]`).click();
  await page.locator(`[data-adet="${id}"]`).getByRole('button', { name: /Ver origen: jugador/ }).click(); await idle(page);
  await expect(page.locator('#pdetail-h')).toContainText(pid);
  await expect(page.locator('#pdetail .tl-seguimiento')).toContainText('Llamar para confirmar el contacto');
  expect(errs).toEqual([]);
});

test('Analítica → siguiente acción recomendada con contexto; la simulación del borrador no deja efectos', async ({ page }) => {
  const { base } = main();
  const errs: string[] = []; page.on('pageerror', (e) => errs.push(e.message));
  await open(page, base, 'analitica', 'crm_analyst');
  const rec = page.locator('.nextrec[data-report="analytics"]');
  await expect(rec.locator('.recbody')).not.toContainText('Calculando', { timeout: 30_000 });
  // con datos suficientes: las cinco partes; sin ellos: «Datos insuficientes» y verificar la fuente
  const txt = await rec.innerText();
  if (/Datos insuficientes/.test(txt)) expect(txt).toMatch(/verific|ampl/i);
  else for (const h of ['Hallazgo', 'Acción', 'Fundamento', 'Medición']) await expect(rec.getByRole('heading', { name: h }).first()).toBeVisible();
  const go = rec.locator('[data-rec-go]').first();
  if (await go.count()) {
    await go.click();
    await expect(page.locator('.handoff, #fuform').first()).toBeVisible();
    if (await page.locator('#fucancel').count()) await page.locator('#fucancel').click();
  }
  const def = { id: uid('j_sim'), brand_id: 'rumbawin', name: 'Simulación e2e', purpose: 'service', trigger: { event_type: 'deposit.settled' }, entry: 'w', nodes: [{ id: 'w', type: 'wait', duration_ms: 3_600_000, next: 'e' }, { id: 'e', type: 'exit' }] };
  const players = (await api(base, 'crm_analyst', 'GET', '/players')).body;
  const r = await api(base, 'crm_analyst', 'POST', '/journeys/simulate-draft', { definition: def, player_id: players[0].player_id });
  expect(r.status).toBe(200);
  expect(r.body.path).toEqual(['w', 'e']);
  expect(r.body.trace.every((s: { explain: string }) => s.explain.length > 0)).toBe(true);
  expect((await api(base, 'crm_analyst', 'GET', '/journeys')).body.some((j: { id: string }) => j.id === def.id)).toBe(false);
  // nada de la simulación queda en la auditoría
  expect((await api(base, 'auditor', 'GET', '/audit')).text).not.toContain(def.id);
  expect(errs).toEqual([]);
});
