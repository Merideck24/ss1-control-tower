// Campaña guiada: objetivo → audiencia → canal → mensaje → calendario → medición. Borrador reanudable; vista previa
// con audiencia estimada, exclusiones (JR, consentimiento, ticket abierto), horario silencioso y conflictos; al
// construir queda un recorrido de marketing en BORRADOR que pasa por la aprobación existente (nunca se activa solo).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, onboard, ev, T } from './helpers.ts';
import { route } from '../src/api/router.ts';

const call = (app: ReturnType<typeof setup>['app'], method: string, path: string, role: string, body: Record<string, unknown> = {}) =>
  route(app, { method, path, query: new URLSearchParams(path.split('?')[1] ?? ''), headers: { 'x-tenant-id': T, 'x-roles': role, 'x-actor': `${role}@ss1` }, body });
const brief = {
  name: 'Reactivar verificados', objective: 'reactivation',
  audience: { rules: { field: 'kyc', op: 'eq', value: 'verified' } },
  channel: 'email', template: 'welcome_message',
  schedule: { trigger_event: 'player.login', delay_hours: 0 },
  measure: { event: 'deposit.settled', horizon_days: 14, control_group_pct: 10 },
};

test('Borrador: se guarda incompleto, se reanuda y valida cada campo con su mensaje', async () => {
  const { app } = setup();
  const r1 = await call(app, 'POST', '/campaigns', 'crm_analyst', { name: 'Reactivar verificados', objective: 'reactivation', step: 'audience' });
  assert.equal(r1.status, 201);
  const id = (r1.body as { id: string }).id;
  const again = await call(app, 'GET', `/campaigns/${id}`, 'crm_analyst');
  assert.equal((again.body as { step: string }).step, 'audience', 'se reanuda donde quedó');
  const bad = await call(app, 'POST', '/campaigns', 'crm_analyst', { id, ...brief, channel: 'paloma' });
  assert.equal(bad.status, 422);
  assert.ok((bad.body as { fields: Record<string, string> }).fields.channel);
  const derived = await call(app, 'POST', '/campaigns', 'crm_analyst', { id, ...brief, audience: { rules: { field: 'pred.churn', op: 'gte', value: 0.5 } } });
  assert.equal(derived.status, 422, 'un campo calculado no se puede evaluar dentro del recorrido');
  assert.match((derived.body as { fields: Record<string, string> }).fields.audience, /no se puede usar/);
  assert.equal((await call(app, 'POST', '/campaigns', 'support', brief)).status, 403);
});

test('Vista previa: audiencia estimada, exclusiones con motivo, horario silencioso y conflictos', async () => {
  const { app, clock } = setup();
  for (const p of ['c1', 'c2', 'c3']) onboard(app, clock, p);
  onboard(app, clock, 'c4', T, { email: false }); // sin consentimiento de correo
  onboard(app, clock, 'c5');
  app.ingestor.ingest(ev(T, 'c5', 'rg.status_changed', { status: 'self_excluded' }, clock.now().toISOString()));
  app.policy.markRgFeedSynced(T);
  const alertsBefore = app.policy.alerts().length;
  const r = await call(app, 'POST', '/campaigns/preview', 'crm_analyst', brief);
  assert.equal(r.status, 200);
  const b = r.body as { audience: { size: number }; reachable: number; exclusions: { reason: string; label: string; players: number }[]; quiet_hours: { start: number; end: number }; conflicts: unknown[]; ready: boolean; blockers: string[] };
  assert.equal(b.audience.size, 5, 'los cinco están verificados: la regla no excluye a nadie');
  assert.ok(b.exclusions.some((x) => /consent/.test(x.reason) && x.players === 1));
  assert.ok(b.exclusions.some((x) => /rg_restricted/.test(x.reason)));
  assert.equal(b.reachable, 3);
  assert.deepEqual(b.quiet_hours, { start: 22, end: 8 });
  assert.ok(Array.isArray(b.conflicts));
  assert.equal(app.policy.alerts().length, alertsBefore, 'la vista previa no genera alertas ni efectos');
});

test('Construir: crea un recorrido de marketing en borrador con audiencia, mensaje, grupo de control y medición; la activación pasa por aprobación', async () => {
  const { app } = setup();
  const id = ((await call(app, 'POST', '/campaigns', 'crm_analyst', brief)).body as { id: string }).id;
  const r = await call(app, 'POST', `/campaigns/${id}/build`, 'crm_analyst');
  assert.equal(r.status, 200);
  const { campaign, journey } = r.body as { campaign: { status: string; journey_id: string }; journey: { id: string; status: string; purpose: string; control_group_pct: number; trigger: { event_type: string }; nodes: { type: string }[] } };
  assert.equal(campaign.status, 'built');
  assert.equal(journey.status, 'draft');
  assert.equal(journey.purpose, 'marketing');
  assert.equal(journey.control_group_pct, 10);
  assert.equal(journey.trigger.event_type, 'player.login');
  assert.deepEqual(journey.nodes.map((n) => n.type), ['condition', 'message', 'exit']);
  assert.equal((await call(app, 'POST', `/journeys/${journey.id}/approve`, 'crm_analyst')).status, 403, 'la analista no se aprueba a sí misma');
  // un segundo build (reintento) no crea otro recorrido
  const again = await call(app, 'POST', `/campaigns/${id}/build`, 'crm_analyst');
  assert.equal((again.body as { journey: { id: string } }).journey.id, journey.id);
  assert.equal(app.registry.list(T).filter((j) => j.id === journey.id).length, 1);
});

test('Construir exige el brief completo', async () => {
  const { app } = setup();
  const id = ((await call(app, 'POST', '/campaigns', 'crm_analyst', { name: 'A medias', objective: 'reactivation' })).body as { id: string }).id;
  const r = await call(app, 'POST', `/campaigns/${id}/build`, 'crm_analyst');
  assert.equal(r.status, 422);
  assert.ok((r.body as { fields: Record<string, string> }).fields.channel);
});
