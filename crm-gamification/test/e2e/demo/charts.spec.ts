// Gráficas del backoffice: cada una dice unidad, período y base de comparación, da acceso a sus valores (tabla), y el
// detalle de un punto (ratón o teclado) se abre conservando los filtros, también tras recargar. Estados con datos
// SINTÉTICOS generados en la prueba: vacío (sin dibujar una línea en cero), parcial (último punto incompleto),
// tardío (dato con retraso) y gran volumen (tabla acotada con descarga). Axe, 390 px y movimiento reducido.
import { test } from '@playwright/test';
import { AXE, DEMO_URL, finish } from '../lib/env.ts';
const out: string[] = []; const ok = (id: string, c: boolean, d = '') => out.push(`${c ? 'OK  ' : 'FAIL'} ${id} ${d}`);
type P = import('@playwright/test').Page;
const settle = (p: P) => p.waitForFunction(() => !/Cargando…/.test(document.querySelector('#view')?.textContent ?? ''), null, { timeout: 90000 });
const axeRun = async (p: P) => { await p.addScriptTag({ content: AXE }); return p.evaluate(async () => (await (window as any).axe.run('#view')).violations.map((v: any) => `${v.id}(${v.nodes.length}) ${v.nodes[0].html.slice(0, 90)}`)); };

