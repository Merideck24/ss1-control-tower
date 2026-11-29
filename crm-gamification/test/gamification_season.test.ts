/**
 * Pase de temporada, boletos de participación y álbum de medallas:
 * - cada recompensa confirmada entrega 1 boleto (una sola vez por recompensa);
 * - el pase avanza solo con XP de actividades del CRM, no con XP de apuestas;
 * - los niveles se reclaman una vez; los hitos dan medalla y más boletos;
 * - los boletos pagan la entrada a torneos que la piden (una sola vez); no se compran;
 * - juego responsable: en pausa no se ganan ni se usan boletos ni se reclaman niveles.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { route } from '../src/api/router.ts';
import { setup, onboard, ev, T } from './helpers.ts';

type R = { status: number; body: any };
const A = { id: 'ana@ss1', tenant_id: T }, B = { id: 'beto@ss1', tenant_id: T };
function world() {
  const { app, clock } = setup('2026-11-20T15:00:00Z');
  const call = (method: string, path: string, roles = 'support', body: Record<string, unknown> = {}): Promise<R> =>
    route(app, { method, path, query: new URLSearchParams(), headers: { 'x-tenant-id': T, 'x-roles': roles, 'x-actor': `${roles}@ss1` }, body }) as Promise<R>;
  let n = 0;
  const send = (p: string, type: string, payload: Record<string, unknown>) => app.ingestor.ingest(ev(T, p, type as never, payload as never, clock.now().toISOString(), { event_id: `ss-${p}-${++n}` }));
  const hub = async (p: string) => (await call('GET', `/players/${p}/hub`)).body;
  const quickChallenge = (id: string, xp = 100) => {
    app.challenges.saveDraft(A, { id, brand_id: 'rumbawin', name: `Reto ${id}`, description: 'Completa tu perfil', period: 'season', season: 'S', mode: 'single', reward: { xp },
      steps: [{ id: 'p', label: 'Visita una sección', kind: 'activity', action: 'feature_visited', target: 1 }], starts_at: '2026-11-19T00:00:00Z', ends_at: '2026-12-31T00:00:00Z', timezone: 'America/Bogota' } as never);
    app.challenges.submit(A, id); app.challenges.approve(B, id);
  };
  return { app, clock, call, send, hub, quickChallenge };
}

test('Boletos y medallas: cada recompensa confirmada da 1 boleto, una sola vez; medallas de bienvenida y constancia', async () => {
  const w = world();
  onboard(w.app, w.clock, 'm1');
  for (let i = 1; i <= 5; i++) w.quickChallenge(`reto_m${i}`);
  w.app.challenges.enroll(T, 'm1', 'reto_m1', false);
  w.send('m1', 'player.activity', { action: 'feature_visited', feature: 'a' });
  let h = await w.hub('m1');
  assert.equal(h.tickets.balance, 1, 'un boleto por el reto completado');
  assert.deepEqual(h.medals.items.filter((x: any) => x.owned).map((x: any) => x.id).sort(), ['primer_boleto', 'primer_reto']);
  assert.ok(w.app.realtime.since(T, 'm1', 0).events.some((e) => e.type === 'tickets.earned') && w.app.realtime.since(T, 'm1', 0).events.some((e) => e.type === 'medal.unlocked'));
  // regalo reclamado: otro boleto y medalla; reclamar de nuevo no da más
  w.app.gifts.saveDraft(A, { id: 'reg_t', brand_id: 'rumbawin', name: 'Regalo', message: 'Para ti', reward: { coins: 5 }, audience: { players: ['m1'] }, max_recipients: 5, expires_at: '2026-12-01T00:00:00Z' } as never);
  w.app.gifts.submit(A, 'reg_t'); w.app.gifts.approve(B, 'reg_t');
  w.app.gifts.claim(T, 'm1', 'reg_t'); w.app.gifts.claim(T, 'm1', 'reg_t');
  h = await w.hub('m1');
  assert.equal(h.tickets.balance, 2);
  assert.ok(h.medals.items.find((x: any) => x.id === 'primer_regalo').owned);
  // constancia: 5 retos → medalla rara
  // tope de 3 retos en curso: los completados no ocupan lugar
  for (let i = 2; i <= 4; i++) w.app.challenges.enroll(T, 'm1', `reto_m${i}`, false);
  assert.throws(() => w.app.challenges.enroll(T, 'm1', 'reto_m5', false), /hasta 3 retos/);
  w.send('m1', 'player.activity', { action: 'feature_visited', feature: 'b' });
  w.app.challenges.enroll(T, 'm1', 'reto_m5', false);
  w.send('m1', 'player.activity', { action: 'feature_visited', feature: 'c' });
  h = await w.hub('m1');
  assert.ok(h.medals.items.find((x: any) => x.id === 'retos_5').owned, 'cinco retos');
  assert.equal(h.medals.sets.find((s: any) => s.name === 'Bienvenida').complete, true, 'set de bienvenida completo');
  assert.equal(h.tickets.balance, 6);
  // compartir un logro: medalla «Orgullo»
  await w.call('POST', '/players/m1/achievements/retador/share-link', 'support', { confirm: true });
  assert.ok((await w.hub('m1')).medals.items.find((x: any) => x.id === 'compartir').owned);
});

test('Pase de temporada: XP de apuestas no cuenta; niveles se reclaman una vez; hitos dan medalla y 3 boletos', async () => {
  const w = world();
  onboard(w.app, w.clock, 'p1');
  // apostar mucho no avanza el pase
  for (let i = 0; i < 20; i++) w.send('p1', 'bet.settled', { bet_id: `b${i}`, stake: { amount_minor: 50_000_000, currency: 'COP' }, product: 'casino' });
  let h = await w.hub('p1');
  assert.ok(h.level.points > 0, 'las apuestas sí suman al nivel de fidelidad');
  assert.deepEqual([h.pass.xp, h.pass.tier], [0, 0], 'pero no al pase');
  // XP de actividades del CRM sí
  w.app.loyalty.award(T, 'rumbawin', 'p1', 760, 'challenge:x', 'challenge:x:p1');
  h = await w.hub('p1');
  assert.deepEqual([h.pass.xp, h.pass.tier, h.pass.claimable, h.pass.next_tier, h.pass.xp_in_tier], [760, 5, 5, 6, 10]);
  assert.equal((await w.call('POST', '/players/p1/pass/6/claim')).status, 422, 'nivel bloqueado');
  const c0 = w.app.store.balance(T, 'p1');
  for (let t = 1; t <= 5; t++) assert.equal((await w.call('POST', `/players/p1/pass/${t}/claim`)).status, 200);
  const again = await w.call('POST', '/players/p1/pass/5/claim');
  assert.equal(again.body.already, true, 'reclamar de nuevo no paga');
  h = await w.hub('p1');
  assert.equal(w.app.store.balance(T, 'p1') - c0, 10 * 5, 'monedas: 10 por nivel en los niveles 1 a 5');
  assert.equal(h.tickets.balance, 1 * 4 + 3, 'boletos: 1 por nivel y 3 en el hito');
  assert.ok(h.medals.items.find((x: any) => x.id === 'pase_5').owned);
  assert.equal(h.pass.claimable, 0);
  assert.deepEqual(h.pass.tiers.slice(3, 7).map((x: any) => x.state), ['claimed', 'claimed', 'locked', 'locked']);
  // juego responsable: pausa
  w.app.loyalty.award(T, 'rumbawin', 'p1', 200, 'challenge:y', 'challenge:y:p1');
  w.send('p1', 'rg.risk_signal', { level: 'high', score: 0.9, signals: ['night'] });
  assert.equal((await w.call('POST', '/players/p1/pass/6/claim')).status, 422);
  assert.equal(w.app.tickets.earn(T, 'p1', 1, 'x', 'manual-1'), undefined, 'sin boletos en pausa');
  assert.ok((await w.hub('p1')).tickets.blocked.includes('vulnerability_signal'));
  // la vista de temporada del backoffice
  const s = (await w.call('GET', '/gamification/season', 'crm_analyst')).body;
  assert.equal(s.tiers.length, 20);
  assert.match(s.rules.pass, /apuestas no cuenta/);
  assert.equal(s.pass.claims, 5);
});

test('Torneos con boletos de entrada: exigen inscripción voluntaria, cobran una sola vez y premian con boleto y medallas', async () => {
  const w = world();
  for (const p of ['t1', 't2', 't3']) onboard(w.app, w.clock, p);
  assert.throws(() => w.app.games.saveTournament(A, { id: 't_bad', brand_id: 'rumbawin', name: 'Malo', metric: 'bet_count', starts_at: '2026-11-20T00:00:00Z', ends_at: '2026-11-21T00:00:00Z', min_score: 1, entry_tickets: 2, prizes: [{ from: 1, to: 1, prize: { xp: 10 } }] } as never), /inscripción voluntaria/);
  w.app.games.saveTournament(A, { id: 't_bol', brand_id: 'rumbawin', name: 'Torneo de boletos', metric: 'bet_count', starts_at: '2026-11-20T00:00:00Z', ends_at: '2026-11-21T00:00:00Z', min_score: 1, enrollment: 'opt_in', entry_tickets: 2, prizes: [{ from: 1, to: 1, prize: { xp: 300 } }, { from: 2, to: 3, prize: { xp: 50 } }] } as never);
  w.app.games.activateTournament({ ...A, canApprove: false }, 't_bol');
  const r0 = await w.call('POST', '/players/t1/tournaments/t_bol/enroll');
  assert.equal(r0.status, 422); assert.match(r0.body.message, /Necesitas 2 boletos/);
  for (const p of ['t1', 't2', 't3']) { w.app.tickets.earn(T, p, 3, 'prueba', `seed:${p}`); assert.equal((await w.call('POST', `/players/${p}/tournaments/t_bol/enroll`)).status, 200); }
  await w.call('POST', '/players/t1/tournaments/t_bol/enroll');
  assert.equal(w.app.tickets.balance(T, 't1'), 1, 'cobra una sola vez');
  assert.ok((await w.hub('t1')).medals.items.find((x: any) => x.id === 'torneo_debut').owned);
  assert.deepEqual((await w.hub('t1')).ticket_tournaments.map((t: any) => [t.id, t.entry_tickets, t.enrolled]), [['t_bol', 2, true]]);
  const bet = (p: string, k: number) => { for (let i = 0; i < k; i++) w.send(p, 'bet.settled', { bet_id: `${p}${i}`, stake: { amount_minor: 100_000, currency: 'COP' }, product: 'sports' }); };
  bet('t1', 3); bet('t2', 2); bet('t3', 1);
  w.clock.set('2026-11-21T02:00:00Z');
  w.app.games.finalizeTournament(A, 't_bol'); w.app.games.approveResults(B, 't_bol');
  const m = (p: string) => w.app.medals.album(T, p).items.filter((x) => x.owned).map((x) => x.id);
  assert.ok(m('t1').includes('campeon') && m('t1').includes('podio'));
  assert.ok(m('t2').includes('podio') && !m('t2').includes('campeon'));
  assert.equal(w.app.tickets.balance(T, 't1'), 2, 'el premio del torneo da 1 boleto');
});

test('Concursos: participar da medalla; ganar da boleto y medalla legendaria', () => {
  const w = world();
  for (const p of ['c1', 'c2']) onboard(w.app, w.clock, p);
  w.app.contests.saveDraft(A, { id: 'conc_m', brand_id: 'rumbawin', name: 'Concurso', rules: 'Participa gratis. Sin compra ni apuesta. Un ganador elegido por sorteo verificable con semilla.', kind: 'draw', requirements: {}, opens_at: '2026-11-20T00:00:00Z', closes_at: '2026-11-25T00:00:00Z', prizes: [{ place: 1, label: '100 XP', xp: 100 }] } as never);
  w.app.contests.submit(A, 'conc_m'); w.app.contests.approve(B, 'conc_m');
  for (const p of ['c1', 'c2']) w.app.contests.enter(T, p, 'conc_m', { accept_rules: true });
  assert.ok(w.app.medals.album(T, 'c1').items.find((x) => x.id === 'concursante')!.owned);
  w.app.contests.close(A, 'conc_m');
  const win = w.app.contests.drawWinners(A, 'conc_m').winners![0].player_id;
  w.app.contests.approveWinners(B, 'conc_m');
  assert.ok(w.app.medals.album(T, win).items.find((x) => x.id === 'ganador_concurso')!.owned);
  assert.equal(w.app.tickets.balance(T, win), 1);
});
