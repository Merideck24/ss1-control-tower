// Sonda de carga y fluidez en un dispositivo representativo: teléfono Android de gama media emulado (Moto G4 de
// Playwright: 360×640, pantalla táctil) con la CPU 4 veces más lenta (protocolo de DevTools). Para cada pantalla:
// arranque de la demo (su servidor corre en el navegador) y, aparte, cambio de pantalla dentro de la aplicación:
// tiempo hasta que la vista termina de cargar, tareas largas (> 50 ms) y tiempo de bloqueo total; después, fluidez
// al desplazarse y al animar el embudo de misión: cuadros por encima de 33 ms (menos de 30 por segundo). Mediana de 3.
// Datos de la demo (sintéticos). No sustituye la medición en un teléfono real: la emulación no reproduce la GPU ni la red.
// Uso: npm run build:static && node scripts/perf-probe.mjs [dist/index.html] [salida.json]
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const { chromium, devices } = createRequire(join(ROOT, 'package.json'))('playwright');
const PAGE = pathToFileURL(resolve(process.argv[2] ?? join(ROOT, 'dist', 'index.html'))).toString();
const RUNS = 3, CPU = 4;
const SCREENS = [['control-tower', 'Control Tower'], ['analitica', 'Analítica'], ['gamificacion', 'Gamificación'], ['constructor', 'Constructor'], ['perfil-360', 'Perfil 360'], ['business-intelligence', 'Business Intelligence']];

const med = (xs) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
const settled = (p) => p.waitForFunction(() => !/Cargando…/.test(document.querySelector('#view')?.textContent ?? ''), null, { timeout: 180000 });
const frames = (p, ms, act) => p.evaluate(([ms, act]) => new Promise((res) => {
  const ts = []; const end = performance.now() + ms; const h = document.documentElement.scrollHeight - innerHeight;
  if (act === 'filter') { const s = document.querySelector('#mfdays'); if (s) { s.value = s.value === '90' ? '7' : '90'; s.dispatchEvent(new Event('change', { bubbles: true })); } }
  const step = (t) => { ts.push(t); if (act === 'scroll') window.scrollTo(0, (h * (ts.length % 90)) / 90); if (t < end) requestAnimationFrame(step); else res(ts.slice(1).map((x, i) => x - ts[i])); };
  requestAnimationFrame(step);
}), [ms, act]);
const lt = (p) => p.evaluate(() => window.__lt.splice(0));
const tbt = (xs) => Math.round(xs.reduce((a, d) => a + Math.max(0, d - 50), 0));
const b = await chromium.launch();
const runs = []; const errs = [];
for (let r = 0; r < RUNS; r++) {
  const ctx = await b.newContext({ ...devices['Moto G4'] });
  const p = await ctx.newPage(); p.on('pageerror', (e) => errs.push(e.message));
  const cdp = await ctx.newCDPSession(p); await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU });
  await p.addInitScript(() => { window.__lt = []; try { new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__lt.push(e.duration); }).observe({ type: 'longtask', buffered: true }); } catch { /* sin soporte */ } });
  // 1) arranque de la demo: el servidor de la demo corre en el navegador y genera sus datos sintéticos
  let t0 = Date.now();
  await p.goto(`${PAGE}#/auditoria?rol=tenant_admin`); await p.waitForSelector('#tabs [data-k]', { timeout: 180000 }); await settled(p);
  const run = { boot: { ms: Date.now() - t0, tbt_ms: tbt(await lt(p)) }, screens: {} };
  // 2) cambio de pantalla dentro de la aplicación: lo que espera el operador en el uso diario
  for (const [slug, name] of SCREENS) {
    await lt(p);
    t0 = Date.now();
    await p.evaluate((sl) => { location.hash = `#/${sl}?rol=tenant_admin`; }, slug);
    await p.waitForFunction((sl) => location.hash.startsWith(`#/${sl}`), slug); await p.waitForTimeout(30); await settled(p);
    const ms = Date.now() - t0; const l = await lt(p);
    const sc = await frames(p, 1500, 'scroll');
    const anim = slug === 'gamificacion' ? await (async () => { await p.evaluate(() => scrollTo(0, (document.querySelector('#mfcard')?.getBoundingClientRect().top ?? 0) + scrollY - 40)); return frames(p, 900, 'filter'); })() : null;
    run.screens[name] = { ms, long_tasks: l.length, tbt_ms: tbt(l), scroll_slow_pct: Math.round((100 * sc.filter((d) => d > 33.4).length) / Math.max(1, sc.length)), ...(anim ? { anim_slow_pct: Math.round((100 * anim.filter((d) => d > 33.4).length) / Math.max(1, anim.length)), anim_max_frame_ms: Math.round(Math.max(...anim)) } : {}) };
  }
  runs.push(run); await ctx.close();
}
await b.close();
const results = { boot: { ms: med(runs.map((r) => r.boot.ms)), tbt_ms: med(runs.map((r) => r.boot.tbt_ms)) }, screens: SCREENS.map(([, n]) => { const xs = runs.map((r) => r.screens[n]); const k = (f) => (xs[0][f] == null ? undefined : med(xs.map((x) => x[f]))); return { screen: n, ms: k('ms'), long_tasks: k('long_tasks'), tbt_ms: k('tbt_ms'), scroll_slow_pct: k('scroll_slow_pct'), anim_slow_pct: k('anim_slow_pct'), anim_max_frame_ms: k('anim_max_frame_ms') }; }) };
console.log(`Arranque de la demo (datos sintéticos en el navegador): ${results.boot.ms} ms · bloqueo ${results.boot.tbt_ms} ms`);
for (const x of results.screens) console.log(`${x.screen.padEnd(22)} cambio ${String(x.ms).padStart(5)} ms · tareas largas ${x.long_tasks} · bloqueo ${x.tbt_ms} ms · cuadros lentos al desplazar ${x.scroll_slow_pct} %${x.anim_slow_pct != null ? ` · animación del embudo: ${x.anim_slow_pct} % lentos, cuadro máx. ${x.anim_max_frame_ms} ms` : ''}`);
const out = { at: new Date().toISOString(), page: PAGE.split('/').slice(-2).join('/'), device: 'Moto G4 (emulado) · CPU 4 veces más lenta', runs_per_screen: RUNS, js_errors: errs, results, runs };
if (process.argv[3]) writeFileSync(process.argv[3], JSON.stringify(out, null, 2) + '\n');
console.log('errores JS:', errs.join(' | ') || 'ninguno');
