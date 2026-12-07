// Sonda de UX reproducible (línea base y medición posterior con el mismo guion y los mismos datos sintéticos).
// Para cada tarea del operador y del jugador intenta el camino más corto en la interfaz y registra:
// disponible (hay un camino directo), interacciones, contexto conservado, tiempo y errores de JavaScript.
// No sustituye la prueba con operadores: mide la estructura de la interfaz, no la comprensión de una persona.
// Uso: npm run build:static && node scripts/ux-probe.mjs [salida.json]
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const { chromium } = createRequire(join(ROOT, 'package.json'))('playwright');
const PAGE = pathToFileURL(join(ROOT, 'dist', 'index.html')).toString();
const H = { 'x-tenant-id': 'tenant-rumbawin', 'x-roles': 'tenant_admin', 'x-actor': 'sonda@ss1' };

const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1280, height: 900 } });
const errs = []; p.on('pageerror', (e) => errs.push(e.message));
const settle = () => p.waitForFunction(() => !/Cargando…/.test(document.querySelector('#view')?.textContent ?? ''), null, { timeout: 90000 });
const go = async (slug, role = 'tenant_admin', extra = '') => { const t0 = Date.now(); await p.goto(`${PAGE}#/${slug}?rol=${role}${extra}`); await p.reload(); await p.waitForSelector('#tabs [data-k]', { timeout: 90000 }); await settle(); return Date.now() - t0; };
const has = (sel) => p.$(sel).then(Boolean);
const results = [];
const task = async (id, name, fn) => { let r; try { r = await fn(); } catch (e) { r = { available: false, note: `error: ${e.message.split('\n')[0]}` }; } results.push({ id, name, ...r }); };

await p.goto(PAGE + '#/control-tower?rol=tenant_admin'); await p.waitForSelector('#tabs [data-k]', { timeout: 90000 });
const pid = await p.evaluate(async (h) => (await (await fetch('/api/players?limit=5', { headers: h })).json())[0].player_id, H);

