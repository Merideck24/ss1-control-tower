// Backoffice: pantallas que cubren operaciones de la API que antes no tenían interfaz — temporada, ruleta,
// torneo, tienda, predicción, verificación de giro, conciliación, llaves de servicio, ajuste de monedas y
// destinatarios de un regalo; axe y 390 px.
import { test } from '@playwright/test';
import { AXE, DEMO_URL, finish } from '../lib/env.ts';
const PAGE = DEMO_URL;
const out: string[] = []; const ok = (id: string, c: boolean, d = '') => out.push(`${c ? 'OK  ' : 'FAIL'} ${id} ${d}`);
const settle = (p: import('@playwright/test').Page) => p.waitForFunction(() => !/Cargando…/.test(document.querySelector('#view')?.textContent ?? ''), null, { timeout: 60000 });
const axeRun = async (p: import('@playwright/test').Page) => { await p.addScriptTag({ content: AXE }); return p.evaluate(async () => (await (window as any).axe.run('#view')).violations.map((v: any) => `${v.id}(${v.nodes.length}) ${v.nodes[0].html.slice(0, 90)}`)); };

test('Backoffice: formularios de temporada, ruleta, torneo, llaves, monedas y regalos', async ({ browser }) => {
  test.setTimeout(360_000);
  const errs: string[] = [];
  const p = await browser.newPage({ viewport: { width: 1280, height: 950 } }); p.on('pageerror', (e) => errs.push(e.message));
  p.on('dialog', (d) => d.accept());
  // Temporada
  await p.goto(PAGE + '#/temporada?rol=tenant_admin'); await p.waitForSelector('#tabs [data-k]', { timeout: 90000 }); await settle(p);
  const season = await p.innerText('#view');
  ok('S.1', /Temporada/.test(season) && /nivel/i.test(season), 'pase de temporada con niveles');
  ok('S.2', /probabilidad/i.test(season), 'ruletas con probabilidad esperada y observada');
  ok('S.3', /Escalera de reconocimiento/.test(season) && /Explorer/.test(season) && /Elite/.test(season), 'escalera de reconocimiento (C-1)');
  ok('S.4', /Puntos de fidelidad canjeables/.test(season) && /Migración de saldos/.test(season), 'puntos y migración (C-2)');
  if (await p.$('#ptprop')) { await p.click('#ptprop'); await p.waitForFunction(() => /Propuesta por/.test(document.querySelector('#view')?.textContent ?? ''), null, { timeout: 15000 }).catch(() => undefined); }
  ok('S.5', /Propuesta por|Sin saldos pendientes/.test(await p.innerText('#view')), 'migración propuesta por el admin');
  let vs = await axeRun(p); ok('S.axe', vs.length === 0, vs.join(' | ') || 'sin violaciones');
  // Gamificación: formularios
  await p.goto(PAGE + '#/gamificacion?rol=tenant_admin'); await p.reload(); await p.waitForSelector('#tnew', { timeout: 60000 }); await settle(p);
  ok('G.1', !!(await p.$('#tnew')) && !!(await p.$('#snew')) && !!(await p.$('#pnew')) && !!(await p.$('#wnew')), 'formularios de torneo, tienda, predicción y ruleta');
  await p.fill('#wnew [name="id"]', 'w_qa_e2e'); await p.fill('#wnew [name="name"]', 'Ruleta QA');
  await p.fill('#wnew [name="l0"]', '50 XP'); await p.fill('#wnew [name="w0"]', '3'); await p.selectOption('#wnew [name="k0"]', 'xp'); await p.fill('#wnew [name="v0"]', '50');
  await p.fill('#wnew [name="l1"]', 'Otra vez'); await p.fill('#wnew [name="w1"]', '5'); await p.selectOption('#wnew [name="k1"]', 'none');
  await p.click('#wnew [type="submit"]');
  const saved = await p.waitForFunction(() => /w_qa_e2e|Ruleta QA/.test(document.querySelector('#view')?.textContent ?? '') || /Ruleta guardada/.test(document.body.textContent ?? ''), null, { timeout: 20000 }).then(() => true, () => false);
  ok('G.2', saved, 'ruleta guardada desde el formulario');
  if (await p.$('#grecon')) { await p.click('#grecon'); await p.waitForFunction(() => (document.querySelector('#greconout')?.textContent ?? '').trim().length > 0, null, { timeout: 15000 }).catch(() => undefined); ok('G.3', (await p.innerText('#greconout')).trim().length > 0, await p.innerText('#greconout')); }
  vs = await axeRun(p); ok('G.axe', vs.length === 0, vs.join(' | ') || 'sin violaciones');
  // Aprobador: aprueba y migra (otra persona)
  await p.goto(PAGE + '#/temporada?rol=approver'); await p.reload(); await p.waitForSelector('#tabs [data-k]', { timeout: 90000 }); await settle(p);
  if (await p.$('#ptok')) { await p.click('#ptok'); await p.waitForFunction(() => /Sin saldos pendientes/.test(document.querySelector('#view')?.textContent ?? ''), null, { timeout: 20000 }).catch(() => undefined); }
  ok('S.6', /Sin saldos pendientes/.test(await p.innerText('#view')), 'migración aprobada por otra persona');
  // Torneo sin apuestas en la tabla (C-6) y tema SS1 360° (C-8)
  await p.goto(PAGE + '#/gamificacion?rol=tenant_admin'); await p.reload(); await p.waitForSelector('#tnew', { timeout: 60000 }); await settle(p);
  ok('G.4', /XP de actividad \(sin apuestas\)/.test(await p.innerText('#view')), 'torneo sin apuestas');
  const setTheme = (v: string) => p.evaluate((x) => { const el = document.querySelector('#theme') as HTMLSelectElement; el.value = x; el.dispatchEvent(new Event('change')); }, v);
  await setTheme('ss1-360');
  ok('T.1', await p.evaluate(() => document.documentElement.dataset.theme === 'ss1-360'), 'tema SS1 360° aplicado');
  vs = await axeRun(p); ok('T.axe', vs.length === 0, vs.join(' | ') || 'sin violaciones con el tema SS1 360°');
  await setTheme('');
  // Plantillas: revisar un texto (moderación)
  await p.goto(PAGE + '#/plantillas?rol=crm_analyst'); await p.reload(); await p.waitForSelector('#modf', { timeout: 60000 });
  await p.fill('#modf [name="body"]', 'Gana dinero seguro, solo hoy'); await p.click('#modf [type="submit"]');
  await p.waitForFunction(() => /No se puede enviar/.test(document.querySelector('#modout')?.textContent ?? ''), null, { timeout: 15000 }).catch(() => undefined);
  ok('M.1', /No se puede enviar/.test(await p.innerText('#modout')) && /Bloquea/.test(await p.innerText('#modout')), 'moderación bloquea promesas de ganancia');
  // Business Intelligence: reporte, ranking con lectura explicable, definiciones de KPI
  await p.goto(PAGE + '#/business-intelligence?rol=tenant_admin'); await p.reload(); await p.waitForSelector('#bircf', { timeout: 60000 }); await settle(p);
  const biTxt = await p.innerText('#view');
  ok('B.1', /GGR/.test(biTxt) && /NGR/.test(biTxt) && /Ranking por juego/.test(biTxt) && /Fruta Dorada|g_fruta_dorada/.test(biTxt), 'reporte y ranking por juego');
  ok('B.2', /Propuesta: falta aprobación de Finanzas/.test(biTxt) && /Sin conciliar/.test(biTxt), 'KPI sin aprobar y sin conciliar a la vista');
  await p.selectOption('#bidim', 'provider'); await settle(p);
  ok('B.3', /Ranking por proveedor/.test(await p.innerText('#view')), 'cambiar la dimensión');
  vs = await axeRun(p); ok('B.axe', vs.length === 0, vs.join(' | ') || 'sin violaciones');
  // Integraciones: llaves de servicio
  await p.goto(PAGE + '#/integraciones?rol=tenant_admin'); await p.reload(); await p.waitForSelector('#sknew', { timeout: 60000 }); await settle(p);
  await p.fill('#sknew [name="name"]', 'QA e2e'); await p.check('#sknew input[type="checkbox"] >> nth=0'); await p.click('#sknew [type="submit"]');
  await p.waitForSelector('#skcopy', { timeout: 15000 }).catch(() => undefined);
  ok('K.1', !!(await p.$('#skcopy')), 'la llave se muestra una sola vez con botón de copiar');
  vs = await axeRun(p); ok('K.axe', vs.length === 0, vs.join(' | ') || 'sin violaciones');
  // Regalos: destinatarios
  await p.goto(PAGE + '#/regalos?rol=crm_analyst'); await p.reload(); await p.waitForSelector('#gfnew', { timeout: 60000 }); await settle(p);
  const gfd = await p.$('[data-gfd]');
  if (gfd) { await gfd.click(); await p.waitForFunction(() => [...document.querySelectorAll('[data-gfo]')].some((r) => !(r as HTMLElement).hidden && (r.textContent ?? '').trim().length > 0), null, { timeout: 15000 }).catch(() => undefined); }
  ok('R.1', !gfd || await p.evaluate(() => [...document.querySelectorAll('[data-gfo]')].some((r) => !(r as HTMLElement).hidden)), gfd ? 'destinatarios visibles' : 'sin regalos asignados en la demo');
  // Perfil 360: ajuste de monedas
  const pid = await p.evaluate(async () => { const h = { 'x-tenant-id': 'tenant-rumbawin', 'x-roles': 'tenant_admin', 'x-actor': 'qa@ss1' }; const ps = await (await fetch('/api/players?limit=5', { headers: h })).json(); return ps[0]?.player_id ?? null; });
  await p.goto(PAGE + `#/perfil-360?rol=tenant_admin&jugador=${pid}`); await p.reload(); await p.waitForSelector('#pcoin', { timeout: 60000 });
  await p.fill('#pcoin [name="reason"]', 'Compensación de prueba QA'); await p.click('#pcoin [type="submit"]');
  const coin = await p.waitForFunction(() => /[Mm]onedas ajustadas|ajust/.test(document.querySelector('#flash, .flash, [role="status"]')?.textContent ?? document.body.textContent ?? ''), null, { timeout: 15000 }).then(() => true, () => false);
  ok('C.1', coin, 'ajuste de monedas con motivo');
  const m = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await m.goto(PAGE + '#/temporada?rol=tenant_admin'); await m.waitForSelector('#tabs [data-k]', { timeout: 90000 }); await settle(m);
  ok('mob.season', (await m.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 1, 'sin desborde a 390 px');
  console.log(out.join('\n')); console.log('errores JS:', errs.join(' | ') || 'ninguno'); finish(out, errs);
});
