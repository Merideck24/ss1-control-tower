// «Siguiente acción recomendada» en Analítica (impacto de recorridos, fuentes, tratamiento vs. control, experimentos,
// abuso de bonos) y en la Cola de fallas: cada bloque trae hallazgo, acción, fundamento y medición; el acceso directo
// lleva al lugar señalado con el contexto (sección y fila de la fuente); los filtros de la cola viven en la URL y
// sobreviven a la recarga; el seguimiento se crea desde el reporte. Axe y 390 px. Datos de la demo (sintéticos).
import { test } from '@playwright/test';
import { AXE, DEMO_URL, finish } from '../lib/env.ts';
const out: string[] = []; const ok = (id: string, c: boolean, d = '') => out.push(`${c ? 'OK  ' : 'FAIL'} ${id} ${d}`);
type P = import('@playwright/test').Page;
const settle = (p: P) => p.waitForFunction(() => !/Cargando…/.test(document.querySelector('#view')?.textContent ?? ''), null, { timeout: 90000 });
const KEYS = ['journey_impact', 'acq_sources', 'campaign_uplift', 'experiments', 'bonus_abuse'];

test('Reportes: siguiente acción en Analítica y Cola de fallas, con contexto, recarga y seguimiento', async ({ browser }) => {
  test.setTimeout(300_000);
  const errs: string[] = [];
  const p = await browser.newPage({ viewport: { width: 1280, height: 950 } }); p.on('pageerror', (e) => errs.push(e.message));
  await p.goto(DEMO_URL + '#/analitica?rol=tenant_admin'); await settle(p);
  await p.waitForSelector('[data-nextaction="acq_sources"]', { timeout: 90000 });
  for (const k of KEYS) {
    const el = await p.$(`[data-nextaction="${k}"]`);
    const t = el ? await el.innerText() : '';
    ok(`N.${k}`, ['Hallazgo', 'Acción', 'Fundamento', 'Medición'].every((w) => t.includes(w)), t.replace(/\s+/g, ' ').slice(0, 110));
  }
  const all = await p.innerText('#view');
  ok('N.plural', !/\b1 experimentos\b/.test(all), 'concordancia en singular');
  ok('N.rg', !/bloquear (el )?(depósito|juego)|deposita ya|apuesta ya/i.test(all), 'sin presión para jugar ni bloqueo de depósitos');
  // acceso directo de fuentes: lleva a la sección y marca la fila de la fuente
  await p.click('[data-na-go="acq_sources"]'); await settle(p);
  await p.waitForSelector('tr.row-sel[data-fuente]', { timeout: 30000 });
  const url = p.url();
  ok('A.1', /reporte=acq_sources/.test(url) && /fuente=/.test(url), url);
  const focused = await p.evaluate(() => (document.activeElement as HTMLElement | null)?.matches('tr.row-sel') ?? false);
  const inView = await p.$eval('tr.row-sel', (r) => { const b = r.getBoundingClientRect(); return b.top >= 0 && b.bottom <= innerHeight; });
  ok('A.2', focused && inView, `fila marcada, enfocada y visible (${focused}/${inView})`);
  await p.reload(); await settle(p); await p.waitForSelector('[data-nextaction="acq_sources"]', { timeout: 90000 });
  ok('A.3', (await p.locator('tr.row-sel[data-fuente]').count()) === 1, 'la fila sigue marcada tras recargar');
  const vs = await (async () => { await p.addScriptTag({ content: AXE }); return p.evaluate(async () => (await (window as any).axe.run('#view')).violations.map((v: any) => `${v.id}(${v.nodes.length}) ${v.nodes[0].html.slice(0, 90)}`)); })();
  ok('A.axe', vs.length === 0, vs.join(' | ') || 'sin violaciones');

  // Cola de fallas: siguiente acción con los filtros, filtros en la URL tras recargar
  const f = await browser.newPage({ viewport: { width: 1280, height: 950 } }); f.on('pageerror', (e) => errs.push(e.message));
  await f.goto(DEMO_URL + '#/cola-de-fallas?rol=crm_analyst'); await f.waitForSelector('[data-nextaction="failures"]', { timeout: 90000 });
  const nf = await f.innerText('[data-nextaction="failures"]');
  ok('F.1', ['Hallazgo', 'Acción', 'Fundamento', 'Medición'].every((w) => nf.includes(w)), nf.replace(/\s+/g, ' ').slice(0, 120));
  await f.click('[data-na-go="failures"]'); await settle(f); await f.waitForSelector('#fqf', { timeout: 30000 });
  const reason = await f.inputValue('#fqf [name=reason]');
  ok('F.2', !!reason && new RegExp(`reason=${encodeURIComponent(reason)}`).test(f.url()), `el acceso directo filtra por motivo: ${reason}`);
  await f.selectOption('#fqf [name=status]', 'transitoria'); await f.click('#fqf button[type=submit]'); await settle(f);
  await f.reload(); await settle(f); await f.waitForSelector('#fqf', { timeout: 60000 });
  ok('F.3', /status=transitoria/.test(f.url()) && await f.inputValue('#fqf [name=status]') === 'transitoria', 'filtros en la URL tras recargar');
  await f.click('#fqclear'); await settle(f); await f.waitForSelector('[data-nextaction="failures"]', { timeout: 60000 });
  ok('F.4', !/status=|reason=/.test(f.url()) && await f.inputValue('#fqf [name=status]') === '', 'limpiar quita los filtros');
  // seguimiento desde el reporte
  await f.click('[data-na-fu="failures"]'); await f.waitForSelector('[data-na-slot="failures"] #fuform');
  await f.fill('#fuform [name="owner"]', 'operaciones@ss1'); await f.click('#fuform [type="submit"]');
  await f.waitForSelector('.fu-created', { timeout: 10000 });
  ok('S.1', /Seguimiento creado/.test(await f.innerText('.fu-created')), 'seguimiento creado desde la cola');
  const m = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await m.goto(DEMO_URL + '#/analitica?rol=tenant_admin'); await settle(m); await m.waitForSelector('[data-nextaction="acq_sources"]', { timeout: 90000 });
  ok('mob', (await m.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 1, 'sin desborde a 390 px');
  console.log(out.join('\n')); console.log('errores JS:', errs.join(' | ') || 'ninguno'); finish(out, errs);
});
