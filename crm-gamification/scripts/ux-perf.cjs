/**
 * Carga y fluidez de las pantallas con gráficas y animación (antes/después, misma máquina).
 * Por pantalla: ms desde el clic en el menú hasta que la vista deja de decir «Cargando…» y no quedan
 * recomendaciones calculándose; tareas largas (>50 ms) del hilo principal y su duración total;
 * el peor salto entre cuadros medido con requestAnimationFrame durante la carga.
 * Es tiempo del navegador sobre la demo estática (el «servidor» corre en la página): no mide la red.
 *
 * Uso: node scripts/ux-perf.cjs dist/index.html salida.json [etiqueta] [repeticiones=5]
 */
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const [file, out, tag = 'run', reps = '5'] = process.argv.slice(2);
if (!file || !out) { console.error('uso: node scripts/ux-perf.cjs dist/index.html salida.json [etiqueta] [repeticiones]'); process.exit(2); }
const SCREENS = [['tower', 'tenant_admin'], ['analytics', 'crm_analyst'], ['gamification', 'crm_analyst'], ['profile', 'crm_analyst'], ['builder', 'crm_analyst'], ['loyalty', 'support']];
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };

(async () => {
  const browser = await chromium.launch();
  const res = [];
  for (const [tab, role] of SCREENS) {
    const runs = [];
    for (let i = 0; i < Number(reps); i++) {
      const p = await browser.newPage({ viewport: { width: 1366, height: 900 } });
      await p.goto(`file://${path.resolve(file)}#/control-tower?rol=${role}`); await p.waitForSelector('#tabs [data-k]', { timeout: 90000 }); await p.waitForTimeout(800);
      await p.evaluate(() => {
        window.__lt = []; new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__lt.push(e.duration); }).observe({ type: 'longtask', buffered: false });
        window.__gap = 0; let last = performance.now(); const tick = (t) => { window.__gap = Math.max(window.__gap, t - last); last = t; if (!window.__stopRaf) requestAnimationFrame(tick); }; requestAnimationFrame(tick);
      });
      const t0 = await p.evaluate(() => performance.now());
      await p.evaluate((k) => window.__goTab(k), tab);
      await p.waitForFunction(() => !/Cargando…|Calculando/.test(document.querySelector('#view')?.textContent ?? ''), null, { timeout: 60000 });
      if (tab === 'profile') { await p.click('#plist tbody a'); await p.waitForSelector('#pdetail-h', { timeout: 30000 }); }
      const m = await p.evaluate((t0) => { window.__stopRaf = true; return { ms: performance.now() - t0, longtasks: window.__lt.length, longtask_ms: window.__lt.reduce((a, b) => a + b, 0), worst_frame_gap_ms: window.__gap }; }, t0);
      runs.push(m); await p.close();
    }
    const r = { pantalla: tab, rol: role, repeticiones: runs.length, ms_mediana: Math.round(median(runs.map((x) => x.ms))), tareas_largas_mediana: median(runs.map((x) => x.longtasks)), ms_tareas_largas_mediana: Math.round(median(runs.map((x) => x.longtask_ms))), peor_salto_cuadro_ms_mediana: Math.round(median(runs.map((x) => x.worst_frame_gap_ms))) };
    res.push(r); console.log(JSON.stringify(r));
  }
  await browser.close();
  fs.writeFileSync(out, JSON.stringify({ etiqueta: tag, fecha: new Date().toISOString(), nota: 'Tiempo del navegador sobre la demo estática; misma máquina para antes y después. No es capacidad del backend.', pantallas: res }, null, 2));
})();
