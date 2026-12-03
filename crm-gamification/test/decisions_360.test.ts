// Decisiones del Control Tower 360° (2 de diciembre de 2026): C-1 a C-8 y bus NATS de la Fase 1b.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { setup, onboard, ev, T } from './helpers.ts';
import { route } from '../src/api/router.ts';
import { playerRoute } from '../src/gamification/route.ts';
import { NatsPublisher } from '../src/integration/busAdapters.ts';

const H = (roles: string, actor = 'ops@ss1') => ({ 'x-tenant-id': T, 'x-roles': roles, 'x-actor': actor });
const call = (app: ReturnType<typeof setup>['app'], method: string, path: string, roles: string, body: Record<string, unknown> = {}, actor?: string) =>
  route(app, { method, path, query: new URLSearchParams(), headers: H(roles, actor), body });
const bet = (app: ReturnType<typeof setup>['app'], clock: ReturnType<typeof setup>['clock'], p: string, id: string, cop: number) =>
  app.ingestor.ingest(ev(T, p, 'bet.settled', { bet_id: id, stake: { amount_minor: cop * 100, currency: 'COP' }, product: 'casino' }, clock.now().toISOString()));

test('C-1 y C-5: la escalera de reconocimiento sube solo con actividad del CRM y el aviso del 50 % sale de ella', () => {
  const { app, clock } = setup();
  onboard(app, clock, 'r1');
  for (let i = 0; i < 20; i++) bet(app, clock, 'r1', `b${i}`, 100_000); // 2.000 pts por apuestas: sube el nivel de fidelidad
  assert.equal(app.loyalty.progress(T, 'rumbawin', 'r1').level, 'Plata', 'el nivel por apuestas sigue igual');
  assert.equal(app.recognition.view(T, 'rumbawin', 'r1')!.score, 0, 'lo apostado no cuenta para el reconocimiento');
  const crossed = () => app.ingestor.get(T, 'r1')!.timeline.filter((t) => t.event_type === 'loyalty.threshold_crossed');
  assert.equal(crossed().length, 0, 'sin aviso del nivel por apuestas (notice_source: recognition)');
  app.loyalty.award(T, 'rumbawin', 'r1', 300, 'challenge:qa', 'qa-1'); // 300 de 500 → 60 % hacia Adventurer
  const v = app.recognition.view(T, 'rumbawin', 'r1')!;
  assert.deepEqual([v.level, v.next_level, v.percent_to_next], ['Explorer', 'Adventurer', 60]);
  assert.equal(crossed().length, 1, 'aviso del 50 % desde la escalera');
  app.loyalty.award(T, 'rumbawin', 'r1', 10, 'challenge:qa', 'qa-2');
  assert.equal(crossed().length, 1, 'una vez por escalón');
  app.medals.award(T, 'r1', 'primer_giro'); app.loyalty.award(T, 'rumbawin', 'r1', 200, 'gift:qa', 'qa-3');
  assert.equal(app.recognition.view(T, 'rumbawin', 'r1')!.level, 'Adventurer');
  assert.ok(app.ingestor.get(T, 'r1')!.timeline.some((t) => t.event_type === 'recognition.level_up'), 'subida de escalón como evento');
  assert.ok(app.events.list(T, { type: 'vip.status.updated', customer: 'r1' }).length >= 1, 'evento canónico vip.status.updated');
});

