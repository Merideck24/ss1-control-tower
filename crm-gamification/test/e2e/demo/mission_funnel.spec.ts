// Embudo de misión (Gamificación): etapas con unidad, período y base; la «Siguiente acción recomendada» abre la etapa
// con la misión y el período; el contexto sobrevive a la recarga; el seguimiento creado desde el reporte vuelve a él.
// Las barras parten del valor anterior al filtrar, salvo con movimiento reducido. Axe y 390 px.
import { test } from '@playwright/test';
import { AXE, DEMO_URL, finish } from '../lib/env.ts';
const out: string[] = []; const ok = (id: string, c: boolean, d = '') => out.push(`${c ? 'OK  ' : 'FAIL'} ${id} ${d}`);
type P = import('@playwright/test').Page;
const settle = (p: P) => p.waitForFunction(() => !/Cargando…/.test(document.querySelector('#view')?.textContent ?? ''), null, { timeout: 90000 });
const ready = (p: P) => p.waitForSelector('#mfout figure', { timeout: 90000 });
const axeRun = async (p: P) => { await p.addScriptTag({ content: AXE }); return p.evaluate(async () => (await (window as any).axe.run('#mfcard')).violations.map((v: any) => `${v.id}(${v.nodes.length}) ${v.nodes[0].html.slice(0, 90)}`)); };

test('Embudo de misión: siguiente acción → etapa con contexto → seguimiento → volver al reporte', async ({ browser }) => {
  test.setTimeout(300_000);
  const errs: string[] = [];
  const p = await browser.newPage({ viewport: { width: 1280, height: 950 } }); p.on('pageerror', (e) => errs.push(e.message));
  await p.goto(DEMO_URL + '#/gamificacion?rol=crm_analyst'); await settle(p); await ready(p);
  const fig = await p.innerText('#mfout figure');
  ok('F.1', /Unidad: jugadores/.test(fig) && /Período: últimos 30 días/.test(fig) && /Base: asignados/.test(fig), 'unidad, período y base');
  ok('F.2', (await p.locator('#mfout [data-mf-stage]').count()) === 4, 'cuatro etapas');
  const na = await p.innerText('[data-nextaction="mission_funnel"]');
  ok('N.1', ['Hallazgo', 'Acción', 'Fundamento', 'Medición'].every((k) => na.includes(k)) && /no permiten afirmar la causa/.test(na), na.replace(/\s+/g, ' ').slice(0, 160));
  ok('N.2', !/apuesta ya|deposita|recupera/i.test(na), 'sin presión para jugar o depositar');
  // período y misión en la URL; sobreviven a la recarga
  const mission = await p.inputValue('#mfmission');
  await p.selectOption('#mfdays', '90'); await p.waitForFunction(() => /últimos 90 días/.test(document.querySelector('#mfout figure')?.textContent ?? ''));
  ok('C.1', /days=90/.test(p.url()) && new RegExp(`mision=${mission}`).test(p.url()), p.url());
  await p.reload(); await settle(p); await ready(p);
  ok('C.2', await p.inputValue('#mfdays') === '90' && await p.inputValue('#mfmission') === mission, 'período y misión tras recargar');
  // acceso directo: abre la etapa señalada y la resalta, con el contexto en la URL
  await p.click('[data-na-go="mission_funnel"]'); await settle(p); await ready(p);
  const url = p.url();
  ok('A.1', /etapa=/.test(url) && /days=90/.test(url) && new RegExp(`mision=${mission}`).test(url), url);
  ok('A.2', (await p.locator('#mfout .mf-sel').count()) === 1 && (await p.locator('[data-mf-help]').count()) === 1, 'etapa resaltada y explicada');
  await p.reload(); await settle(p); await ready(p);
  ok('A.3', (await p.locator('#mfout .mf-sel').count()) === 1, 'la etapa sigue resaltada tras recargar');
  // seguimiento desde el reporte y regreso al origen
  await p.click('[data-na-fu="mission_funnel"]'); await p.waitForSelector('[data-na-slot="mission_funnel"] #fuform');
  ok('S.1', /Reporte/.test(await p.innerText('#fuform')), 'origen: el reporte');
  await p.fill('#fuform [name="owner"]', 'crm_analyst@ss1'); await p.click('#fuform [type="submit"]');
  await p.waitForSelector('.fu-created', { timeout: 10000 });
  ok('S.2', /Seguimiento creado/.test(await p.innerText('.fu-created')), 'seguimiento creado');
  await p.goto(DEMO_URL.replace(/#.*$/, '') + '#/seguimientos?rol=crm_analyst').catch(() => undefined);
  await p.evaluate(() => { (window as any).goTo?.('followups'); }); await settle(p);
  await p.waitForSelector('#fulist [data-fu-origin]', { timeout: 30000 });
  await p.locator('#fulist [data-fu-origin]', { hasText: 'Embudo de la misión' }).first().click(); await settle(p); await ready(p);
  ok('S.3', /gamificacion/.test(p.url()) && new RegExp(`mision=${mission}`).test(p.url()) && await p.inputValue('#mfdays') === '90', `vuelve al reporte con su contexto: ${p.url()}`);
  // movimiento: las barras animan el cambio, salvo con movimiento reducido
  const tr = await p.$eval('.mf-bar', (b) => getComputedStyle(b).transitionDuration);
  ok('M.1', tr !== '0s', `transición al filtrar: ${tr}`);
  const vs = await axeRun(p); ok('A.axe', vs.length === 0, vs.join(' | ') || 'sin violaciones');
  const m = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  await m.goto(DEMO_URL + '#/gamificacion?rol=crm_analyst'); await settle(m); await ready(m);
  ok('mob', (await m.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 1, 'sin desborde a 390 px');
  ok('rm', await m.$eval('.mf-bar', (b) => getComputedStyle(b).transitionDuration) === '0s', 'sin transición con movimiento reducido');
  console.log(out.join('\n')); console.log('errores JS:', errs.join(' | ') || 'ninguno'); finish(out, errs);
});
