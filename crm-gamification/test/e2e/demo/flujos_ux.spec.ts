/**
 * Recorridos del operador y del jugador de punta a punta, sobre la demo publicada (build estático):
 *  · reporte → seguimiento (con el contexto del reporte) → Centro de acciones → volver al origen;
 *  · Perfil 360 → seguimiento con el jugador precargado;
 *  · persistencia tras recargar, reintento sin duplicados y recuperación de una respuesta perdida;
 *  · misión asignada → canje → recibo (también tras recargar), con y sin movimiento reducido;
 *  · segmento → campaña (pasos, vista previa, borrador retomable) y simulación del borrador en el lienzo.
 * La «respuesta perdida» se simula envolviendo fetch: la petición llega al servidor de la demo y se
 * procesa, pero el navegador recibe un error de red (como un corte de conexión).
 */
import { expect, test, type Page } from '@playwright/test';
import { axe, DEMO_URL } from '../lib/env.ts';

async function open(page: Page, slug: string, role: string) {
  await page.goto(`${DEMO_URL}#/${slug}?rol=${role}`);
  await page.waitForSelector('#tabs [data-k]', { timeout: 90_000 });
  await idle(page);
}
const idle = (page: Page) => page.waitForFunction(() => !/Cargando…/.test(document.querySelector('#view')?.textContent ?? ''), null, { timeout: 60_000 });
/** La próxima petición que cumpla la condición se procesa pero su respuesta «se pierde». */
async function loseNextResponse(page: Page, method: string, path: string) {
  await page.evaluate(([m, pth]) => {
    const orig = window.fetch; let armed = true;
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const res = await orig(input, init);
      if (armed && String(input).startsWith('/api' + pth) && (init?.method ?? 'GET') === m) { armed = false; throw new TypeError('Failed to fetch'); }
      return res;
    };
  }, [method, path]);
}
const pageErrors = (page: Page) => { const errs: string[] = []; page.on('pageerror', (e) => errs.push(e.message)); return errs; };

test('Reporte → seguimiento con contexto → Centro de acciones → volver al origen; persiste tras recargar', async ({ page }) => {
  const errs = pageErrors(page);
  await open(page, 'analitica', 'crm_analyst');
  const rec = page.locator('.nextrec[data-report="analytics"] .rec').first();
  await expect(rec).toBeVisible();
  // las cinco partes de la recomendación
  for (const h of ['Hallazgo', 'Acción', 'Fundamento', 'Medición']) await expect(rec.getByRole('heading', { name: h })).toBeVisible();
  await expect(rec).toContainText('frente a');
  await rec.locator('[data-rec-go]').click();
  const form = page.locator('#fuform');
  await expect(form).toBeVisible();
  // el contexto del reporte viaja con el seguimiento y el título viene propuesto
  await expect(form.locator('.chip')).toContainText([/días/]);
  const title = await form.locator('[name=title]').inputValue();
  expect(title.length).toBeGreaterThan(4);
  await form.locator('button[type=submit]').click();
  const done = page.locator('.furesult');
  await expect(done).toContainText('Seguimiento creado');
  const id = (await done.locator('b').first().textContent())!.trim();
  await done.getByRole('button', { name: 'Ver en el Centro de acciones' }).click();
  await idle(page);
  await expect(page.locator('.handoff')).toContainText('Analítica');
  const row = page.locator(`[data-arow="${id}"]`);
  await expect(row).toContainText('Seguimiento de reporte');
  // llegó abierto: el detalle del seguimiento y su origen
  const det = page.locator(`[data-adet="${id}"]`);
  await expect(det).toBeVisible();
  await expect(det.getByRole('button', { name: /Ver origen: Analítica/ })).toBeVisible();
  // persistencia: tras recargar sigue ahí (la demo reproduce las escrituras del navegador)
  await page.reload(); await page.waitForSelector('#tabs [data-k]'); await idle(page);
  await page.evaluate(() => (window as unknown as { __goTab: (k: string) => void }).__goTab('actions')); await idle(page);
  await expect(page.locator(`[data-arow="${id}"]`)).toHaveCount(1);
  // resolver con resultado registrado
  const opened = page.locator(`[data-adet="${id}"]`);
  if (!(await opened.isVisible())) await page.locator(`[data-aopen="${id}"]`).click();
  await opened.locator('select[name=to]').selectOption('resolved');
  await opened.locator('[name=note]').fill('Se reconfiguró el proveedor de WhatsApp.');
  await opened.locator('[name=result]').fill('Tasa de fallas vuelve a revisarse en 7 días');
  await opened.locator('button[type=submit]').click(); await idle(page);
  if (!(await page.locator(`[data-adet="${id}"]`).isVisible())) await page.locator(`[data-aopen="${id}"]`).click();
  await expect(page.locator(`[data-adet="${id}"]`)).toContainText('Resultado registrado: Tasa de fallas vuelve a revisarse en 7 días');
  // volver al origen con su contexto
  await page.locator(`[data-adet="${id}"]`).getByRole('button', { name: /Ver origen/ }).click(); await idle(page);
  await expect(page.locator('#tabs [aria-current="page"]')).toContainText(/Analítica/);
  await expect(page.locator('.handoff')).toBeVisible();
  expect(errs).toEqual([]);
});