test('C-2: puntos de fidelidad separados del XP, canje con puntos y migración con doble control', async () => {
  const { app, clock } = setup();
  onboard(app, clock, 'q1'); onboard(app, clock, 'q2');
  bet(app, clock, 'q1', 'qb1', 500_000); // 500 XP por apuestas: sin puntos
  assert.equal(app.points.balance(T, 'q1'), 0, 'lo apostado no da puntos');
  app.loyalty.award(T, 'rumbawin', 'q1', 120, 'challenge:qa', 'qp-1');
  assert.equal(app.points.balance(T, 'q1'), 120, '1 punto por XP de actividad');
  assert.equal(app.loyalty.progress(T, 'rumbawin', 'q1').points, 620, 'el XP no cambia');
  // migración: vista previa, propuesta, segregación y ejecución idempotente
  const plan = (await call(app, 'GET', '/loyalty/points', 'crm_analyst')).body as { migration: { players: number; total_points: number; hash: string } };
  assert.ok(plan.migration.players >= 1 && plan.migration.total_points >= 500);
  assert.equal((await call(app, 'POST', '/loyalty/points/migration/approve', 'approver', { hash: plan.migration.hash })).status, 422, 'sin propuesta');
  assert.equal((await call(app, 'POST', '/loyalty/points/migration/propose', 'tenant_admin', {}, 'ana@ss1')).status, 201);
  assert.equal((await call(app, 'POST', '/loyalty/points/migration/approve', 'approver', { hash: 'otro' }, 'beto@ss1')).status, 422, 'hash distinto');
  const ok = await call(app, 'POST', '/loyalty/points/migration/approve', 'approver', { hash: plan.migration.hash }, 'beto@ss1');
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(app.points.balance(T, 'q1'), 620, 'saldo de fidelidad unido 1:1 sin acreditar dos veces los 120 que ya eran puntos (el XP queda igual)');
  assert.equal(app.loyalty.progress(T, 'rumbawin', 'q1').points, 620);
  assert.equal(app.points.plan(T).players, 0, 'cada jugador se migra una vez');
  assert.ok(app.audit.list(T).some((a) => a.action === 'points.migrated'));
  // canje con puntos
  app.store.saveItem({ id: 'qa', tenant_id: T }, { id: 's_qa_pts', name: 'Gorra QA', price_coins: 900, price_points: 600, stock: 2, per_player_limit: 1, reward: { physical: 'gorra' }, active: true });
  const red = await call(app, 'POST', '/gamification/store/redeem', 'support', { player_id: 'q1', item_id: 's_qa_pts', request_id: 'qr1', currency: 'points' });
  assert.equal((red.body as { status: string; currency: string }).currency, 'points');
  assert.equal(app.points.balance(T, 'q1'), 20);
  assert.equal((await call(app, 'POST', '/gamification/store/redeem', 'support', { player_id: 'q2', item_id: 's_qa_pts', request_id: 'qr2', currency: 'points' })).status, 422, 'puntos insuficientes');
});

test('C-3 y C-4: «Primeros pasos» sin depósito; tope mensual de incentivos de apuesta por mercado', () => {
  const { app, clock } = setup();
  onboard(app, clock, 'c1');
  const pol = app.policy.listPolicies(T).find((p) => p.brand_id === 'rumbawin')!;
  const before = app.rewards.incentivesThisMonth(T, 'c1'); // el recorrido de bienvenida pudo otorgar uno
  app.policy.setPolicy(T, { ...pol, betting_incentives_per_month: before + 1 });
  const g1 = app.rewards.grant({ tenant_id: T, player_id: 'c1', reward_id: 'welcome_fs_10', idempotency_key: 'cap-1', actor: 'qa' });
  const g2 = app.rewards.grant({ tenant_id: T, player_id: 'c1', reward_id: 'welcome_fs_10', idempotency_key: 'cap-2', actor: 'qa' });
  assert.equal(g1.status, 'confirmed');
  assert.deepEqual([g2.status, g2.reason], ['failed', 'monthly_incentive_cap']);
  assert.ok(app.audit.list(T).some((a) => a.action === 'reward.capped'));
  clock.advance(31 * 86_400_000);
  assert.equal(app.rewards.grant({ tenant_id: T, player_id: 'c1', reward_id: 'welcome_fs_10', idempotency_key: 'cap-3', actor: 'qa' }).status, 'confirmed', 'el tope es por mes calendario');
});

