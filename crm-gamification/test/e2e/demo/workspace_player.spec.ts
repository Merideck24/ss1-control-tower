// Perfil 360 como espacio de trabajo y experiencia del jugador:
//  - operador: las tres preguntas (qué pasó, en qué recorrido, qué se permite ahora) con las restricciones primero; la
//    línea de tiempo PAM · CRM · gamificación filtrable con fuente y última actualización; el detalle de un evento crea
//    un seguimiento con el evento como origen.
//  - jugador: misión asignada por el operador → progreso con lo que falta → completada → canje con recibo (solo tras
//    registrarse) y su referencia en «Mis canjes». Axe y 390 px.
import { test } from '@playwright/test';
import { AXE, DEMO_URL, finish } from '../lib/env.ts';
const out: string[] = []; const ok = (id: string, c: boolean, d = '') => out.push(`${c ? 'OK  ' : 'FAIL'} ${id} ${d}`);
type P = import('@playwright/test').Page;
const settle = (p: P) => p.waitForFunction(() => !/Cargando…/.test(document.querySelector('#view')?.textContent ?? ''), null, { timeout: 90000 });
const axeRun = async (p: P) => { await p.addScriptTag({ content: AXE }); return p.evaluate(async () => (await (window as any).axe.run('#view')).violations.map((v: any) => `${v.id}(${v.nodes.length}) ${v.nodes[0].html.slice(0, 90)}`)); };
const call = (p: P, path: string, body?: unknown) => p.evaluate(async ([path, body]) => {
  const h = { 'x-tenant-id': 'tenant-rumbawin', 'x-roles': 'tenant_admin', 'x-actor': 'qa@ss1', 'content-type': 'application/json' };
  const r = await fetch('/api' + path, body ? { method: 'POST', headers: h, body: JSON.stringify(body) } : { headers: h });
  return { status: r.status, body: await r.json().catch(() => null) };
}, [path, body] as const);

