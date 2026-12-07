// Del segmento a la campaña: «Iniciar campaña con este segmento» → asistente con la audiencia precargada → error
// junto al campo sin perder lo escrito → borrador que se retoma tras recargar → vista previa con audiencia, exclusiones,
// horario silencioso y conflictos → recorrido en borrador → enviar a aprobación (la analista no publica). Axe y 390 px.
import { test } from '@playwright/test';
import { AXE, DEMO_URL, finish } from '../lib/env.ts';
const out: string[] = []; const ok = (id: string, c: boolean, d = '') => out.push(`${c ? 'OK  ' : 'FAIL'} ${id} ${d}`);
type P = import('@playwright/test').Page;
const settle = (p: P) => p.waitForFunction(() => !/Cargando…/.test(document.querySelector('#view')?.textContent ?? ''), null, { timeout: 90000 });
const axeRun = async (p: P) => { await p.addScriptTag({ content: AXE }); return p.evaluate(async () => (await (window as any).axe.run('#view')).violations.map((v: any) => `${v.id}(${v.nodes.length}) ${v.nodes[0].html.slice(0, 90)}`)); };
const next = async (p: P) => { await p.click('#cwiz [type="submit"]'); await settle(p); };

test('Campaña guiada: del segmento a un recorrido en borrador enviado a aprobación', async ({ browser }) => {
  test.setTimeout(300_000);
  const errs: string[] = [];
  const p = await browser.newPage({ viewport: { width: 1280, height: 950 } }); p.on('pageerror', (e) => errs.push(e.message));
  await p.goto(DEMO_URL + '#/segmentos?rol=crm_analyst'); await p.waitForSelector('#tabs [data-k]', { timeout: 90000 }); await settle(p);
  await p.click('#prev'); await p.waitForSelector('[data-seg-campaign]', { timeout: 30000 });
  await p.click('[data-seg-campaign]'); await settle(p); await p.waitForSelector('#cwiz');
  ok('C.1', /campanas/.test(p.url()) && /audiencia=/.test(p.url()), 'la audiencia viaja en la URL');
  ok('C.2', await p.$eval('.stepper [aria-current="step"]', (x) => x.textContent ?? '') .then((t) => /Audiencia/.test(t)), 'abre en el paso Audiencia');
  // ir al primer paso: nombre vacío → error junto al campo
  await p.click('[data-cw-step="objective"]'); await settle(p); await p.waitForSelector('#cw-name');
  await p.selectOption('#cw-objective', 'reactivation');
  await p.click('#cwiz [type="submit"]');
  await p.waitForFunction(() => (document.querySelector('#cwe-name')?.textContent ?? '').length > 0, null, { timeout: 10000 }).catch(() => undefined);
  ok('V.1', (await p.textContent('#cwe-name'))!.length > 5 && await p.$eval('#cw-name', (x) => x.getAttribute('aria-invalid')) === 'true', 'error en el nombre');
  ok('V.2', await p.$eval('#cw-objective', (x) => (x as HTMLSelectElement).value) === 'reactivation', 'el objetivo elegido no se pierde');
  await p.fill('#cw-name', 'Reactivar verificados (e2e)'); await next(p);
  await p.waitForSelector('#cwRules');
  ok('S.1', /campana=cmp_/.test(p.url()), 'borrador guardado con id en la URL');
  await next(p); // audiencia (precargada)
  await p.waitForSelector('#cw-channel'); await p.selectOption('#cw-channel', 'email'); await next(p);
  // salir y volver: se retoma desde la lista de borradores en el paso Mensaje (la recarga se prueba contra PostgreSQL)
  await p.click('#tabs [data-k="followups"]'); await settle(p);
  await p.click('#tabs [data-k="campaigns"]'); await settle(p);
  await p.click('[data-cw-open]'); await settle(p);
  await p.waitForSelector('#cw-template');
  ok('S.2', /Mensaje/.test(await p.textContent('.stepper [aria-current="step"]') ?? ''), 'retoma en Mensaje');
  await p.selectOption('#cw-template', 'welcome_message');
  ok('S.3', /Bienvenido/i.test(await p.textContent('#cwtpl') ?? ''), 'muestra el texto de la plantilla');
  await next(p);
  await p.selectOption('#cw-trigger_event', 'player.login'); await next(p);
  await p.selectOption('#cw-event', 'deposit.settled'); await next(p);
  // vista previa
  await p.click('[data-cw-preview]'); await p.waitForSelector('[data-cw-result]', { timeout: 30000 });
  const pv = await p.innerText('[data-cw-result]');
  ok('P.1', /Audiencia/i.test(pv) && /Alcanzables/i.test(pv), 'audiencia estimada y alcanzables');
  ok('P.2', /Horario silencioso/.test(pv) && /22:00/.test(pv), 'horario silencioso');
  ok('P.3', /Conflictos/.test(pv) && /Topes de frecuencia/.test(pv) && /Medición/.test(pv), 'conflictos, topes y medición');
  ok('P.4', /Exclusiones/.test(pv), 'exclusiones con motivo');
  ok('P.5', /KYC/.test(pv) && /depósitos/i.test(pv) && !/sin condiciones/.test(pv), 'la regla del segmento llegó hasta la vista previa');
  let vs = await axeRun(p); ok('P.axe', vs.length === 0, vs.join(' | ') || 'sin violaciones');
  await p.click('[data-cw-build]'); await settle(p); await p.waitForSelector('[data-cw-journey]', { timeout: 30000 });
  ok('B.1', /Construida/.test(await p.innerText('#view')), 'recorrido construido en borrador');
  await p.click('[data-cw-submit]'); await p.waitForTimeout(400);
  ok('B.2', /aprobaci/i.test(await p.innerText('body')), 'enviado a aprobación');
  vs = await axeRun(p); ok('B.axe', vs.length === 0, vs.join(' | ') || 'sin violaciones');
  await p.click('[data-cw-journey]'); await settle(p);
  ok('B.3', /constructor/.test(p.url()) && /recorrido=jc_/.test(p.url()), 'abre el Constructor con el recorrido');
  const m = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await m.goto(DEMO_URL + '#/campanas?rol=crm_analyst'); await m.waitForSelector('#tabs [data-k]', { timeout: 90000 }); await settle(m);
  ok('mob', (await m.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 1, 'sin desborde a 390 px');
  console.log(out.join('\n')); console.log('errores JS:', errs.join(' | ') || 'ninguno'); finish(out, errs);
});
