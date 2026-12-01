/**
 * Ruleta de premios instantáneos: monedas, boletos, XP, giros gratis, apuesta gratis, medalla, reto secreto,
 * «descubre un nivel» del pase y compra de bonificación (solo si el mercado la permite; si no, su
 * alternativa). Giro gratis diario y giros extra con boletos (nunca con dinero), idempotencia por solicitud y
 * juego responsable.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { route } from '../src/api/router.ts';
import { setup, onboard, ev, T } from './helpers.ts';

type R = { status: number; body: any };
const A = { id: 'ana@ss1', tenant_id: T }, B = { id: 'beto@ss1', tenant_id: T };
function world() {
  const { app, clock } = setup('2026-12-01T15:00:00Z');
  const call = (method: string, path: string, body: Record<string, unknown> = {}): Promise<R> =>
    route(app, { method, path, query: new URLSearchParams(), headers: { 'x-tenant-id': T, 'x-roles': 'support', 'x-actor': 'support@ss1' }, body }) as Promise<R>;
  let n = 0;
  const spin = (p: string, g: string, use_tickets = false) => call('POST', `/players/${p}/wheels/${g}/spin`, { request_id: `req-${p}-${++n}`, use_tickets });
  app.rewards.addItem({ id: 'fs_w', name: 'Giros', tenant_id: T, brand_id: 'rumbawin', reward_type: 'free_spins', value: { amount_minor: 100_000, currency: 'COP' }, validity_days: 7, budget_minor: 10_000_000, approved_by: 'c' });
  app.rewards.addItem({ id: 'bb_w', name: 'Compra de bonificación', tenant_id: T, brand_id: 'rumbawin', reward_type: 'bonus_buy', value: { amount_minor: 100_000, currency: 'COP' }, validity_days: 3, budget_minor: 10_000_000, approved_by: 'c' });
  /** ruleta donde casi siempre sale `prize` (el resto: «sigue intentando» con peso ínfimo) */
  const wheel = (id: string, prize: Record<string, unknown>, extra: Record<string, unknown> = {}) => app.games.saveGame(A, { id, brand_id: 'rumbawin', name: id, kind: 'wheel', spins_per_day: 1, ...extra,
    prizes: [{ id: 'nada', label: 'Sigue intentando', weight: 1e-9, prize: {} }, { id: 'p', label: 'Premio', weight: 1e9, prize, ...(extra.alt ? { alt: extra.alt } : {}) }] } as never);
  return { app, clock, call, spin, wheel };
}

test('Ruleta · cada tipo de premio instantáneo llega a su servicio, con medalla «Primer giro»', async () => {
  const w = world();
  for (const p of ['w1', 'w2', 'w3', 'w4', 'w5']) onboard(w.app, w.clock, p);
  w.wheel('r_coins', { coins: 50 }); w.wheel('r_tix', { tickets: 2 }); w.wheel('r_fs', { reward_id: 'fs_w' }); w.wheel('r_medal', { medal: 'trebol' }); w.wheel('r_nivel', { pass_tiers: 1 });
  const c0 = w.app.store.balance(T, 'w1');
  assert.equal((await w.spin('w1', 'r_coins')).status, 200);
  assert.equal(w.app.store.balance(T, 'w1') - c0, 50);
  assert.ok(w.app.medals.album(T, 'w1').items.find((x) => x.id === 'primer_giro')!.owned);
  await w.spin('w2', 'r_tix'); assert.equal(w.app.tickets.balance(T, 'w2'), 2);
  const fs = (await w.spin('w3', 'r_fs')).body.spin;
  assert.equal(fs.reward_status, 'confirmed', 'giros gratis por el servicio de bonos');
  await w.spin('w4', 'r_medal'); assert.ok(w.app.medals.album(T, 'w4').items.find((x) => x.id === 'trebol')!.owned);
  await w.spin('w5', 'r_nivel');
  assert.equal(w.app.seasonPass.view(T, 'w5', '2026-Q4').tier, 1, '«descubre un nivel»: avanza el pase');
  // el mismo request_id no vuelve a girar
  const again = await w.call('POST', '/players/w1/wheels/r_coins/spin', { request_id: 'req-w1-1' });
  assert.equal(again.status, 200);
  assert.equal(w.app.store.balance(T, 'w1') - c0, 50, 'idempotente');
  assert.equal((await w.call('POST', '/players/w1/wheels/r_coins/spin', {})).status, 422, 'request_id obligatorio');
});

