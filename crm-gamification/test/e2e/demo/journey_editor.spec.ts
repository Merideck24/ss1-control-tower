// Editor de recorridos: abrir desde el contexto (embudo → paso), borrador vs publicada vs instancias, lista accesible
// con teclado y búsqueda, plantilla editable, simulación del borrador con el camino resaltado y explicado, y el bloque
// que impide publicar señalado y corregible desde ahí. Axe y 390 px.
import { test } from '@playwright/test';
import { AXE, DEMO_URL, finish } from '../lib/env.ts';
const out: string[] = []; const ok = (id: string, c: boolean, d = '') => out.push(`${c ? 'OK  ' : 'FAIL'} ${id} ${d}`);
type P = import('@playwright/test').Page;
const settle = (p: P) => p.waitForFunction(() => !/Cargando…/.test(document.querySelector('#view')?.textContent ?? ''), null, { timeout: 90000 });
const axeRun = async (p: P) => { await p.addScriptTag({ content: AXE }); return p.evaluate(async () => (await (window as any).axe.run('#view')).violations.map((v: any) => `${v.id}(${v.nodes.length}) ${v.nodes[0].html.slice(0, 90)}`)); };

test('Editor de recorridos: contexto, lista accesible, plantilla, simulación resaltada y bloque bloqueante', async ({ browser }) => {
  test.setTimeout(300_000);
  const errs: string[] = [];
  const p = await browser.newPage({ viewport: { width: 1280, height: 950 } }); p.on('pageerror', (e) => errs.push(e.message));
  // 1. desde el embudo: recorrido y paso en la URL
  await p.goto(DEMO_URL + '#/constructor?rol=crm_analyst&recorrido=j3_reward_notice&nodo=notify'); await p.waitForSelector('#tabs [data-k]', { timeout: 90000 }); await settle(p);
  await p.waitForSelector('#binspector h2');
  ok('X.1', await p.inputValue('#bid') === 'j3_reward_notice', 'abre el recorrido de la URL');
  ok('X.2', /notify/.test(await p.innerText('#binspector h2')), 'selecciona el paso de la URL');
  const vp = await p.innerText('#bversions');
  ok('V.1', /borrador/i.test(vp) && /Publicada:\s*v\d/.test(vp) && /versión con la que entró/.test(vp), 'separa borrador, publicada e instancias');
  // 2. lista accesible: mismo número de pasos que el lienzo; teclado y búsqueda
  const nList = await p.locator('#blist li').count(), nCanvas = await p.locator('#bcanvas .jnode').count();
  ok('L.1', nList === nCanvas && nList > 0, `lista ${nList} = lienzo ${nCanvas}`);
  await p.locator('#blist [data-bl]').first().focus(); await p.keyboard.press('Enter');
  ok('L.2', (await p.innerText('#binspector h2')).length > 0 && await p.evaluate(() => document.activeElement?.getAttribute('data-bl') !== null), 'Enter selecciona y conserva el foco en la lista');
  await p.fill('#bfind', 'salida');
  ok('L.3', await p.locator('#blist li').count() === 1, 'la búsqueda encuentra el paso');
  await p.fill('#bfind', '');
  // 3. plantilla editable
  await p.click('[data-btpl="verificacion"]'); await settle(p); await p.waitForSelector('#bcanvas .jnode');
  ok('T.1', await p.locator('#bcanvas .jnode').count() === 4 && /Recordatorio de verificación/.test(await p.inputValue('#bname')), 'plantilla cargada como borrador');
  // 4. simular el borrador: camino resaltado y explicado
  await p.click('#bsim'); await p.waitForSelector('#bsimout [data-sim-step]', { timeout: 30000 });
  const sim = await p.innerText('#bsimout');
  ok('S.1', await p.locator('#bcanvas .jnode.sim-path').count() >= 2, 'camino resaltado en el lienzo');
  ok('S.2', /rama (sí|no)/.test(sim) && /Espera 24 h/.test(sim), 'explica la rama y la duración de la espera');
  ok('S.3', /sin efectos externos/.test(sim), 'sin efectos');
  ok('S.4', await p.locator('#blist li.sim-path').count() >= 2, 'también resaltado en la lista');
  let vs = await axeRun(p); ok('S.axe', vs.length === 0, vs.join(' | ') || 'sin violaciones');
  // 5. romper una conexión: el bloque que impide publicar se señala y se corrige ahí
  await p.click('#blist [data-bl="aviso"]');
  await p.selectOption('#binspector [data-bc="next"]', '');
  await p.waitForSelector('#bissues [data-goto="aviso"]', { timeout: 10000 });
  ok('B.1', /simula de nuevo/.test(await p.innerText('#bsimout')), 'la simulación vieja se invalida al editar');
  await p.click('#bsim'); await p.waitForSelector('#bsimout [role="alert"]', { timeout: 15000 });
  ok('B.2', /aviso/.test(await p.innerText('#bsimout')), 'señala el bloque exacto');
  await p.click('#bsimout [data-goto="aviso"]');
  await p.waitForFunction(() => document.activeElement?.closest('#binspector') !== null, null, { timeout: 5000 }).catch(() => undefined);
  ok('B.3', /aviso/.test(await p.innerText('#binspector h2')) && await p.evaluate(() => document.activeElement?.closest('#binspector') !== null), 'abre el bloque con el foco en el inspector');
  await p.selectOption('#binspector [data-bc="next"]', 'fin');
  await p.waitForFunction(() => !document.querySelector('#bissues [data-goto="aviso"]'), null, { timeout: 10000 }).catch(() => undefined);
  ok('B.4', !(await p.$('#bissues [data-goto="aviso"]')), 'corregido desde el inspector');
  vs = await axeRun(p); ok('B.axe', vs.length === 0, vs.join(' | ') || 'sin violaciones');
  const m = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await m.goto(DEMO_URL + '#/constructor?rol=crm_analyst'); await m.waitForSelector('#tabs [data-k]', { timeout: 90000 }); await settle(m);
  ok('mob', (await m.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 1, 'sin desborde a 390 px');
  console.log(out.join('\n')); console.log('errores JS:', errs.join(' | ') || 'ninguno'); finish(out, errs);
});
