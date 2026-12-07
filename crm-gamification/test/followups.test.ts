// Seguimientos: responsable, vencimiento, estado y resultado; origen para volver al contexto; reintentos sin duplicar.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, onboard, T } from './helpers.ts';
import { route } from '../src/api/router.ts';

const H = (roles: string, actor = 'ana@ss1') => ({ 'x-tenant-id': T, 'x-roles': roles, 'x-actor': actor });
const call = (app: ReturnType<typeof setup>['app'], method: string, path: string, roles: string, body: Record<string, unknown> = {}, q = '', actor?: string) =>
  route(app, { method, path, query: new URLSearchParams(q), headers: H(roles, actor), body });

test('Seguimiento: se crea con lo indispensable, valida junto al campo y vuelve al origen', async () => {
  const { app, clock } = setup();
  onboard(app, clock, 'f1');
  const bad = await call(app, 'POST', '/followups', 'support', { title: 'x', owner: '', due_at: 'mañana' });
  assert.equal(bad.status, 422);
  const fields = (bad.body as { fields: Record<string, string> }).fields;
  assert.ok(fields.title && fields.owner && fields.due_at, 'errores por campo para mostrarlos junto a cada uno');
  const body = { request_id: 'rq-1', title: 'Llamar por el depósito revertido', owner: 'soporte@ss1', due_at: '2026-11-16', player_id: 'f1',
    origin: { type: 'player', id: 'f1', label: 'Perfil 360 de f1', route: 'perfil-360', context: { jugador: 'f1' } } };
  const r = await call(app, 'POST', '/followups', 'support', body);
  assert.equal(r.status, 201);
  const f = r.body as { id: string; status: string; actions: string[] };
  assert.equal(f.status, 'open');
  assert.ok(f.actions.includes('start') && f.actions.includes('resolve'), 'acciones disponibles según el rol');
  const again = await call(app, 'POST', '/followups', 'support', body);
  assert.equal((again.body as { id: string }).id, f.id, 'reintento con la misma solicitud: no duplica');
  assert.equal(((await call(app, 'GET', '/followups', 'support', {}, 'player=f1')).body as { items: unknown[] }).items.length, 1);
  assert.equal((await call(app, 'POST', '/followups', 'auditor', body)).status, 403, 'el auditor solo consulta');
});

test('Seguimiento: estados, resultado obligatorio al resolver, vencidos y pendientes por responsable', async () => {
  const { app, clock } = setup();
  const mk = async (title: string, due: string, owner = 'soporte@ss1') => (await call(app, 'POST', '/followups', 'crm_analyst', { title, owner, due_at: due, origin: { type: 'report', id: 'bi:report', label: 'BI', route: 'business-intelligence', context: { days: '30' } } })).body as { id: string };
  const a = await mk('Revisar la entrega de la misión', '2026-11-14');
  const b = await mk('Verificar la fuente del reporte', '2026-11-20', 'ops@ss1');
  const list = ((await call(app, 'GET', '/followups', 'crm_analyst', {}, 'status=pending')).body as { items: { id: string; overdue: boolean }[] }).items;
  assert.deepEqual(list.map((x) => [x.id, x.overdue]), [[a.id, true], [b.id, false]], 'pendientes ordenados por vencimiento, con vencidos marcados');
  assert.equal(((await call(app, 'GET', '/followups', 'crm_analyst', {}, 'owner=ops@ss1')).body as { items: unknown[] }).items.length, 1);
  assert.equal((await call(app, 'POST', `/followups/${a.id}`, 'support', { action: 'resolve' })).status, 422, 'resolver exige el resultado');
  await call(app, 'POST', `/followups/${a.id}`, 'support', { action: 'start' });
  clock.advance(3_600_000);
  const done = (await call(app, 'POST', `/followups/${a.id}`, 'support', { action: 'resolve', outcome: 'Se reenvió la misión: era un fallo de canal' })).body as { status: string; outcome: string; history: { action: string }[] };
  assert.equal(done.status, 'done');
  assert.deepEqual(done.history.map((h) => h.action), ['created', 'start', 'resolve']);
  assert.equal(((await call(app, 'GET', '/followups', 'crm_analyst', {}, 'status=pending')).body as { items: unknown[] }).items.length, 1);
  assert.ok(app.audit.list(T).some((x) => x.action === 'followup.resolve'));
});

test('Filtro «Todos»: status=all devuelve todos los estados', async () => {
  const { app } = setup();
  const a = { id: 'x@ss1', tenant_id: T };
  const o = { type: 'report' as const, id: 'bi', label: 'BI', route: 'bi', context: {} };
  const f1 = app.followups.create(a, { title: 'Revisar caída', owner: 'x@ss1', due_at: '2026-12-20', origin: o });
  app.followups.create(a, { title: 'Otro pendiente', owner: 'x@ss1', due_at: '2026-12-21', origin: o });
  app.followups.update(a, f1.id, { action: 'resolve', outcome: 'Revisado y documentado' });
  assert.equal(app.followups.list(T, { status: 'all' }).length, 2);
});
