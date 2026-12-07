// Regresiones de la revisión independiente del 3 de diciembre de 2026 (un caso por hallazgo corregido).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, onboard, ev, T } from './helpers.ts';
import { route } from '../src/api/router.ts';

const H = (roles: string, actor = 'ops@ss1') => ({ 'x-tenant-id': T, 'x-roles': roles, 'x-actor': actor });
const mk = (app: ReturnType<typeof setup>['app']) => (method: string, path: string, roles: string, body: Record<string, unknown> = {}, actor?: string, q = '') =>
  route(app, { method, path, query: new URLSearchParams(q), headers: H(roles, actor), body });
const signal = (app: ReturnType<typeof setup>['app'], clock: ReturnType<typeof setup>['clock'], p: string) =>
  app.ingestor.ingest(ev(T, p, 'rg.risk_signal', { level: 'high', score: 90, signals: ['night_sessions'] }, clock.now().toISOString(), { source: 'crm.risk' }));

test('Hallazgo 1: con señal de riesgo reciente no hay giros ni incentivos (política central)', async () => {
  const { app, clock } = setup(); const call = mk(app);
  onboard(app, clock, 'r1'); signal(app, clock, 'r1');
  app.games.saveGame({ id: 'qa', tenant_id: T }, { id: 'g_r', brand_id: 'rumbawin', name: 'R', kind: 'wheel', spins_per_day: 3, prizes: [{ id: 'n', label: 'Nada', weight: 1, prize: {} }, { id: 'f', label: 'FS', weight: 99, prize: { reward_id: 'welcome_fs_10' } }] } as never);
  assert.equal((await call('POST', '/gamification/minigames/g_r/spin', 'support', { player_id: 'r1', request_id: 's1' })).status, 422);
  assert.ok(app.policy.decide({ profile: app.ingestor.get(T, 'r1')!, purpose: 'marketing', incentive: true }).reasons.includes('vulnerability_signal'));
});

test('Hallazgo 2: el tope mensual cuenta los otorgamientos del perfil (persistidos y de otros procesos)', () => {
  const { app, clock } = setup();
  onboard(app, clock, 'c1');
  const base = app.rewards.incentivesThisMonth(T, 'c1');
  // otorgamiento confirmado por otro proceso (worker): llega como evento reward.granted al perfil
  app.ingestor.ingest(ev(T, 'c1', 'reward.granted', { grant_id: 'bon_otro_proceso', reward_type: 'free_spins', value: { amount_minor: 1000, currency: 'COP' }, expires_at: '2026-12-31T00:00:00Z' }, clock.now().toISOString(), { source: 'ss1.bonus' }));
  assert.equal(app.rewards.incentivesThisMonth(T, 'c1'), base + 1);
});

test('Hallazgos 5 y 19: un canje bloqueado (monedas o puntos) no consume stock', async () => {
  const { app, clock } = setup();
  onboard(app, clock, 'k1');
  app.store.saveItem({ id: 'qa', tenant_id: T }, { id: 's_k', name: 'K', price_coins: 1, price_points: 1, stock: 2, per_player_limit: 5, reward: { physical: 'x' }, active: true });
  app.store.adjust({ id: 'qa', tenant_id: T }, 'k1', 10, 'saldo de prueba', 'k-c');
  app.loyalty.award(T, 'rumbawin', 'k1', 10, 'challenge:qa', 'k-x');
  signal(app, clock, 'k1');
  await assert.rejects(app.store.redeem(T, 'k1', 's_k', 'k-r1', { currency: 'points' }), /no elegible/);
  await assert.rejects(app.store.redeem(T, 'k1', 's_k', 'k-r2'), /no elegible/);
  assert.equal(app.store.items(T).find((i) => i.id === 's_k')!.stock, 2);
});

test('Hallazgo 8: Player DNA no revela el motivo de protección a quien no es de juego responsable', async () => {
  const { app, clock } = setup(); const call = mk(app);
  onboard(app, clock, 'd1'); signal(app, clock, 'd1');
  const sup = JSON.stringify((await call('GET', '/players/d1/dna', 'support')).body);
  assert.ok(!/vulnerability_signal|rg_risk|rg_restricted/.test(sup), 'sin códigos de protección para soporte');
  assert.match(sup, /"restricted":true/);
  assert.match(JSON.stringify((await call('GET', '/players/d1/dna', 'rg_officer')).body), /vulnerability_signal/, 'juego responsable sí lo ve');
});

test('Hallazgo 9: el XP comprado con monedas (que salen de apostar) no da puntos ni reconocimiento', () => {
  const { app, clock } = setup();
  onboard(app, clock, 'x1');
  app.loyalty.award(T, 'rumbawin', 'x1', 200, 'store:s_xp_boost', 'store:req1');
  assert.equal(app.points.balance(T, 'x1'), 0);
  assert.equal(app.recognition.view(T, 'rumbawin', 'x1')!.activity_xp, 0);
});

test('Hallazgo 11: un canje con puntos produce un solo evento canónico de canje', async () => {
  const { app, clock } = setup();
  onboard(app, clock, 'e1');
  app.loyalty.award(T, 'rumbawin', 'e1', 50, 'challenge:qa', 'e-x');
  app.store.saveItem({ id: 'qa', tenant_id: T }, { id: 's_e', name: 'E', price_coins: 1, price_points: 50, stock: 2, per_player_limit: 1, reward: { physical: 'x' }, active: true });
  await app.store.redeem(T, 'e1', 's_e', 'e-r1', { currency: 'points' });
  const reds = app.events.list(T, { type: 'loyalty.points.redeemed', customer: 'e1' });
  assert.equal(reds.length, 1);
  assert.equal(reds[0].payload.currency, 'loyalty_points');
});