test('Perfil 360 como espacio de trabajo y misión → recibo del jugador', async ({ browser }) => {
  test.setTimeout(300_000);
  const errs: string[] = [];
  const p = await browser.newPage({ viewport: { width: 1280, height: 950 } }); p.on('pageerror', (e) => errs.push(e.message));
  await p.goto(DEMO_URL + '#/perfil-360?rol=crm_analyst'); await p.waitForSelector('#plist tbody a', { timeout: 90000 }); await settle(p);
  // un jugador autoexcluido y uno elegible
  const players = (await call(p, '/players?sort=recent&limit=500')).body as { player_id: string; rg?: string; kyc?: string }[];
  const rgOf = (x: (typeof players)[number]) => x.rg;
  const excluded = players.find((x) => rgOf(x) === 'self_excluded')?.player_id;
  const eligible = players.find((x) => rgOf(x) === 'none' && x.kyc === 'verified')?.player_id ?? players[0].player_id;
  await p.fill('#pq', eligible); await p.press('#pq', 'Enter'); await p.waitForSelector('#pwork', { timeout: 30000 });
  const q = async (k: string) => (await p.innerText(`#pwork [data-q="${k}"]`)).trim();
  ok('W.1', /Qué pasó/.test(await q('what')) && /SS1|eventos/.test(await q('what')), 'qué pasó');
  ok('W.2', /recorrido/i.test(await q('journey')), 'en qué recorrido está');
  ok('W.3', /Permitida|Bloqueada/.test(await q('allowed')) && /seguimiento interno/i.test(await q('allowed')), 'qué se puede hacer ahora');
  const tl = await p.innerText('#ptl');
  ok('T.1', /Última actualización · PAM:/.test(tl) && /CRM:/.test(tl) && /Gamificación:/.test(tl), 'última actualización por origen');
  const all = await p.locator('#ptlist li.tl-item').count();
  await p.click('[data-tlf="pam"]');
  const chips = await p.$$eval('#ptlist li.tl-item .chip', (c) => [...new Set(c.map((x) => x.textContent))]);
  ok('T.2', chips.length === 1 && chips[0] === 'PAM' && await p.getAttribute('[data-tlf="pam"]', 'aria-pressed') === 'true', `filtro PAM (${all} → ${await p.locator('#ptlist li.tl-item').count()})`);
  ok('T.3', /ss1\./.test(await p.innerText('#ptlist')), 'cada evento con su fuente');
  await p.click('[data-tlf="all"]');
  await p.click('#ptlist [data-tle]');
  await p.waitForSelector('[data-tl-detail]');
  ok('E.1', /Origen/.test(await p.innerText('[data-tl-detail]')) && /Referencia/.test(await p.innerText('[data-tl-detail]')), 'detalle del evento');
  await p.click('[data-tl-fu]'); await p.waitForSelector('#tlfuslot #fuform');
  const fu = await p.innerText('#tlfuslot #fuform');
  ok('E.2', /Origen: Evento/.test(fu) && (await p.inputValue('#tlfuslot [name=title]')).startsWith('Revisar:'), 'seguimiento precargado con el evento');
  await p.click('#tlfuslot [type=submit]'); await p.waitForSelector('#tlfuslot .fu-created', { timeout: 10000 }).catch(() => undefined);
  ok('E.3', /Seguimiento creado/.test(await p.innerText('#tlfuslot')), (await p.innerText('#tlfuslot')).slice(0, 120));
  let vs = await axeRun(p); ok('W.axe', vs.length === 0, vs.join(' | ') || 'sin violaciones');
  if (excluded) {
    await p.fill('#pq', excluded); await p.press('#pq', 'Enter');
    await p.waitForFunction((id) => document.querySelector('#pdetail-h')?.textContent?.includes(id), excluded, { timeout: 30000 });
    const a = await q('allowed');
    ok('R.1', /Antes de cualquier acción de marketing/.test(a) && /juego responsable/i.test(a.split('\n').slice(0, 4).join(' ')), 'restricción de JR primero');
    ok('R.2', !/Permitida\s+Enviar un mensaje/.test(a), 'sin mensajes de marketing');
  } else ok('R.1', false, 'la demo no tiene un jugador autoexcluido');

  // jugador: el operador asigna una misión de 2 apuestas y la activa
  const now = Date.now();
  const mid = `m_e2e_${now % 100000}`;
  let r = await call(p, '/gamification/missions', { id: mid, name: 'Dos apuestas (e2e)', description: 'Liquida dos apuestas', brand_id: 'rumbawin', kind: 'count', event_type: 'bet.settled', target: 2, reward: { xp: 40 }, starts_at: new Date(now - 3600e3).toISOString(), ends_at: new Date(now + 7 * 86400e3).toISOString() });
  ok('M.0', r.status === 201, `misión guardada (${r.status})`);
  r = await call(p, `/gamification/missions/${mid}/activate`, {}); ok('M.1', r.status === 200, `activada (${r.status} ${JSON.stringify(r.body).slice(0, 80)})`);
  await p.goto(DEMO_URL + '#/fidelidad?rol=tenant_admin'); await p.waitForSelector('#lpq', { timeout: 60000 }); await settle(p);
  await p.fill('#lpq', eligible); await p.press('#lpq', 'Enter');
  await p.waitForSelector(`[data-mission-left="${mid}"]`, { timeout: 30000 });
  ok('M.2', /Te falta 2/.test(await p.innerText(`[data-mission-left="${mid}"]`)) && /opcional/i.test(await p.innerText(`[data-mission-left="${mid}"]`)), await p.innerText(`[data-mission-left="${mid}"]`));
  const bet = (n: number) => call(p, '/events', { event_id: `evt-e2e-${mid}-${n}`, event_type: 'bet.settled', schema_version: 1, tenant_id: 'tenant-rumbawin', brand_id: 'rumbawin', player_id: eligible, occurred_at: new Date().toISOString(), source: 'ss1.wallet', correlation_id: `c-${mid}-${n}`, payload: { bet_id: `b-${mid}-${n}`, stake: { amount_minor: 1000, currency: 'COP' }, product: 'casino' } });
  r = await bet(1);
  const mv = async () => ((await call(p, `/players/${encodeURIComponent(eligible)}`)).body as { gamification: { missions: { id: string; value: number }[] } }).gamification.missions.find((x) => x.id === mid)?.value;
  ok('M.3', r.status < 300 && await mv() === 1, `apuesta 1 (${r.status} ${JSON.stringify(r.body)}; progreso ${await mv()})`);
  await p.waitForFunction((m) => /Te falta 1/.test(document.querySelector(`[data-mission-left="${m}"]`)?.textContent ?? ''), mid, { timeout: 15000 }).catch(() => undefined);
  ok('M.4', /Te falta 1/.test(await p.innerText(`[data-mission-left="${mid}"]`)) && await p.getAttribute(`[data-mission-bar="${mid}"]`, 'aria-valuenow') === '50', 'el progreso avanza en vivo, sin recargar');
  await bet(2); await bet(2); // reintento del mismo evento: no cuenta dos veces
  await p.waitForFunction((m) => /Completada/.test(document.querySelector(`[data-mission-left="${m}"]`)?.textContent ?? ''), mid, { timeout: 15000 }).catch(() => undefined);
  ok('M.5', /Completada/.test(await p.innerText(`[data-mission-left="${mid}"]`)) && /XP acreditada/.test(await p.innerText(`[data-mission-left="${mid}"]`)), await p.innerText(`[data-mission-left="${mid}"]`));
  // canje con recibo: monedas por compensación (operador) y canje desde la vista del jugador
  r = await call(p, `/players/${encodeURIComponent(eligible)}/coins`, { amount: 500, reason: 'Compensación de prueba e2e', request_id: `adj-${mid}` });
  ok('C.0', r.status < 300, `monedas (${r.status})`);
  await p.fill('#lpq', eligible); await p.press('#lpq', 'Enter'); await p.waitForSelector('[data-redeem]', { timeout: 30000 });
  const before = await p.locator('[data-receipt-row]').count();
  ok('C.1', !(await p.$('[data-receipt]')), 'sin recibo antes de canjear');
  await p.click('[data-redeem]');
  await p.waitForSelector('[data-receipt]', { timeout: 15000 });
  const rc = await p.innerText('[data-receipt]');
  ok('C.2', /Recibo de canje/.test(rc) && /Entregado|Reembolsado/.test(rc) && /Referencia/.test(rc) && /Saldo ahora/.test(rc), rc.replace(/\s+/g, ' ').slice(0, 160));
  ok('C.3', await p.locator('[data-receipt-row]').count() === before + 1, 'el canje queda en «Mis canjes»');
  ok('C.4', !/apuesta ya|deposita ahora|no te lo pierdas|últim[ao]s? (horas|minutos)/i.test(await p.innerText('#view')), 'sin presión para jugar o depositar');
  await p.waitForTimeout(400); // la animación del recibo termina antes de medir el contraste
  vs = await axeRun(p); ok('C.axe', vs.length === 0, vs.join(' | ') || 'sin violaciones');
  const m = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await m.goto(DEMO_URL + '#/perfil-360?rol=crm_analyst'); await m.waitForSelector('#plist tbody a', { timeout: 90000 });
  await m.fill('#pq', eligible); await m.press('#pq', 'Enter'); await m.waitForSelector('#pwork', { timeout: 30000 });
  ok('mob', (await m.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 1, 'sin desborde a 390 px');
  console.log(out.join('\n')); console.log('errores JS:', errs.join(' | ') || 'ninguno'); finish(out, errs);
});