test('Perfil 360: tres preguntas, línea de tiempo unificada y seguimiento con el jugador; validación junto al campo y reintento sin duplicados', async ({ page }) => {
  const errs = pageErrors(page);
  await open(page, 'perfil-360', 'crm_analyst');
  await page.locator('#plist tbody a').first().click();
  const d = page.locator('#pdetail');
  for (const q of ['¿Qué pasó?', '¿En qué recorrido está?', '¿Qué acción está permitida ahora?']) await expect(d.getByRole('heading', { name: q })).toBeInViewport();
  await expect(d).toContainText('Antes de cualquier marketing');
  // línea de tiempo: filtros por tipo y fuente en cada fila
  await expect(d.locator('.tl li').first()).toContainText(/PAM|CRM|Gamificación/);
  const filt = d.locator('[data-tlf="pam"]');
  if (await filt.isEnabled()) { await filt.click(); await expect(d.locator('.tl li').first()).toHaveClass(/tl-pam/); await expect(d.locator('.tl li:not(.tl-pam)')).toHaveCount(0); }
  const pid = (await d.locator('#pdetail-h').textContent())!.split(' · ')[0].trim();
  await d.getByRole('button', { name: 'Crear seguimiento' }).first().click();
  const form = page.locator('#fuform');
  await expect(form.locator('[name=player_id]')).toHaveValue(pid);
  // error junto al campo, el resto de los datos se conserva
  await form.locator('[name=title]').fill('ab');
  await form.locator('[name=owner]').fill('soporte@rumbawin');
  await form.locator('button[type=submit]').click();
  await expect(page.locator('#fu-title-err')).toContainText('mínimo 4 caracteres');
  await expect(form.locator('[name=title]')).toHaveAttribute('aria-invalid', 'true');
  await expect(form.locator('[name=owner]')).toHaveValue('soporte@rumbawin');
  await form.locator('[name=title]').fill('Confirmar datos de contacto');
  // la primera respuesta se pierde: la pantalla conserva lo escrito y ofrece reintentar
  await loseNextResponse(page, 'POST', '/actions');
  await form.locator('button[type=submit]').click();
  await expect(page.locator('#fu-gen')).toContainText('no se creará dos veces');
  await expect(form.locator('[name=title]')).toHaveValue('Confirmar datos de contacto');
  await form.getByRole('button', { name: 'Reintentar' }).click();
  await expect(page.locator('.furesult')).toContainText('ya existía (no se duplicó)');
  const n = await page.evaluate(async (p) => (await (await fetch('/api/actions?player=' + encodeURIComponent(p), { headers: { 'x-tenant-id': 'tenant-rumbawin', 'x-roles': 'crm_analyst', 'x-actor': 'e2e' } })).json()).items.filter((a: { title: string }) => a.title === 'Confirmar datos de contacto').length, pid);
  expect(n).toBe(1);
  await page.getByRole('button', { name: /Seguir en/ }).click(); await idle(page);
  // el seguimiento aparece en la línea de tiempo del jugador
  await expect(page.locator('#pdetail .tl-seguimiento')).toContainText('Confirmar datos de contacto');
  expect(errs).toEqual([]);
});

for (const motion of ['no-preference', 'reduce'] as const) {
  test(`Jugador: misión → canje → recibo (movimiento ${motion}), recibo tras recargar y reintento sin doble cobro`, async ({ page }) => {
    const errs = pageErrors(page);
    await page.emulateMedia({ reducedMotion: motion });
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, 'fidelidad', 'support');
    const w = page.locator('#lout');
    await expect(w.locator('[role=progressbar]').first()).toBeVisible();
    await expect(w).toContainText(/Te falta|Completada|No disponible/);
    const btn = w.locator('[data-redeem]').first();
    await expect(btn).toBeVisible();
    const coins = async () => Number((await w.locator('.chip.brand', { hasText: 'monedas' }).first().textContent())!.replace(/\D/g, ''));
    const before = await coins();
    await loseNextResponse(page, 'POST', '/gamification/store/redeem');
    await btn.click();
    await expect(w.getByRole('button', { name: 'Reintentar canje' })).toBeVisible();
    await w.getByRole('button', { name: 'Reintentar canje' }).click();
    // la confirmación llega después de la respuesta registrada; el mismo significado sin animación
    const conf = page.locator('#redeemok .confirm');
    await expect(conf).toContainText(/Canje confirmado y registrado|Canje reembolsado/);
    if (motion === 'reduce') await expect(conf).not.toHaveClass(/pop/); else await expect(conf).toHaveClass(/pop/);
    const receipt = w.locator('.receipt');
    await expect(receipt).toContainText('Recibo del canje');
    await expect(receipt).toContainText(/Entregado|Reembolsado/);
    const number = (await receipt.locator('code').textContent())!.trim();
    // un solo cobro aunque hubo dos envíos
    const redemptions = await w.locator('.canjes li').count();
    expect(redemptions).toBe(1);
    const after = await coins();
    expect(before - after === 0 || before - after > 0).toBe(true);
    // tras recargar el recibo sigue disponible en «Mis canjes»
    await page.reload(); await page.waitForSelector('#lout [role=progressbar]', { timeout: 60_000 });
    await expect(w.locator('.canjes li')).toHaveCount(1);
    await w.locator('[data-receipt]').click();
    await expect(w.locator('.receipt code')).toHaveText(number);
    expect(await axe(page, '#lout')).toEqual([]);
    expect(errs).toEqual([]);
  });
}

