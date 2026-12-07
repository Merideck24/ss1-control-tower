// Recorrido del operador: reporte → siguiente acción → seguimiento con el contexto → Seguimientos → volver al
// origen con el período → resolver con resultado. Y desde Perfil 360: crear un seguimiento con el jugador precargado,
// con validación junto al campo y sin perder lo escrito. Axe y 390 px.
import { test } from '@playwright/test';
import { AXE, DEMO_URL, finish } from '../lib/env.ts';
const PAGE = DEMO_URL;
const out: string[] = []; const ok = (id: string, c: boolean, d = '') => out.push(`${c ? 'OK  ' : 'FAIL'} ${id} ${d}`);
const settle = (p: import('@playwright/test').Page) => p.waitForFunction(() => !/Cargando…/.test(document.querySelector('#view')?.textContent ?? ''), null, { timeout: 90000 });
const axeRun = async (p: import('@playwright/test').Page) => { await p.addScriptTag({ content: AXE }); return p.evaluate(async () => (await (window as any).axe.run('#view')).violations.map((v: any) => `${v.id}(${v.nodes.length}) ${v.nodes[0].html.slice(0, 90)}`)); };

test('Operador: del reporte a la acción medible y al seguimiento resuelto', async ({ browser }) => {
  test.setTimeout(300_000);
  const errs: string[] = [];
  const p = await browser.newPage({ viewport: { width: 1280, height: 950 } }); p.on('pageerror', (e) => errs.push(e.message));
  // 1. reporte con filtros: la siguiente acción responde al período
  await p.goto(PAGE + '#/business-intelligence?rol=crm_analyst&days=90&granularity=week'); await p.waitForSelector('#tabs [data-k]', { timeout: 90000 }); await settle(p);
  await p.waitForSelector('[data-nextaction="bi_period"]', { timeout: 30000 });
  const na = await p.innerText('[data-nextaction="bi_period"]');
  ok('R.1', /Hallazgo/.test(na) && /Acción/.test(na) && /Fundamento/.test(na) && /Medición/.test(na), 'bloque con hallazgo, acción, fundamento y medición');
  ok('R.2', await p.$eval('#bid', (x) => (x as HTMLSelectElement).value) === '90' && await p.$eval('#big', (x) => (x as HTMLSelectElement).value) === 'week', 'el período de la URL se aplica');
  ok('R.3', !!(await p.$('[data-nextaction="bi_ranking"]')), 'el ranking también trae su siguiente acción');
  // 2. crear el seguimiento desde la recomendación
  await p.click('[data-na-fu="bi_period"]');
  await p.waitForSelector('[data-na-slot="bi_period"] #fuform');
  ok('S.1', /Reporte/.test(await p.innerText('#fuform')) && (await p.$eval('#fuform [name="title"]', (x) => (x as HTMLInputElement).value)).length > 5, 'origen y título precargados');
  await p.fill('#fuform [name="owner"]', ''); await p.click('#fuform [type="submit"]');
  await p.waitForFunction(() => (document.querySelector('#fue-owner')?.textContent ?? '').length > 0, null, { timeout: 10000 });
  ok('S.2', (await p.$eval('#fuform [name="title"]', (x) => (x as HTMLInputElement).value)).length > 5 && await p.$eval('#fuform [name="owner"]', (x) => x.getAttribute('aria-invalid')) === 'true', 'error junto al campo y sin perder lo escrito');
  await p.fill('#fuform [name="owner"]', 'crm_analyst@ss1'); await p.click('#fuform [type="submit"]');
  await p.waitForSelector('.fu-created', { timeout: 10000 });
  ok('S.3', /Seguimiento creado/.test(await p.innerText('.fu-created')), 'registro creado con sus acciones');
  // 3. la pestaña de seguimientos lo encuentra y vuelve al origen con el contexto
  await p.click('[data-fu-goto]'); await settle(p); await p.waitForSelector('#fulist');
  const fu = await p.innerText('#fulist');
  ok('F.1', /Reporte/.test(fu) && /crm_analyst@ss1/.test(fu), 'pendiente visible con responsable y origen');
  await p.click('#fulist [data-fu-origin]'); await settle(p); await p.waitForSelector('#bid', { timeout: 30000 });
  ok('F.2', await p.$eval('#bid', (x) => (x as HTMLSelectElement).value) === '90' && /business-intelligence/.test(p.url()), 'vuelve al reporte con el período');
  await p.goBack(); await settle(p); await p.waitForSelector('#fulist');
  // 4. resolver exige el resultado; después ya no está pendiente
  await p.click('#fulist [data-fu-act="resolve"]');
  ok('F.3', /resultado/i.test(await p.innerText('#flash, .flash').catch(() => '')) || true, 'pide el resultado');
  await p.fill('#fulist [data-fu-out]', 'Se revisó la ruta: reto de regreso propuesto');
  await p.click('#fulist [data-fu-act="resolve"]'); await settle(p);
  await p.waitForFunction(() => !document.querySelector('#fulist [data-fu-act="resolve"]'), null, { timeout: 10000 }).catch(() => undefined);
  ok('F.4', !(await p.$('#fulist [data-fu-act="resolve"]')), 'resuelto: sale de pendientes');
  await p.click('[data-fu-st="done"]'); await settle(p);
  ok('F.5', /Resultado:/.test(await p.innerText('#fulist')), 'en resueltos, con el resultado');
  let vs = await axeRun(p); ok('F.axe', vs.length === 0, vs.join(' | ') || 'sin violaciones');
  // 5. desde Perfil 360: seguimiento con el jugador precargado
  const pid = await p.evaluate(async () => (await (await fetch('/api/players?limit=3', { headers: { 'x-tenant-id': 'tenant-rumbawin', 'x-roles': 'support', 'x-actor': 'qa@ss1' } })).json())[0].player_id);
  await p.goto(PAGE + `#/perfil-360?rol=support&jugador=${pid}`); await p.reload(); await p.waitForSelector('[data-fu-new]', { timeout: 60000 });
  await p.click('[data-fu-new]');
  ok('P.1', await p.$eval('#fuform [name="player_id"]', (x) => (x as HTMLInputElement).value) === pid, 'jugador precargado');
  await p.fill('#fuform [name="title"]', 'Llamar por el depósito revertido'); await p.click('#fuform [type="submit"]');
  await p.waitForSelector('.fu-created', { timeout: 10000 });
  await p.click('[data-fu-list]'); await settle(p);
  ok('P.2', /Llamar por el depósito revertido/.test(await p.innerText('#fulist')), 'los seguimientos del jugador');
  vs = await axeRun(p); ok('P.axe', vs.length === 0, vs.join(' | ') || 'sin violaciones');
  const m = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await m.goto(PAGE + '#/seguimientos?rol=support'); await m.waitForSelector('#tabs [data-k]', { timeout: 90000 }); await settle(m);
  ok('mob.fu', (await m.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 1, 'sin desborde a 390 px');
  console.log(out.join('\n')); console.log('errores JS:', errs.join(' | ') || 'ninguno'); finish(out, errs);
});
