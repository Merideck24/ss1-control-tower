/**
 * Control Tower 360° · Eventos canónicos: el contrato AsyncAPI no se desvía del código, cada evento de
 * entrada genera su evento canónico con el sobre completo, el mismo hecho no se publica dos veces, y los
 * eventos derivados (gamificación, campañas, protección) salen de los servicios existentes.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { route } from '../src/api/router.ts';
import { EVENT_TYPES } from '../src/domain/events.ts';
import { CANONICAL_EVENTS } from '../src/events/canonical.ts';
import { setup, onboard, ev, T } from './helpers.ts';

const camel = (t: string) => t.split(/[._]/).map((x, i) => (i ? x[0].toUpperCase() + x.slice(1) : x)).join('');

test('Contrato: AsyncAPI documenta cada evento de entrada y cada evento canónico', () => {
  const y = readFileSync(new URL('../contracts/events.asyncapi.yaml', import.meta.url), 'utf8');
  for (const t of EVENT_TYPES) {
    assert.ok(y.includes(`      ${camel(t)}: { $ref: '#/components/messages/${camel(t)}' }`), `canal crm.events sin ${t}`);
    assert.ok(new RegExp(`\\n    ${camel(t)}:\\n`).test(y), `mensaje sin definir: ${t}`);
  }
  const en = /event_type: \{ type: string, enum: \[([^\]]+)\] \}/.exec(y)![1].split(', ');
  assert.deepEqual(en, CANONICAL_EVENTS.map((e) => e.name), 'canónicos del contrato = catálogo del código');
  assert.equal(CANONICAL_EVENTS.length, 26, 'los 26 eventos mínimos del Control Tower 360°');
  assert.ok(CANONICAL_EVENTS.every((e) => e.status !== 'pendiente'), 'todos tienen origen');
});

test('Flujo canónico: entrada, gamificación, campañas y protección con el sobre completo e idempotencia', async () => {
  const { app, clock } = setup('2026-12-01T15:00:00Z');
  const A = { id: 'ana@ss1', tenant_id: T }, B = { id: 'beto@ss1', tenant_id: T };
  onboard(app, clock, 'c1');
  const send = (type: string, payload: Record<string, unknown>, id: string) => app.ingestor.ingest(ev(T, 'c1', type as never, payload as never, clock.now().toISOString(), { event_id: id }));
  send('player.login', { channel: 'mobile' }, 'l1');
  send('player.login', { channel: 'mobile' }, 'l1'); // duplicado
  send('player.limit.updated', { limit_type: 'deposit', period: 'week', amount_minor: 50_000_000, currency: 'COP', status: 'active' }, 'lim1');
  send('support.ticket.created', { ticket_id: 'tk1', category: 'payments', channel: 'chat' }, 's1');
  send('support.ticket.resolved', { ticket_id: 'tk1', resolution: 'solved', satisfaction: 5 }, 's2');
  send('deposit.settled', { deposit_id: 'd1', amount_minor: 1_000_000, currency: 'COP' }, 'dep1');
  const p = app.ingestor.get(T, 'c1')!;
  assert.equal(p.last_login?.channel, 'mobile');
  assert.equal(p.limits?.['deposit:week']?.status, 'active');
  assert.deepEqual([p.support?.open.length, p.support?.resolved, p.support?.satisfaction], [0, 1, [5]]);
  // gamificación: regalo reclamado → reward.issued + boleto + medalla → achievement.unlocked; XP → loyalty.points.earned
  app.gifts.saveDraft(A, { id: 'reg_c', brand_id: 'rumbawin', name: 'Regalo', message: 'Para ti', reward: { xp: 10 }, audience: { players: ['c1'] }, max_recipients: 5, expires_at: '2026-12-09T00:00:00Z' } as never);
  app.gifts.submit(A, 'reg_c'); app.gifts.approve(B, 'reg_c'); app.gifts.claim(T, 'c1', 'reg_c');
  const types = new Set(app.events.list(T, { customer: 'c1', limit: 500 }).map((e) => e.event_type));
  for (const t of ['player.registered', 'player.verified', 'player.consent.updated', 'player.protection.updated', 'player.login', 'player.limit.updated', 'support.ticket.created', 'support.ticket.resolved', 'transaction.completed', 'reward.issued', 'achievement.unlocked', 'loyalty.points.earned'])
    assert.ok(types.has(t), `falta ${t}`);
  assert.equal(app.events.list(T, { type: 'player.login' }).length, 1, 'el duplicado no se publica dos veces');
  const e = app.events.list(T, { type: 'transaction.completed' })[0];
  for (const k of ['event_id', 'tenant_id', 'brand_id', 'customer_id', 'event_type', 'timestamp', 'source', 'correlation_id', 'schema_version', 'payload']) assert.ok(k in e, `sobre sin ${k}`);
  assert.equal(JSON.stringify(app.events.list(T)).includes('a***@mail.com'), false, 'sin correo en el flujo');
  // regalo vencido → reward.expired
  onboard(app, clock, 'c2');
  app.gifts.saveDraft(A, { id: 'reg_v', brand_id: 'rumbawin', name: 'Regalo', message: 'Para ti', reward: { xp: 10 }, audience: { players: ['c2'] }, max_recipients: 5, expires_at: '2026-12-02T00:00:00Z' } as never);
  app.gifts.submit(A, 'reg_v'); app.gifts.approve(B, 'reg_v');
  clock.set('2026-12-03T00:00:00Z'); app.gifts.tick();
  assert.equal(app.events.list(T, { type: 'reward.expired', customer: 'c2' }).length, 1);
  // API: catálogo y flujo con permisos
  const call = (path: string, roles: string) => route(app, { method: 'GET', path: path.split('?')[0], query: new URLSearchParams(path.split('?')[1] ?? ''), headers: { 'x-tenant-id': T, 'x-roles': roles, 'x-actor': 'x' }, body: {} }) as Promise<{ status: number; body: any }>;
  assert.equal((await call('/events/catalog', 'support')).body.length, 26);
  const st = (await call('/events/canonical?type=reward.issued', 'crm_analyst')).body;
  assert.ok(st.items.length >= 1 && st.last_24h > 0 && st.catalog.length === 26);
  assert.equal((await call('/events/canonical', 'support')).status, 403);
});
