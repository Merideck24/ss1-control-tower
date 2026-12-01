// Ruta del jugador en el navegador: Control Tower con tareas proactivas y jugadores por etapa; Perfil 360
// con la etapa, su definición y las acciones proactivas (listas o bloqueadas con motivo); axe y 390 px.
import { test } from '@playwright/test';
import { AXE, DEMO_URL, finish } from '../lib/env.ts';
const PAGE = DEMO_URL;
const out: string[] = []; const ok = (id: string, c: boolean, d = '') => out.push(`${c ? 'OK  ' : 'FAIL'} ${id} ${d}`);
const settle = (p: import('@playwright/test').Page) => p.waitForFunction(() => !/Cargando…/.test(document.querySelector('#view')?.textContent ?? ''), null, { timeout: 60000 });
const axeRun = async (p: import('@playwright/test').Page) => { await p.addScriptTag({ content: AXE }); return p.evaluate(async () => (await (window as any).axe.run('#view')).violations.map((v: any) => `${v.id}(${v.nodes.length}) ${v.nodes[0].html.slice(0, 90)}`)); };

test('Ruta del jugador: tareas proactivas, etapas y acciones en Perfil 360', async ({ browser }) => {
  test.setTimeout(180_000);
  const errs: string[] = [];
  const p = await browser.newPage({ viewport: { width: 1280, height: 950 } }); p.on('pageerror', (e) => errs.push(e.message));
  await p.goto(PAGE + '#/control-tower?rol=tenant_admin'); await p.waitForSelector('#tabs [data-k]', { timeout: 90000 }); await settle(p);
  await p.waitForFunction(() => /Tareas proactivas para el equipo/.test(document.querySelector('#view')?.textContent ?? ''), null, { timeout: 30000 });
  const tower = await p.innerText('#view');
  ok('T.1', /Tareas proactivas para el equipo/.test(tower) && /sorteo de demostración/i.test(tower), 'cola de tareas con el aviso del sorteo');
  ok('T.2', /jugadores por etapa/i.test(tower) && /Activación \(sin depósito\)/.test(tower) && /Nuevo/.test(tower) && /En riesgo/.test(tower), 'distribución por etapa');
  ok('T.3', /listas/.test(tower), 'acciones proactivas listas y bloqueadas');
  await p.waitForFunction(() => /Flujo de eventos 360/.test(document.querySelector('#view')?.textContent ?? ''), null, { timeout: 30000 }).catch(() => undefined);
  ok('T.4', /Flujo de eventos 360/.test(await p.innerText('#view')), 'tarjeta del flujo de eventos canónicos');
  let vs = await axeRun(p); ok('T.axe', vs.length === 0, vs.join(' | ') || 'sin violaciones');
  // Perfil 360 de un jugador en riesgo
  const pid = await p.evaluate(async () => { const h = { 'x-tenant-id': 'tenant-rumbawin', 'x-roles': 'crm_analyst', 'x-actor': 'qa@ss1' }; const ps = await (await fetch('/api/players?limit=400', { headers: h })).json(); for (const x of ps) { const r = await (await fetch(`/api/players/${x.player_id}/route`, { headers: h })).json(); if (r.stage === 'en_riesgo' && r.actions.length) return x.player_id; } return null; });
  ok('P.0', !!pid, `jugador en riesgo: ${pid}`);
  await p.goto(PAGE + `#/perfil-360?rol=crm_analyst&jugador=${pid}`); await p.reload(); await p.waitForSelector('#proute h2', { timeout: 60000 });
  const prof = await p.innerText('#proute');
  ok('P.1', /Ruta del jugador/.test(prof) && /En riesgo/.test(prof), 'etapa visible');
  ok('P.2', /Objetivo:/.test(prof) && /KPI:/.test(prof), 'definición de la etapa');
  ok('P.3', /Acciones proactivas/.test(prof) && /(Lista|Bloqueada)/.test(prof) && /regreso/i.test(prof), 'acciones de regreso');
  const pa = await p.evaluate(async () => { const h = { 'x-tenant-id': 'tenant-rumbawin', 'x-roles': 'crm_analyst', 'x-actor': 'qa@ss1' }; const ps = await (await fetch('/api/players?limit=400', { headers: h })).json(); for (const x of ps) { if (x.deposits_minor) continue; const r = await (await fetch(`/api/players/${x.player_id}/route`, { headers: h })).json(); if (r.stage === 'activacion') return x.player_id; } return null; });
  await p.goto(PAGE + `#/perfil-360?rol=crm_analyst&jugador=${pa}`); await p.reload(); await p.waitForSelector('#proute h2', { timeout: 60000 });
  const pat = await p.innerText('#proute');
  ok('P.4', /Activación \(sin depósito\)/.test(pat) && /KYC (pendiente|verificado)/.test(pat), `sin depósito → Activación: ${pa}`);
  await p.waitForSelector('#pdna h2', { timeout: 30000 });
  const dna = await p.innerText('#pdna');
  ok('P.5', /Player DNA/.test(dna) && /Saldos/.test(dna) && /Protección/.test(dna) && /Decisiones automáticas/.test(dna), 'Player DNA con saldos, protección y decisiones');
  ok('P.6', /Sin acceso al detalle de protección|Sin restricciones|Con restricción/.test(dna), 'protección resumida para el analista');
  vs = await axeRun(p); ok('P.axe', vs.length === 0, vs.join(' | ') || 'sin violaciones');
  const m = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await m.goto(PAGE + '#/control-tower?rol=tenant_admin'); await m.waitForSelector('#tabs [data-k]', { timeout: 90000 }); await settle(m);
  await m.waitForFunction(() => /Tareas proactivas/.test(document.querySelector('#view')?.textContent ?? ''), null, { timeout: 30000 });
  ok('mob.tower', (await m.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 1, 'sin desborde a 390 px');
  console.log(out.join('\n')); console.log('errores JS:', errs.join(' | ') || 'ninguno'); finish(out, errs);
});
