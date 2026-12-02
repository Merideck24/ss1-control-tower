// Centro de juego del jugador: pase de temporada (reclamar un nivel), boletos, álbum de medallas, torneo con
// boletos de entrada y navegación por secciones; axe y 390 px.
import { test } from '@playwright/test';
import { AXE, DEMO_URL, finish } from '../lib/env.ts';
const PAGE = DEMO_URL;
const out: string[] = []; const ok = (id: string, c: boolean, d = '') => out.push(`${c ? 'OK  ' : 'FAIL'} ${id} ${d}`);
const axeRun = async (p: import('@playwright/test').Page) => { await p.addScriptTag({ content: AXE }); return p.evaluate(async () => (await (window as any).axe.run('#view')).violations.map((v: any) => `${v.id}(${v.nodes.length}) ${v.nodes[0].html.slice(0, 90)}`)); };
const H = { 'x-tenant-id': 'tenant-rumbawin', 'x-roles': 'support', 'x-actor': 'qa@ss1' };

test('Centro de juego: pase, boletos, medallas y torneo con boletos', async ({ browser }) => {
  test.setTimeout(180_000);
  const errs: string[] = [];
  const p = await browser.newPage({ viewport: { width: 1280, height: 950 } }); p.on('pageerror', (e) => errs.push(e.message));
  await p.goto(PAGE + '#/fidelidad?rol=support'); await p.waitForSelector('#lpq', { timeout: 90000 });
  const pid = await p.evaluate(async (h) => { const ps = await (await fetch('/api/players?sort=recent', { headers: h })).json(); for (const x of ps) { const r = await (await fetch(`/api/players/${x.player_id}/hub`, { headers: h })).json(); if (!r.tickets.blocked.length && r.pass.claimable >= 1) return x.player_id; } return null; }, H);
  ok('H.0', !!pid, `jugador con niveles por reclamar: ${pid}`);
  await p.fill('#lpq', pid!); await p.dispatchEvent('#lpq', 'change'); await p.waitForSelector('#gamx .track .tier.claimable [data-pclaim]', { timeout: 30000 });
  const hero = await p.innerText('#gamx .hub-hero');
  ok('H.1', /Tu temporada/.test(hero) && /Nivel \d+ de 20/.test(hero) && /Medallas/.test(hero), 'portada con nivel del pase, boletos y medallas');
  const tix0 = Number((await p.innerText('#gamx .w-tix b')).replace(/\D/g, ''));
  await p.click('#gamx .hub-cta');
  await p.click('#gamx .track .tier.claimable [data-pclaim]');
  await p.waitForFunction((n) => Number(document.querySelector('#gamx .w-tix b')?.textContent?.replace(/\D/g, '')) > n, tix0, { timeout: 10000 });
  ok('H.2', /reclamado/.test(await p.innerText('#flash')), await p.innerText('#flash'));
  ok('H.3', (await p.$$('#gamx .track .tier.claimed')).length >= 1, 'el nivel queda reclamado');
  const album = await p.innerText('#gamx #hub-medallas');
  ok('H.4', /Bienvenida/.test(album) && /Competición/.test(album) && /Por descubrir/.test(album), 'álbum con sets y medallas por descubrir');
  const tour = await p.innerText('#gamx #hub-torneos');
  ok('H.5', /Copa de boletos/.test(tour) && /Entrada: 2 boletos/.test(tour), 'torneo con boletos de entrada');
  ok('H.6', !/apuest/i.test((await p.innerText('#gamx #hub-pase')).replace(/Lo que apuestas no lo hace avanzar/, '')), 'el pase no invita a apostar');
  // navegación por secciones sin cambiar la ruta de la app
  const hash0 = await p.evaluate(() => location.hash);
  await p.click('#gamx [data-hubnav="hub-medallas"]');
  ok('H.7', (await p.evaluate(() => location.hash)) === hash0, 'los atajos no rompen la navegación');
  // ruleta de premios: probabilidades visibles, giro gratis y resultado anunciado
  await p.click('#gamx [data-hubnav="hub-ruleta"]');
  await p.click('#hub-ruleta details summary');
  const odds = await p.$$eval('#hub-ruleta .wodds li b', (xs) => xs.map((x) => Number(x.textContent!.replace(/[^\d,]/g, '').replace(',', '.'))));
  ok('W.1', odds.length >= 8 && Math.abs(odds.reduce((a, b) => a + b, 0) - 100) < 2, `probabilidades visibles (suman ${odds.reduce((a, b) => a + b, 0)} %)`);
  ok('W.2', /Compra de bonificación/.test(await p.innerText('#hub-ruleta')), 'premio de compra de bonificación (permitido en el mercado de la demo)');
  const free = await p.$('#hub-ruleta [data-wspin]:not([data-wtix])');
  if (free) { await free.click(); await p.waitForFunction(() => /Te salió|no hubo premio/.test(document.querySelector('#hub-ruleta .wres')?.textContent ?? ''), null, { timeout: 15000 }); }
  ok('W.3', /Te salió|no hubo premio/.test(await p.innerText('#hub-ruleta')) || !free, free ? (await p.innerText('#hub-ruleta .wres')) : 'sin giro gratis hoy');
  ok('W.4', !(await p.$('#hub-ruleta [data-wspin]:not([data-wtix])')), 'el giro gratis del día ya se usó');
  // Mi recorrido, ayuda y preferencias (reducir animaciones, desactivar lo social)
  ok('X.0', /Reconocimiento: (Explorer|Adventurer|Champion|Legend|Elite)/.test(await p.innerText('#gamx #hub-reconocimiento')), 'escalera de reconocimiento en el centro de juego');
  ok('X.1', /Mi recorrido/.test(await p.innerText('#gamx #hub-recorrido')), 'etapa explicada al jugador');
  ok('X.2', (await p.$$('#gamx #hub-ayuda details.faq')).length >= 4, 'preguntas frecuentes');
  await p.click('#gamx [data-hubnav="hub-prefs"]');
  await p.uncheck('#gamx [data-hpref="social"]');
  await p.waitForFunction(() => /no apareces en clasificaciones/.test(document.querySelector('#gamx')?.textContent ?? ''), null, { timeout: 15000 });
  ok('X.3', !(await p.$('#gamx [data-gshare]')), 'sin botones de compartir con lo social desactivado');
  await p.check('#gamx [data-hpref="reduce_motion"]');
  await p.waitForSelector('.hub-calm', { timeout: 15000 }).catch(() => undefined);
  ok('X.4', !!(await p.$('.hub-calm')), 'animaciones reducidas');
  await p.check('#gamx [data-hpref="social"]');
  ok('X.5', await p.waitForFunction(() => !/no apareces en clasificaciones/.test(document.querySelector('#gamx')?.textContent ?? ''), null, { timeout: 15000 }).then(() => true, () => false), 'volver a activar lo social');
  const vs = await axeRun(p); ok('H.axe', vs.length === 0, vs.join(' | ') || 'sin violaciones');
  const m = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await m.goto(PAGE + `#/fidelidad?rol=support&jugador=${pid}`); await m.waitForSelector('#gamx .track', { timeout: 90000 });
  ok('mob.hub', (await m.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 1, 'sin desborde a 390 px');
  console.log(out.join('\n')); console.log('errores JS:', errs.join(' | ') || 'ninguno'); finish(out, errs);
});