test('Ruleta · reto secreto: invisible hasta desbloquearlo; luego se puede jugar; medalla «Descubridor»', async () => {
  const w = world();
  onboard(w.app, w.clock, 's1'); onboard(w.app, w.clock, 's2');
  w.app.challenges.saveDraft(A, { id: 'reto_sec', brand_id: 'rumbawin', name: 'Reto secreto', description: 'Explora', period: 'season', season: 'S', mode: 'single', secret: true, reward: { xp: 50 },
    steps: [{ id: 'v', label: 'Visita una sección', kind: 'activity', action: 'feature_visited', target: 1 }], starts_at: '2026-11-30T00:00:00Z', ends_at: '2026-12-31T00:00:00Z', timezone: 'America/Bogota' } as never);
  w.app.challenges.submit(A, 'reto_sec'); w.app.challenges.approve(B, 'reto_sec');
  assert.ok(!w.app.challenges.playerView(T, 's1').some((c) => c.id === 'reto_sec'), 'oculto');
  assert.throws(() => w.app.challenges.enroll(T, 's1', 'reto_sec', false), /secret_locked/);
  w.wheel('r_sec', { challenge_id: 'reto_sec' });
  const s = (await w.spin('s1', 'r_sec')).body.spin;
  assert.match(s.reward_status, /challenge/);
  assert.ok(w.app.challenges.playerView(T, 's1').some((c) => c.id === 'reto_sec' && c.secret), 'visible para quien lo desbloqueó');
  assert.ok(!w.app.challenges.playerView(T, 's2').some((c) => c.id === 'reto_sec'), 'sigue oculto para los demás');
  assert.equal(w.app.challenges.enroll(T, 's1', 'reto_sec', false).status, 'active');
  assert.ok(w.app.medals.album(T, 's1').items.find((x) => x.id === 'descubridor')!.owned);
});

test('Ruleta · compra de bonificación: solo donde el mercado la permite; si no, se muestra y se entrega la alternativa', async () => {
  const w = world();
  onboard(w.app, w.clock, 'b1'); onboard(w.app, w.clock, 'b2');
  w.wheel('r_bb', { reward_id: 'bb_w', medal: 'gran_premio' }, { alt: { label: 'Gran premio: 500 monedas', prize: { coins: 500, medal: 'gran_premio' } } });
  // mercado sin permiso (por defecto)
  let v = (await w.call('GET', '/players/b1/wheels')).body.find((x: any) => x.id === 'r_bb');
  assert.equal(v.segments.find((x: any) => x.id === 'p').label, 'Gran premio: 500 monedas', 'la ruleta no promete lo que no puede dar');
  const c0 = w.app.store.balance(T, 'b1');
  const s1 = (await w.spin('b1', 'r_bb')).body.spin;
  assert.equal(s1.label, 'Gran premio: 500 monedas');
  assert.equal(w.app.store.balance(T, 'b1') - c0, 500);
  assert.ok(!w.app.rewards.grants(T).some((g) => g.player_id === 'b1' && g.reward_id === 'bb_w'), 'no se otorgó la compra de bonificación');
  assert.ok(w.app.medals.album(T, 'b1').items.find((x) => x.id === 'gran_premio')!.owned);
  // mercado que la permite
  const pol = w.app.policy.listPolicies(T).find((x) => x.brand_id === 'rumbawin')!;
  w.app.policy.setPolicy(T, { ...pol, bonus_buy_allowed: true });
  v = (await w.call('GET', '/players/b2/wheels')).body.find((x: any) => x.id === 'r_bb');
  assert.deepEqual([v.segments.find((x: any) => x.id === 'p').kind], ['bonus_buy']);
  const s2 = (await w.spin('b2', 'r_bb')).body.spin;
  assert.equal(s2.reward_status, 'confirmed');
  assert.ok(w.app.rewards.grants(T).some((g) => g.player_id === 'b2' && g.reward_id === 'bb_w' && g.status === 'confirmed'));
});

test('Ruleta · giro gratis diario y hasta N extra con boletos; sin boletos no hay extra; juego responsable', async () => {
  const w = world();
  onboard(w.app, w.clock, 'g1');
  w.wheel('r_x', { coins: 1 }, { ticket_spin_cost: 1, extra_spins_per_day: 2 });
  assert.equal((await w.spin('g1', 'r_x')).status, 200);
  assert.equal((await w.spin('g1', 'r_x')).status, 422, 'un giro gratis por día');
  assert.match((await w.spin('g1', 'r_x', true)).body.message, /Necesitas 1 boletos/);
  w.app.tickets.earn(T, 'g1', 5, 'prueba', 'seed-g1');
  for (let i = 0; i < 2; i++) assert.equal((await w.spin('g1', 'r_x', true)).status, 200);
  assert.equal((await w.spin('g1', 'r_x', true)).status, 422, 'tope de giros extra');
  assert.equal(w.app.tickets.balance(T, 'g1'), 3, '2 boletos usados');
  let v = (await w.call('GET', '/players/g1/wheels')).body.find((x: any) => x.id === 'r_x');
  assert.deepEqual([v.spins_left, v.extra_left, v.ticket_spin_cost, v.recent.length], [0, 0, 1, 3]);
  assert.ok(v.segments.every((x: any) => x.p > 0) && Math.abs(v.segments.reduce((s: number, x: any) => s + x.p, 0) - 1) < 1e-9, 'probabilidades visibles');
  w.clock.advance(86_400_000);
  v = (await w.call('GET', '/players/g1/wheels')).body.find((x: any) => x.id === 'r_x');
  assert.deepEqual([v.spins_left, v.extra_left], [1, 2], 'se renuevan al día siguiente');
  w.app.ingestor.ingest(ev(T, 'g1', 'rg.status_changed', { status: 'cooling_off' }, w.clock.now().toISOString()));
  assert.equal((await w.spin('g1', 'r_x')).status, 422, 'en pausa no se gira');
  assert.throws(() => w.wheel('r_bad', { coins: 1 }, { ticket_spin_cost: 50 }), /costo en boletos/);
});
