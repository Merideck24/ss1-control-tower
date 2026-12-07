/**
 * Métricas de las tareas principales del operador y del jugador (línea base y repetición).
 *
 * Simula a un operador que conoce el objetivo pero no la interfaz: busca la acción por su texto visible,
 * en el orden en que aparece en pantalla, y solo usa lo que la propia pantalla ofrece (sin URLs internas
 * ni atajos de prueba). Por cada tarea registra:
 *  - completada: si se llegó al resultado verificable,
 *  - pasos: clics y campos rellenados,
 *  - ms: tiempo de reloj del navegador (no es capacidad del backend),
 *  - errores: mensajes de error vistos o excepciones de la página,
 *  - contexto: si la pantalla de destino ya traía el jugador, segmento o período de origen,
 *  - bloqueo: por qué no se completó, si no se completó.
 *
 * Uso: node scripts/ux-tasks.cjs dist/index.html salida.json [etiqueta]
 */
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const [file, out, tag = 'run'] = process.argv.slice(2);
if (!file || !out) { console.error('uso: node scripts/ux-tasks.cjs dist/index.html salida.json [etiqueta]'); process.exit(2); }
const URL0 = 'file://' + path.resolve(file);

async function task(browser, name, role, fn, viewport = { width: 1366, height: 900 }) {
  const p = await browser.newPage({ viewport });
  const errs = []; p.on('pageerror', (e) => errs.push(e.message));
  await p.goto(`${URL0}#/control-tower?rol=${role}`); await p.waitForSelector('#tabs [data-k]', { timeout: 90000 });
  await p.evaluate(() => localStorage.clear()); await p.reload(); await p.waitForSelector('#tabs [data-k]', { timeout: 90000 }); await p.waitForTimeout(800);
  const m = { tarea: name, rol: role, completada: false, pasos: 0, ms: 0, errores: 0, contexto: null, bloqueo: null, notas: [] };
  const t0 = Date.now();
  const ctx = {
    p, m,
    async click(sel, opts = {}) { const l = p.locator(sel).first(); if (!(await l.count())) return false; await l.scrollIntoViewIfNeeded().catch(() => {}); await l.click(opts); m.pasos++; await p.waitForTimeout(250); await idle(p); return true; },
    async fill(sel, v) { const l = p.locator(sel).first(); if (!(await l.count())) return false; await l.fill(v); m.pasos++; return true; },
    async select(sel, v) { const l = p.locator(sel).first(); if (!(await l.count())) return false; await l.selectOption(v); m.pasos++; await idle(p); return true; },
    async tab(label) { if (await p.locator('#menuBtn').isVisible()) { await p.click('#menuBtn'); m.pasos++; } return ctx.click(`#tabs button:has-text("${label}")`); },
    has: async (sel) => (await p.locator(sel).count()) > 0,
    text: async (sel) => ((await p.locator(sel).first().textContent().catch(() => '')) ?? '').trim(),
    block(why) { m.bloqueo = why; },
  };
  try { await fn(ctx); } catch (e) { m.bloqueo ??= `excepción del guion: ${String(e.message).split('\n')[0]}`; }
  m.ms = Date.now() - t0;
  m.errores = errs.length + await p.locator('#view .card.bad, #view p.bad[role=alert]').count().catch(() => 0);
  await p.close();
  return m;
}
const idle = (p) => p.waitForFunction(() => !/Cargando…/.test(document.querySelector('#view')?.textContent ?? ''), null, { timeout: 30000 }).catch(() => {});