test('C-6: torneos sin apuestas puntúan XP de actividad, retos completados y aciertos', () => {
  const { app, clock } = setup();
  onboard(app, clock, 'a1'); onboard(app, clock, 'a2');
  const A = { id: 'ana@ss1', tenant_id: T };
  const now = clock.now().getTime();
  for (const metric of ['activity_xp', 'prediction_hits'] as const) {
    app.games.saveTournament(A, { id: `t_${metric}`, brand_id: 'rumbawin', name: metric, metric, starts_at: new Date(now - 3_600_000).toISOString(), ends_at: new Date(now + 86_400_000).toISOString(), min_score: 1, prizes: [{ from: 1, to: 1, prize: { xp: 10 } }] } as never);
    app.games.activateTournament({ ...A, canApprove: false }, `t_${metric}`);
  }
  assert.throws(() => app.games.saveTournament(A, { id: 't_mal', brand_id: 'rumbawin', name: 'x', metric: 'activity_xp', product: 'casino', starts_at: new Date(now).toISOString(), ends_at: new Date(now + 1000).toISOString(), min_score: 1, prizes: [{ from: 1, to: 1, prize: { xp: 1 } }] } as never), /producto/);
  bet(app, clock, 'a1', 'ab1', 1_000_000);
  assert.equal(app.games.standings(T, 't_activity_xp').length, 0, 'apostar no suma');
  app.loyalty.award(T, 'rumbawin', 'a1', 50, 'challenge:qa', 'aq-1');
  app.loyalty.award(T, 'rumbawin', 'a2', 80, 'gift:qa', 'aq-2');
  app.loyalty.award(T, 'rumbawin', 'a2', 80, 'gift:qa', 'aq-2'); // repetido
  assert.deepEqual(app.games.standings(T, 't_activity_xp').map((s) => [s.player_id, s.score]), [['a2', 80], ['a1', 50]]);
  assert.equal(app.games.standings(T, 't_prediction_hits').length, 0);
});

test('C-7: etapas Descubrimiento (sin registro, con actividad) y Soporte (ticket abierto)', () => {
  const { app, clock } = setup();
  app.ingestor.ingest(ev(T, 'v1', 'player.activity', { action: 'feature_visited', feature: 'torneos' }, clock.now().toISOString(), { source: 'ss1.site' }));
  const v = playerRoute(app, T, app.ingestor.get(T, 'v1')!);
  assert.deepEqual([v.stage, v.actions.length], ['descubrimiento', 0], 'sin cuenta no hay acciones del CRM');
  onboard(app, clock, 's1');
  app.ingestor.ingest(ev(T, 's1', 'deposit.settled', { deposit_id: 'sd1', amount_minor: 1_000_000, currency: 'COP' }, clock.now().toISOString()));
  app.ingestor.ingest(ev(T, 's1', 'support.ticket.created', { ticket_id: 'tk9', category: 'payments', channel: 'chat' }, clock.now().toISOString()));
  const s = playerRoute(app, T, app.ingestor.get(T, 's1')!);
  assert.equal(s.stage, 'soporte');
  assert.ok(s.actions.every((a) => a.kind === 'servicio'), 'sin campañas con un ticket abierto');
  app.ingestor.ingest(ev(T, 's1', 'support.ticket.resolved', { ticket_id: 'tk9', resolution: 'solved', satisfaction: 5 }, clock.now().toISOString()));
  assert.equal(playerRoute(app, T, app.ingestor.get(T, 's1')!).stage, 'nuevo', 'al resolver vuelve a su etapa');
});

test('Fase 1b: NatsPublisher publica con HPUB y confirma con PONG; un -ERR hace fallar el lote', async () => {
  const got: string[] = []; let mode: 'ok' | 'err' = 'ok';
  const srv = createServer((s) => {
    s.write('INFO {"server_id":"qa","headers":true}\r\n'); let buf = '';
    s.on('data', (d) => { buf += d.toString(); let i; while ((i = buf.indexOf('PING\r\n')) >= 0) { got.push(buf.slice(0, i)); buf = buf.slice(i + 6); s.write(mode === 'ok' ? 'PONG\r\n' : "-ERR 'Permissions Violation'\r\n"); } });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const pub = new NatsPublisher(`nats://127.0.0.1:${(srv.address() as { port: number }).port}`, { timeoutMs: 2000 });
  try {
    await pub.publish([{ topic: 'crm.events.canonical.t1', key: 'p1', id: 'ce_1', value: { a: 1 } }, { topic: 'crm.events.canonical.t1', id: 'ce_2', value: { b: 2 } }]);
    assert.match(got[0], /^CONNECT \{/);
    assert.equal((got[0].match(/HPUB crm\.events\.canonical\.t1 /g) ?? []).length, 2);
    assert.match(got[0], /Nats-Msg-Id: ce_1\r\nPartition-Key: p1/);
    mode = 'err';
    await assert.rejects(pub.publish([{ topic: 'x', id: 'ce_3', value: {} }]), /Permissions Violation/);
  } finally { await pub.close(); srv.close(); }
  assert.throws(() => new NatsPublisher('kafka://x'), /nats:\/\//);
});