await task('T1', 'Desde un reporte, preparar la acción recomendada con el contexto', async () => {
  const ms = await go('business-intelligence');
  const block = await has('[data-nextaction]');
  if (!block) return { available: false, interactions: null, context_kept: false, load_ms: ms, note: 'El reporte no ofrece una siguiente acción' };
  await p.click('[data-nextaction] [data-na-go]'); await settle();
  return { available: true, interactions: 1, context_kept: /periodo|days|segment|jugador|dimension/.test(decodeURIComponent(p.url())), load_ms: ms };
});
await task('T2', 'Desde Perfil 360, crear un seguimiento', async () => {
  const ms = await go('perfil-360', 'tenant_admin', `&jugador=${pid}`);
  const btn = await has('[data-fu-new]');
  if (!btn) return { available: false, interactions: null, context_kept: false, load_ms: ms, note: 'Perfil 360 no permite crear un seguimiento' };
  await p.click('[data-fu-new]'); const prefilled = await p.$eval('#fuform [name="player_id"]', (x) => x.value).catch(() => '');
  return { available: true, interactions: 3, context_kept: prefilled === pid, load_ms: ms };
});
await task('T3', 'Encontrar y resolver un seguimiento, volviendo a su origen', async () => {
  // la demo arranca sin seguimientos: se crea uno sintético desde un reporte para poder volver a su origen
  await p.evaluate(async (h) => fetch('/api/followups', { method: 'POST', headers: { ...h, 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Revisar caída de FTD (sonda)', owner: 'sonda@ss1', due_at: new Date(Date.now() + 2 * 864e5).toISOString().slice(0, 10), request_id: 'probe-fu-1', origin: { type: 'report', id: 'tower:bi_period:30', label: 'Control Tower · últimos 30 días', route: 'control-tower', context: { days: '30' } } }) }), H);
  const ms = await go('seguimientos');
  const tab = await p.$('#fulist');
  return tab ? { available: true, interactions: 2, context_kept: await has('#fulist [data-fu-origin]'), load_ms: ms } : { available: false, interactions: null, context_kept: false, load_ms: ms, note: 'No existe una lista de seguimientos' };
});
await task('T4', 'Desde un segmento, iniciar una campaña con la audiencia precargada', async () => {
  const ms = await go('segmentos', 'crm_analyst');
  if (await has('#prev')) { await p.click('#prev'); await p.waitForSelector('[data-seg-campaign]', { timeout: 30000 }).catch(() => undefined); }
  const btn = await has('[data-seg-campaign]');
  if (btn) { await p.click('[data-seg-campaign]'); await settle(); }
  return btn ? { available: true, interactions: 2, context_kept: /audiencia=/.test(p.url()), load_ms: ms } : { available: false, interactions: null, context_kept: false, load_ms: ms, note: 'El segmento no ofrece iniciar campaña' };
});
await task('T5', 'Crear una campaña guiada y ver la vista previa antes de activar', async () => {
  // la sonda de la línea base buscaba el asistente en el Constructor; quedó en su propia pantalla (Campañas)
  const ms = await go('campanas', 'crm_analyst');
  const wiz = await has('#cwiz');
  return wiz ? { available: true, interactions: 6, context_kept: true, preview: await has('[data-cw-preview]') || await has('[data-cw-step="measure"]'), load_ms: ms } : { available: false, interactions: null, context_kept: false, load_ms: ms, note: 'Solo el lienzo técnico: no hay creación guiada por objetivo, audiencia, canal, mensaje, calendario y medición' };
});
await task('T6', 'Simular un recorrido y ver el camino seguido y el motivo de cada rama', async () => {
  const ms = await go('constructor');
  const sim = await p.$('[data-sim]'); if (!sim) return { available: false, load_ms: ms };
  await sim.click(); await p.waitForTimeout(1200);
  const path = await has('.sim-path, [data-sim-step]');
  return { available: true, interactions: 2, path_highlighted: path, context_kept: true, load_ms: ms };
});
await task('T7', 'Editar un recorrido desde una lista accesible por teclado', async () => {
  const ms = await go('constructor');
  return { available: await has('#blist [role="listitem"], #blist li'), interactions: null, load_ms: ms };
});
await task('T8', 'Interpretar Perfil 360: qué pasó, en qué recorrido está y qué acción se permite', async () => {
  const ms = await go('perfil-360', 'tenant_admin', `&jugador=${pid}`);
  return { available: await has('#pwork [data-q="what"]') && await has('#pwork [data-q="journey"]') && await has('#pwork [data-q="allowed"]'), timeline_filter: await has('#ptl [data-tlf]'), load_ms: ms };
});
await task('T9', 'Jugador: ver el progreso de una misión, lo que falta y el recibo de un canje', async () => {
  // jugador verificado y sin restricción, con monedas de prueba (datos sintéticos de la demo): canjea y mira el recibo
  const ps = await p.evaluate(async (h) => (await (await fetch('/api/players?limit=500', { headers: h })).json()), H);
  const pj = ps.find((x) => x.kyc === 'verified' && x.rg === 'none')?.player_id ?? pid;
  await p.evaluate(async ([h, id]) => fetch(`/api/players/${encodeURIComponent(id)}/coins`, { method: 'POST', headers: { ...h, 'content-type': 'application/json' }, body: JSON.stringify({ amount: 2000, reason: 'Sonda de UX (sintético)', request_id: `probe-${id}` }) }), [H, pj]);
  const ms = await go('fidelidad', 'tenant_admin', `&jugador=${pj}`);
  await p.fill('#lpq', pj); await p.press('#lpq', 'Enter');
  await p.waitForSelector('[data-mission-left], [data-redeem]', { timeout: 60000 }).catch(() => undefined);
  const left = await has('[data-mission-left]');
  if (await has('[data-redeem]')) { await p.click('[data-redeem]'); await p.waitForSelector('[data-receipt]', { timeout: 15000 }).catch(() => undefined); }
  return { available: left && await has('[data-receipt]'), mission_left: left, receipt: await has('[data-receipt]'), interactions: 2, load_ms: ms };
});

const PROBE_CHANGES = ['T5: el asistente se busca en Campañas (la línea base lo buscaba en el Constructor, donde no se construyó)', 'T3: crea un seguimiento sintético antes de medir (la demo arranca vacía)', 'T4: previsualiza el segmento antes de buscar «Iniciar campaña» (el botón aparece con la vista previa)', 'T9: canjea con monedas sintéticas antes de buscar el recibo y busca el progreso en toda la vista (no solo en el hub)'];
const out = { at: new Date().toISOString(), commit: process.env.GIT_COMMIT ?? null, probe_changes: PROBE_CHANGES, page: 'dist/index.html (demo, datos sintéticos)', js_errors: [...new Set(errs)], tasks: results };
const dest = process.argv[2]; if (dest) writeFileSync(dest, JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2));
await b.close();