const TASKS = [
  // T1 · Crear un seguimiento para un jugador desde su perfil
  ['T1 Crear seguimiento desde el perfil 360', 'crm_analyst', async (c) => {
    await c.tab('Perfil 360'); await c.click('#plist tbody tr td, #plist tr td');
    const pid = await c.p.evaluate(() => document.querySelector('#pdetail h2')?.textContent ?? '');
    if (!(await c.has('#pdetail button:has-text("Crear seguimiento")'))) {
      // el operador busca otra vía: Centro de acciones
      await c.tab('Centro de acciones');
      if (!(await c.has('#view button:has-text("Nuevo seguimiento")'))) { c.m.contexto = false; return c.block('No hay forma de crear un seguimiento para un jugador: solo se crean desde alertas u oportunidades.'); }
      await c.click('#view button:has-text("Nuevo seguimiento")');
      c.m.contexto = false; c.m.notas.push('Tuvo que salir del perfil y volver a escribir el jugador.');
      return c.block('El formulario no trae el jugador.');
    }
    await c.click('#pdetail button:has-text("Crear seguimiento")');
    c.m.contexto = (await c.p.locator('#fuform [name=player_id]').inputValue().catch(() => '')) !== '' ;
    await c.fill('#fuform [name=title]', 'Llamar para confirmar datos de contacto');
    await c.click('#fuform button[type=submit]');
    c.m.completada = await c.has('.furesult:has-text("creado")');
    if (!c.m.completada) c.block('No se confirmó la creación.');
    c.m.notas.push(`jugador: ${pid.slice(0, 40)}`);
  }],
  // T2 · Iniciar una campaña desde un segmento
  ['T2 Iniciar campaña desde un segmento', 'crm_analyst', async (c) => {
    await c.tab('Segmentos'); await c.click('#view button:has-text("Usar")'); await c.click('#prev');
    if (!(await c.has('#view button:has-text("Crear campaña")'))) {
      await c.tab('Constructor');
      const carries = await c.p.evaluate(() => /segmento/i.test(document.querySelector('#bcard')?.textContent ?? ''));
      c.m.contexto = false;
      return c.block(carries ? 'El Constructor no recibe el segmento elegido.' : 'No hay campañas por segmento: el Constructor solo inicia recorridos por evento y no recibe el segmento.');
    }
    await c.click('#view button:has-text("Crear campaña")');
    c.m.contexto = await c.has('#cw [data-cw-audience]:not(:empty)');
    await c.fill('#cw [name=name]', 'Reactivación por segmento');
    for (const step of ['objetivo', 'audiencia', 'canal', 'mensaje', 'calendario', 'medicion']) { if (await c.has(`#cw [data-cw-next="${step}"]`)) await c.click(`#cw [data-cw-next="${step}"]`); }
    await c.click('#cw button:has-text("Vista previa")');
    const prev = await c.has('#cw .cwpreview:has-text("Audiencia estimada")');
    await c.click('#cw button:has-text("Guardar borrador")');
    c.m.completada = prev && await c.has('#cw .cwsaved');
    if (!c.m.completada) c.block('No se llegó a la vista previa y el borrador guardado.');
  }],
  // T3 · Construir un recorrido y simularlo con un perfil de prueba
  ['T3 Construir y simular un recorrido', 'crm_analyst', async (c) => {
    await c.tab('Constructor');
    if (await c.has('#btemplates button')) { await c.click('#btemplates button'); }
    else { c.m.notas.push('Sin plantillas: parte del borrador vacío.'); }
    if (await c.has('#bsimdraft')) {
      await c.click('#bsimdraft');
      c.m.completada = await c.has('#bsimout li');
      c.m.contexto = await c.has('#bcanvas-wrap .on-path');
      if (!c.m.completada) c.block('La simulación del borrador no devolvió pasos.');
    } else {
      // vía disponible: simular un recorrido publicado (no el que se está construyendo)
      await c.click('[data-sim]');
      const ok = await c.has('[data-simout] li');
      c.m.contexto = false;
      c.block(ok ? 'Solo se pueden simular recorridos ya guardados; el borrador del lienzo no se simula y el camino no se resalta en el lienzo.' : 'Simulación no disponible.');
    }
  }],
  // T4 · Interpretar el perfil 360 (las tres preguntas en la primera vista)
  ['T4 Interpretar un perfil 360', 'crm_analyst', async (c) => {
    await c.tab('Perfil 360'); await c.click('#plist tbody tr td, #plist tr td');
    const vh = c.p.viewportSize().height;
    const found = await c.p.evaluate((vh) => {
      const d = document.querySelector('#pdetail'); if (!d) return {};
      const vis = (re) => [...d.querySelectorAll('h2,h3,dt,b,strong,.lbl,summary,.q')].some((e) => re.test(e.textContent) && e.getBoundingClientRect().top < vh);
      return { paso: vis(/qué pasó|últimos eventos|línea de tiempo/i), recorrido: vis(/recorrido|etapa/i), accion: vis(/acci[oó]n permitida|próxima acción|qué se puede hacer/i) };
    }, vh);
    c.m.notas.push(JSON.stringify(found));
    c.m.completada = !!(found.paso && found.recorrido && found.accion);
    c.m.contexto = true;
    if (!c.m.completada) c.block('La primera vista no responde las tres preguntas: ' + Object.entries(found).filter(([, v]) => !v).map(([k]) => k).join(', '));
  }],
  // T5 · Resolver un seguimiento con su resultado
  ['T5 Resolver un seguimiento', 'crm_analyst', async (c) => {
    await c.tab('Control Tower');
    await c.click('#view button:has-text("Crear acción"), #view button:has-text("Convertir en acción")');
    await c.tab('Centro de acciones');
    const sel = '#view tr:not([hidden]) select[name=to]';
    if (!(await c.has(sel))) await c.click('#view [data-aopen][aria-expanded="false"]'); // si ya llegó abierta, no se cierra
    if (!(await c.has(sel))) return c.block('No se encontró el formulario para cambiar el estado.');
    await c.select(sel, 'investigating'); await c.click('#view tr:not([hidden]) form button[type=submit]');
    if (!(await c.has(sel))) await c.click('#view [data-aopen]');
    await c.select(sel, 'resolved');
    await c.fill('#view tr:not([hidden]) [name=note]', 'Revisado con el equipo; se ajustó la campaña.');
    if (await c.has('#view [name=result]')) await c.fill('#view [name=result]', 'Campaña ajustada');
    await c.click('#view tr:not([hidden]) form button[type=submit]');
    c.m.completada = await c.has('#view .status-chip.resolved');
    c.m.contexto = await c.has('#view a:has-text("Ver origen"), #view button:has-text("Ver origen")');
    if (!c.m.completada) c.block('No quedó resuelta.');
  }],
  // T6 · Actuar desde un reporte (Analítica)
  ['T6 Actuar desde un reporte', 'crm_analyst', async (c) => {
    await c.tab('Analítica');
    if (!(await c.has('#view .nextrec'))) { c.m.contexto = false; return c.block('El reporte no trae una siguiente acción recomendada.'); }
    await c.click('#view .nextrec [data-rec-go]');
    // el acceso directo abre otra pantalla con el contexto (barra .handoff) o el formulario de seguimiento con el contexto precargado
    c.m.contexto = await c.has('.handoff') || await c.has('#fuform .chip');
    if (await c.has('#fuform')) { await c.click('#fuform button[type=submit]'); c.m.completada = await c.has('.furesult'); }
    else c.m.completada = c.m.contexto;
    if (!c.m.completada) c.block('El acceso directo no llevó el contexto.');
  }],
  // T7 · Jugador: de la misión asignada al recibo del canje
  ['T7 Jugador: misión → canje → recibo', 'support', async (c) => {
    await c.tab('Fidelidad');
    const progress = await c.has('#lout [role=progressbar]');
    const missing = await c.has('#lout :text("Te falta"), #lout :text("faltan")');
    const redeem = await c.has('#lout [data-redeem]');
    if (redeem) await c.click('#lout [data-redeem]');
    const receipt = await c.has('#lout [data-receipt], #lout :text("Recibo")');
    if (receipt && !(await c.has('.receipt'))) await c.click('#lout [data-receipt]'); // tras canjear el recibo ya se muestra
    c.m.completada = progress && redeem && receipt && await c.has('.receipt');
    c.m.contexto = true;
    if (!c.m.completada) c.block(`progreso:${progress} lo-que-falta:${missing} canje:${redeem} recibo:${receipt}`);
  }, { width: 390, height: 844 }],
];

(async () => {
  const browser = await chromium.launch();
  const res = [];
  for (const [n, r, fn, vp] of TASKS) { const m = await task(browser, n, r, fn, vp); res.push(m); console.log(`${m.completada ? 'OK  ' : 'NO  '} ${m.tarea} · ${m.pasos} pasos · ${m.ms} ms · errores ${m.errores} · contexto ${m.contexto}${m.bloqueo ? ' · ' + m.bloqueo : ''}`); }
  await browser.close();
  const summary = { etiqueta: tag, fecha: new Date().toISOString(), completadas: res.filter((x) => x.completada).length, total: res.length, contexto_conservado: res.filter((x) => x.contexto).length, tareas: res };
  fs.writeFileSync(out, JSON.stringify(summary, null, 2));
  console.log(`\n${summary.completadas}/${summary.total} completadas sin ayuda · contexto conservado en ${summary.contexto_conservado}`);
})();
