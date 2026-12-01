/**
 * Player DNA: vista unificada y explicable; protección, finanzas y auditoría según el rol; saldos separados;
 * historial de decisiones automáticas con regla, versión y resultado.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { route } from '../src/api/router.ts';
import { setup, onboard, ev, T } from './helpers.ts';

test('Player DNA: secciones por rol, saldos separados, rasgos explicables y decisiones', async () => {
  const { app, clock } = setup('2026-12-01T15:00:00Z');
  onboard(app, clock, 'dna1');
  const send = (type: string, payload: Record<string, unknown>, id: string) => app.ingestor.ingest(ev(T, 'dna1', type as never, payload as never, clock.now().toISOString(), { event_id: id }));
  send('deposit.settled', { deposit_id: 'd1', amount_minor: 2_000_000, currency: 'COP' }, 'd1');
  send('player.limit.updated', { limit_type: 'loss', period: 'month', amount_minor: 10_000_000, currency: 'COP', status: 'active' }, 'lim');
  app.tickets.earn(T, 'dna1', 2, 'prueba', 'seed'); // antes de la señal: después ya no se ganan boletos
  send('rg.risk_signal', { level: 'medium', score: 55, signals: ['night_play'] }, 'rs');
  const call = (roles: string) => route(app, { method: 'GET', path: '/players/dna1/dna', query: new URLSearchParams(), headers: { 'x-tenant-id': T, 'x-roles': roles, 'x-actor': `${roles}@ss1` }, body: {} }) as Promise<{ status: number; body: any }>;
  const sup = (await call('support')).body, rg = (await call('rg_officer')).body, an = (await call('crm_analyst')).body, au = (await call('auditor')).body;
  // protección: detalle solo para JR (y admin/auditor); los demás ven solo si hay restricción
  assert.deepEqual([sup.protection.detail !== undefined, sup.protection.risk_level], [true, undefined]);
  assert.equal(rg.protection.risk_level.level, 'medium');
  assert.equal(rg.protection.limits['loss:month'].status, 'active');
  assert.match(rg.protection.use, /nunca se usa para promociones/);
  // finanzas: solo con analytics.read
  assert.ok(sup.financial.detail && !('deposits_minor' in sup.financial));
  assert.equal(an.financial.deposits_minor, 2_000_000);
  // auditoría: solo con audit.read
  assert.equal(sup.audit, null); assert.ok(Array.isArray(au.audit));
  // saldos separados, sin dinero real
  assert.deepEqual(Object.keys(sup.wallets).sort(), ['achievement_score', 'coins', 'real_money', 'tournament_tickets', 'xp']);
  assert.equal(sup.wallets.tournament_tickets, 2);
  assert.match(sup.wallets.real_money, /PAM/);
  // rasgos explicables, ruta y decisiones con regla
  assert.ok(sup.traits.length >= 3 && sup.traits.every((t: any) => t.label && t.why));
  assert.equal(sup.journey.stage, 'pausa_jr', 'la señal de riesgo pone la ruta en pausa');
  assert.ok(sup.decisions.some((d: any) => d.kind === 'recorrido' && /grupo/.test(d.rule)));
  assert.ok(sup.events.some((e: any) => e.type === 'transaction.completed'));
  assert.ok(!JSON.stringify(sup).includes('night_play'), 'el detalle de señales nunca sale');
  assert.equal((await route(app, { method: 'GET', path: '/players/nadie/dna', query: new URLSearchParams(), headers: { 'x-tenant-id': T, 'x-roles': 'support', 'x-actor': 'x' }, body: {} })).status, 404);
});