test('Hallazgo 13: con un ticket de soporte abierto la política no deja enviar marketing', () => {
  const { app, clock } = setup();
  onboard(app, clock, 't1');
  app.ingestor.ingest(ev(T, 't1', 'support.ticket.created', { ticket_id: 'tk', category: 'payments', channel: 'chat' }, clock.now().toISOString(), { source: 'ss1.support' }));
  const p = app.ingestor.get(T, 't1')!;
  assert.ok(app.policy.decide({ profile: p, purpose: 'marketing', channel: 'inapp' }).reasons.includes('open_support_ticket'));
  assert.equal(app.policy.decide({ profile: p, purpose: 'service', channel: 'inapp' }).kind, 'allow');
});

test('Hallazgo 15: una ruleta creada por API espera aprobación de otra persona, con topes y 5 % sin premio', async () => {
  const { app } = setup(); const call = mk(app);
  const wheel = (over: Record<string, unknown> = {}) => ({ id: 'w_api', name: 'API', kind: 'wheel', brand_id: 'rumbawin', spins_per_day: 1, prizes: [{ id: 'n', label: 'Nada', weight: 10, prize: {} }, { id: 'c', label: '50', weight: 90, prize: { coins: 50 } }], ...over });
  assert.equal((await call('POST', '/gamification/minigames', 'tenant_admin', wheel({ prizes: [{ id: 'n', label: 'Nada', weight: 0.000001, prize: {} }, { id: 'c', label: '50', weight: 1, prize: { coins: 50 } }] }))).status, 422, 'sin premio < 5 %');
  assert.equal((await call('POST', '/gamification/minigames', 'tenant_admin', wheel({ prizes: [{ id: 'n', label: 'Nada', weight: 50, prize: {} }, { id: 'c', label: 'mucho', weight: 50, prize: { coins: 100000 } }] }))).status, 422, 'tope por premio');
  const r = await call('POST', '/gamification/minigames', 'tenant_admin', wheel(), 'ana@ss1');
  assert.equal((r.body as { status: string }).status, 'pending_approval');
  assert.equal((await call('POST', '/gamification/minigames/w_api/approve', 'approver', {}, 'ana@ss1')).status, 403, 'quien la crea no la aprueba');
  assert.equal(((await call('POST', '/gamification/minigames/w_api/approve', 'approver', {}, 'beto@ss1')).body as { status: string }).status, 'active');
});

test('Hallazgos 18, 20 y 21: límite de consulta, 404 de puntos y filtro de datos personales en detalles anidados', async () => {
  const { app, clock } = setup(); const call = mk(app);
  onboard(app, clock, 'z1');
  const r = (await call('GET', '/events/canonical', 'crm_analyst', {}, undefined, 'limit=-5')).body as { items: unknown[] };
  assert.ok(r.items.length <= 500);
  assert.equal((await call('GET', '/players/nadie/points', 'crm_analyst')).status, 404);
  const e = app.events.emit(T, 'reward.issued', { origin: 'qa-nested', customer_id: 'z1', payload: { detail: { email: 'x@y.com', ok: 1 }, list: [{ phone: '1', v: 2 }] } })!;
  assert.deepEqual(e.payload, { detail: { ok: 1 }, list: [{ v: 2 }] });
});

test('Migración C-2: el saldo de un jugador con restricción se reconoce pero queda retenido hasta que Cumplimiento confirme', async () => {
  const { app, clock } = setup();
  onboard(app, clock, 'h1'); onboard(app, clock, 'h2');
  for (const p of ['h1', 'h2']) app.ingestor.ingest(ev(T, p, 'bet.settled', { bet_id: `b-${p}`, stake: { amount_minor: 10_000_000, currency: 'COP' }, product: 'casino' }, clock.now().toISOString()));
  app.ingestor.ingest(ev(T, 'h2', 'rg.status_changed', { status: 'self_excluded' }, clock.now().toISOString()));
  const pl = app.points.plan(T);
  assert.ok(pl.rows.some((r) => r.player_id === 'h1'));
  assert.ok(!pl.rows.some((r) => r.player_id === 'h2') && pl.held.some((r) => r.player_id === 'h2' && r.why.includes('rg_restricted')), 'h2 retenido con motivo');
  const pr = app.points.propose({ id: 'ana@ss1', tenant_id: T });
  app.points.approve({ id: 'beto@ss1', tenant_id: T }, pr.hash);
  assert.equal(app.points.balance(T, 'h2'), 0, 'no se acredita');
  assert.ok(app.points.plan(T).held.some((r) => r.player_id === 'h2'), 'sigue pendiente para una migración posterior');
  app.points.creditRestricted = true; // cuando Cumplimiento confirme la regla
  assert.ok(app.points.plan(T).rows.some((r) => r.player_id === 'h2'));
});

test('Sincronización web/worker: una copia más vieja de la base no pisa una aprobación recién hecha (CI del 7 de diciembre)', () => {
  const { app, clock } = setup();
  const A = { id: 'ana@ss1', tenant_id: T, roles: ['crm_analyst' as const] }, B = { id: 'beto@ss1', tenant_id: T, roles: ['approver' as const] };
  const base = app.registry.list(T).find((j) => j.status === 'published')!;
  app.registry.saveDraft(A, { ...structuredClone(base), id: 'j_race', name: 'Carrera' } as never);
  const pending = structuredClone(app.registry.submit(A, 'j_race')); // lo que leyó la sincronización antes de aprobar
  clock.advance(1000);
  app.registry.approve(B, 'j_race');
  app.registry.restore([pending]);
  assert.equal(app.registry.versionsOf(T, 'j_race').at(-1)!.status, 'approved');
});
