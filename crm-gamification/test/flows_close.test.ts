// Flujos que antes no se podían cerrar: pausar una ruleta, cancelar un torneo (devuelve boletos),
// desactivar un artículo y retirar una migración de puntos propuesta.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, onboard, ev, T } from './helpers.ts';
import { route } from '../src/api/router.ts';

const H = (roles: string, actor = 'ops@ss1') => ({ 'x-tenant-id': T, 'x-roles': roles, 'x-actor': actor });
const mk = (app: ReturnType<typeof setup>['app']) => (method: string, path: string, roles: string, body: Record<string, unknown> = {}, actor?: string) => route(app, { method, path, query: new URLSearchParams(), headers: H(roles, actor), body });

test('Ruleta: en pausa no se gira ni se muestra al jugador; al reanudar vuelve', async () => {
  const { app, clock } = setup(); const call = mk(app);
  onboard(app, clock, 'w1');
  app.games.saveGame({ id: 'qa', tenant_id: T }, { id: 'g_qa', brand_id: 'rumbawin', name: 'QA', kind: 'wheel', spins_per_day: 1, prizes: [{ id: 'n', label: 'Nada', weight: 1, prize: {} }, { id: 'x', label: '10 XP', weight: 1, prize: { xp: 10 } }] } as never);
  assert.equal((await call('POST', '/gamification/minigames/g_qa/pause', 'support')).status, 403);
  assert.equal((await call('POST', '/gamification/minigames/g_qa/pause', 'tenant_admin')).status, 200);
  assert.ok(!((await call('GET', '/players/w1/wheels', 'support')).body as { id: string }[]).some((g) => g.id === 'g_qa'), 'no aparece al jugador');
  assert.equal((await call('POST', '/gamification/minigames/g_qa/spin', 'support', { player_id: 'w1', request_id: 'r1' })).status, 422);
  await call('POST', '/gamification/minigames/g_qa/resume', 'tenant_admin');
  assert.equal((await call('POST', '/gamification/minigames/g_qa/spin', 'support', { player_id: 'w1', request_id: 'r2' })).status, 200);
  assert.deepEqual(app.audit.list(T).filter((a) => a.subject === 'g_qa' && /paused|resumed/.test(a.action)).map((a) => a.action), ['minigame.paused', 'minigame.resumed']);
});

test('Torneo: se cancela con motivo, sin premios, devolviendo los boletos de entrada una sola vez', async () => {
  const { app, clock } = setup(); const call = mk(app);
  onboard(app, clock, 't1');
  app.ingestor.ingest({ event_id: 'dep-t1', event_type: 'deposit.settled', schema_version: 1, tenant_id: T, brand_id: 'rumbawin', player_id: 't1', occurred_at: clock.now().toISOString(), source: 'ss1.wallet', payload: { deposit_id: 'd', amount_minor: 1_000_000, currency: 'COP' } } as never);
  app.tickets.earn(T, 't1', 3, 'qa', 'qa-tix');
  const A = { id: 'ana@ss1', tenant_id: T }; const now = clock.now().getTime();
  app.games.saveTournament(A, { id: 't_qa', brand_id: 'rumbawin', name: 'QA', metric: 'bet_count', enrollment: 'opt_in', entry_tickets: 2, starts_at: new Date(now - 1000).toISOString(), ends_at: new Date(now + 86_400_000).toISOString(), min_score: 1, prizes: [{ from: 1, to: 1, prize: { xp: 10 } }] } as never);
  app.games.activateTournament({ ...A, canApprove: false }, 't_qa');
  app.games.enrollTournament(T, 't1', 't_qa');
  assert.equal(app.tickets.balance(T, 't1'), 1);
  assert.equal((await call('POST', '/gamification/tournaments/t_qa/cancel', 'crm_analyst', { reason: 'corto' })).status, 422, 'motivo obligatorio');
  const r = await call('POST', '/gamification/tournaments/t_qa/cancel', 'crm_analyst', { reason: 'Error en las fechas del torneo' });
  assert.equal(r.status, 200);
  assert.deepEqual([(r.body as any).status, (r.body as any).cancelled.refunded_tickets], ['cancelled', 2]);
  assert.equal(app.tickets.balance(T, 't1'), 3, 'boletos devueltos');
  await call('POST', '/gamification/tournaments/t_qa/cancel', 'crm_analyst', { reason: 'Error en las fechas del torneo' });
  assert.equal(app.tickets.balance(T, 't1'), 3, 'idempotente: no devuelve dos veces');
  assert.equal((await call('POST', '/gamification/tournaments/t_qa/close', 'crm_analyst')).status, 422, 'un torneo cancelado no se cierra');
});

test('Tienda: un artículo desactivado no se ofrece ni se canjea; Puntos: la propuesta se puede retirar y volver a proponer', async () => {
  const { app, clock } = setup(); const call = mk(app);
  onboard(app, clock, 's1');
  app.store.saveItem({ id: 'qa', tenant_id: T }, { id: 's_qa', name: 'QA', price_coins: 1, stock: 5, per_player_limit: 3, reward: { physical: 'x' }, active: true });
  app.store.adjust({ id: 'qa', tenant_id: T }, 's1', 10, 'saldo de prueba', 'qa-c');
  assert.equal((await call('POST', '/gamification/store/items/s_qa/deactivate', 'tenant_admin')).status, 200);
  assert.equal((await call('POST', '/gamification/store/redeem', 'support', { player_id: 's1', item_id: 's_qa', request_id: 'q1' })).status, 422);
  await call('POST', '/gamification/store/items/s_qa/activate', 'tenant_admin');
  assert.equal(((await call('POST', '/gamification/store/redeem', 'support', { player_id: 's1', item_id: 's_qa', request_id: 'q2' })).body as any).status, 'fulfilled');
  app.ingestor.ingest(ev(T, 's1', 'bet.settled', { bet_id: 'b', stake: { amount_minor: 40_000_000, currency: 'COP' }, product: 'casino' }, clock.now().toISOString())); // saldo de fidelidad por apuestas
  const prop = await call('POST', '/loyalty/points/migration/propose', 'tenant_admin', {}, 'ana@ss1'); assert.equal(prop.status, 201, JSON.stringify(prop.body));
  app.ingestor.ingest(ev(T, 's1', 'bet.settled', { bet_id: 'b2', stake: { amount_minor: 5_000_000, currency: 'COP' }, product: 'casino' }, clock.now().toISOString())); // los saldos cambian
  const plan = ((await call('GET', '/loyalty/points', 'crm_analyst')).body as any).migration;
  assert.notEqual(plan.proposal.hash, plan.hash, 'la propuesta quedó desactualizada');
  assert.equal((await call('POST', '/loyalty/points/migration/cancel', 'tenant_admin', { reason: 'saldos cambiaron' }, 'ana@ss1')).status, 200, 'se puede retirar');
  assert.equal((await call('POST', '/loyalty/points/migration/approve', 'approver', { hash: plan.proposal.hash }, 'beto@ss1')).status, 422, 'retirada: ya no se aprueba');
  await call('POST', '/loyalty/points/migration/propose', 'tenant_admin', {}, 'ana@ss1');
  const fresh = ((await call('GET', '/loyalty/points', 'crm_analyst')).body as any).migration;
  assert.equal((await call('POST', '/loyalty/points/migration/approve', 'approver', { hash: fresh.hash }, 'beto@ss1')).status, 200, 'se aprueba con la vista previa nueva');
});