test('Gráficas: unidad, período y base; detalle que conserva filtros; vacío, parcial, tardío y volumen', async ({ browser }) => {
  test.setTimeout(300_000);
  const errs: string[] = [];
  const p = await browser.newPage({ viewport: { width: 1280, height: 950 } }); p.on('pageerror', (e) => errs.push(e.message));
  await p.goto(DEMO_URL + '#/control-tower?rol=crm_analyst'); await p.waitForSelector('#chart-money svg', { timeout: 90000 }); await settle(p);
  // 1. el filtro de período viaja en la URL y sobrevive a la recarga
  await p.selectOption('#perfDays', '30'); await p.waitForSelector('#chart-money svg'); await settle(p);
  ok('F.1', /periodo=30/.test(p.url()), p.url());
  await p.reload(); await p.waitForSelector('#chart-money svg', { timeout: 90000 }); await settle(p);
  ok('F.2', await p.inputValue('#perfDays') === '30', 'período conservado tras recargar');
  // 2. unidad, período y base en cada gráfica
  for (const id of ['chart-money', 'chart-counts', 'chart-payback']) {
    const meta = await p.$eval(`[data-chartmeta="${id}"]`, (x) => x.textContent ?? '').catch(() => '');
    ok(`M.${id}`, /Unidad:/.test(meta) && /Período:/.test(meta) && /Comparación:/.test(meta), meta.slice(0, 140));
  }
  ok('M.30', /30 días/.test(await p.$eval('[data-chartmeta="chart-money"]', (x) => x.textContent ?? '')), 'el período de la gráfica sigue al filtro');
  // 3. detalle con teclado: flecha y Enter; conserva el filtro y se restaura al recargar
  await p.focus('#chart-money'); await p.keyboard.press('ArrowLeft'); await p.keyboard.press('ArrowLeft'); await p.keyboard.press('Enter');
  await p.waitForSelector('[data-drill="chart-money"]', { timeout: 10000 }).catch(() => undefined);
  const dr = await p.innerText('[data-drill="chart-money"]').catch(() => '');
  ok('D.1', /Inversión/.test(dr) && /NGR/.test(dr) && /frente al día anterior/.test(dr), dr.replace(/\s+/g, ' ').slice(0, 160));
  ok('D.2', /detalle=chart-money/.test(p.url()) && /periodo=30/.test(p.url()), 'el detalle y el filtro están en la URL');
  await p.reload(); await p.waitForSelector('#chart-money svg', { timeout: 90000 }); await settle(p);
  ok('D.3', (await p.innerText('[data-drill="chart-money"]').catch(() => '')) === dr && await p.inputValue('#perfDays') === '30', 'tras recargar: mismo detalle y mismo filtro');
  await p.click('[data-drill="chart-money"] [data-drill-close]');
  ok('D.4', !(await p.$('[data-drill="chart-money"]')) && !/detalle=/.test(p.url()) && /periodo=30/.test(p.url()), 'cerrar quita el detalle y conserva el filtro');
  await p.click('#chart-payback'); await p.waitForSelector('[data-drill="chart-payback"]', { timeout: 10000 }).catch(() => undefined);
  ok('D.5', /Día \d+/.test(await p.innerText('[data-drill="chart-payback"]').catch(() => '')), 'detalle con el ratón en la de cohortes');
  // 4. tabla de valores accesible
  ok('V.1', await p.locator('[data-chartmeta="chart-money"] ~ details summary, #chart-money ~ details summary').first().isVisible(), 'acceso a los valores en tabla');
  const vs = await axeRun(p); ok('A.axe', vs.length === 0, vs.join(' | ') || 'sin violaciones');
  // 5. estados con datos sintéticos
  const st = await p.evaluate(() => {
    const w = window as any; const day = (i: number) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);
    const base = { aria: 'Sintética', xTitle: 'Día', xFmt: String, xTick: String, yFmt: String, yTick: String, meta: { unit: 'jugadores', period: 'sintético', base: 'día anterior' } };
    const mk = (n: number, extra = {}) => ({ ...base, x: Array.from({ length: n }, (_, i) => day(i)), series: [{ label: 'Serie', color: 'var(--series-1)', values: Array.from({ length: n }, (_, i) => (i % 7) + 1) }], ...extra });
    const empty = w.chartPlaceholder('syn-empty', { ...base, x: [], series: [{ label: 'Serie', color: 'red', values: [] }] });
    const nulls = w.chartPlaceholder('syn-nulls', { ...mk(5), series: [{ label: 'Serie', color: 'red', values: [null, null, null, null, null] }] });
    const partial = w.chartPlaceholder('syn-partial', mk(10, { partialLast: true }));
    const late = w.chartPlaceholder('syn-late', mk(10, { asOf: new Date(Date.now() - 30 * 3600e3).toISOString(), lateAfterH: 24 }));
    const fresh = w.chartPlaceholder('syn-fresh', mk(10, { asOf: new Date().toISOString(), lateAfterH: 24 }));
    const big = w.chartPlaceholder('syn-big', mk(1000));
    const host = document.createElement('div'); host.style.width = '600px'; host.innerHTML = big + partial; document.body.appendChild(host);
    let drawErr = ''; try { w.drawCharts(); } catch (e) { drawErr = String(e); }
    const rows = host.querySelectorAll('details table tr').length;
    const dashed = !!host.querySelector('#syn-partial path[stroke-dasharray]');
    host.remove();
    return { empty, nulls, partial, late, fresh, big, drawErr, rows, dashed };
  });
  ok('S.empty', /Sin datos/.test(st.empty) && /verifica la fuente o amplía el período/.test(st.empty) && !/class="chart"/.test(st.empty), 'vacío: sin línea en cero y con la acción');
  ok('S.nulls', /Sin datos/.test(st.nulls), 'serie sin valores = vacío');
  ok('S.partial', /incompleto/.test(st.partial) && st.dashed, 'parcial: aviso y último tramo punteado');
  ok('S.late', /retraso/.test(st.late) && !/retraso/.test(st.fresh), 'tardío solo cuando corresponde');
  ok('S.big', st.drawErr === '' && /Descargar CSV/.test(st.big) && /últimos 120 de 1\.?000/.test(st.big), `volumen: ${st.drawErr || 'dibuja'}; tabla acotada a ${st.rows - 1} filas visibles`);
  // 6. movimiento reducido y pantallas pequeñas
  const m = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  await m.goto(DEMO_URL + '#/control-tower?rol=crm_analyst&periodo=30'); await m.waitForSelector('#chart-money svg', { timeout: 90000 }); await settle(m);
  ok('mob', (await m.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 1, 'sin desborde a 390 px');
  ok('mob.f', await m.inputValue('#perfDays') === '30', 'el filtro llega por la URL');
  const anim = await m.evaluate(() => [...document.querySelectorAll('#view *')].filter((e) => getComputedStyle(e).animationName !== 'none' && getComputedStyle(e).animationDuration !== '0s').length);
  ok('rm', anim === 0, `animaciones activas con movimiento reducido: ${anim}`);
  console.log(out.join('\n')); console.log('errores JS:', errs.join(' | ') || 'ninguno'); finish(out, errs);
});