test('Segmento → campaña: pasos, validación, vista previa con exclusiones y borrador que se retoma tras recargar', async ({ page }) => {
  const errs = pageErrors(page);
  await open(page, 'segmentos', 'crm_analyst');
  await page.locator('#view button', { hasText: 'Usar' }).first().click();
  await expect(page.locator('#segout')).toContainText('Tamaño');
  await page.locator('#segcw').click(); await idle(page);
  const cw = page.locator('#cw');
  await expect(cw.locator('[data-cw-audience]')).toContainText('Segmento');
  await expect(page.locator('.handoff')).toContainText('Segmentos');
  // sin nombre no avanza y lo dice junto al campo
  await cw.locator('[data-cw-next="audiencia"]').click();
  await expect(page.locator('#cw-objetivo-err')).toContainText('nombre');
  await cw.locator('[name=name]').fill('Reactivación e2e');
  for (const s of ['audiencia', 'canal', 'mensaje', 'calendario', 'medicion']) await cw.locator(`[data-cw-next="${s}"]`).click();
  await cw.getByRole('button', { name: 'Vista previa' }).click();
  const pv = cw.locator('.cwpreview');
  for (const t of ['Audiencia estimada', 'Excluidos por política', 'Horario silencioso', 'Calendario']) await expect(pv).toContainText(t);
  await expect(pv).toContainText('Aprobador');
  await cw.getByRole('button', { name: 'Guardar borrador' }).click();
  await expect(cw.locator('.cwsaved')).toContainText('Borrador guardado');
  // se retoma después de recargar
  await page.reload(); await page.waitForSelector('#tabs [data-k]'); await idle(page);
  await page.evaluate(() => (window as unknown as { __goTab: (k: string) => void }).__goTab('builder')); await idle(page);
  await expect(page.locator('#cw [name=name]')).toHaveValue('Reactivación e2e');
  await page.locator('#cw summary', { hasText: 'Borradores de campaña' }).click();
  await expect(page.locator('#cw .cwdrafts')).toContainText('Reactivación e2e');
  expect(errs).toEqual([]);
});

test('Constructor: plantilla, lista accesible, simulación del borrador con camino resaltado y bloque que bloquea', async ({ page }) => {
  const errs = pageErrors(page);
  await open(page, 'constructor', 'crm_analyst');
  await page.locator('#btemplates button', { hasText: 'Bienvenida' }).click(); await idle(page);
  await expect(page.locator('.vbanner')).toContainText('borrador');
  // lista de pasos por teclado y búsqueda
  await page.locator('.blist summary').click();
  await page.locator('#bfind').fill('kyc');
  await expect(page.locator('#blist li')).toHaveCount(1);
  await page.locator('#blist [data-blsel]').focus(); await page.keyboard.press('Enter');
  await expect(page.locator('#binspector .flowhelp')).toContainText('Recibe');
  await expect(page.locator('#binspector .flowhelp')).toContainText('si se cumple');
  await page.locator('#bsimdraft').click();
  await expect(page.locator('#bsimout .simsteps li').first()).toBeVisible();
  await expect(page.locator('#bcanvas-wrap .on-path').first()).toBeVisible();
  await expect(page.locator('#bsimout')).toContainText(/Espera|Condición|rama/);
  // un paso nuevo sin conectar: la simulación señala el bloque exacto y lleva a él para corregirlo
  await page.locator('[data-addn="message"]').click();
  await page.waitForTimeout(600);
  await page.locator('#bsimdraft').click();
  const fix = page.locator('#bsimout [data-fixnode]').first();
  await expect(page.locator('#bsimout')).toContainText(/No se puede simular|no publicar/);
  const node = await fix.getAttribute('data-fixnode');
  await fix.click();
  await expect(page.locator(`#bcanvas [data-jn="${node}"]`)).toHaveClass(/sel/);
  await expect(page.locator('#binspector .flowhelp')).toContainText(`Paso ${node}`);
  expect(errs).toEqual([]);
});
