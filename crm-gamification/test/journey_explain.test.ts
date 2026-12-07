// Simulación explicada: cada paso dice qué pasó y por qué (rama de la condición con el valor del jugador, duración de
// la espera, envío posible/pospuesto/suprimido con su motivo y por dónde sigue), con el camino para resaltarlo.
// El borrador se simula sin guardarlo; un borrador inválido señala el bloque exacto.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, onboard, ev, T } from './helpers.ts';
import { route } from '../src/api/router.ts';

const call = (app: ReturnType<typeof setup>['app'], path: string, role: string, body: Record<string, unknown>) =>
  route(app, { method: 'POST', path, query: new URLSearchParams(), headers: { 'x-tenant-id': T, 'x-roles': role, 'x-actor': `${role}@ss1` }, body });
const draft = (nodes: unknown[], entry = 'cond') => ({ id: 'j_draft_sim', brand_id: 'rumbawin', name: 'Borrador', purpose: 'marketing', control_group_pct: 0, trigger: { event_type: 'player.login' }, entry, nodes });
const NODES = [
  { id: 'cond', type: 'condition', rule: { field: 'kyc', op: 'eq', value: 'verified' }, on_true: 'espera', on_false: 'fin' },
  { id: 'espera', type: 'wait', duration_ms: 24 * 3_600_000, next: 'msg' },
  { id: 'msg', type: 'message', channel: 'email', template: 'welcome_message', next: 'fin' },
  { id: 'fin', type: 'exit' },
];
type Step = { node: string; type: string; title: string; explanation: string; branch?: string; next?: string; status: string };

test('Borrador sin guardar: camino, rama con el valor del jugador, espera con su duración y envío', async () => {
  const { app, clock } = setup();
  onboard(app, clock, 's1');
  clock.advance(25 * 3_600_000); app.policy.markRgFeedSynced(T); // los mensajes de bienvenida de hoy ya no cuentan para el tope diario
  const before = app.registry.list(T).length;
  const r = await call(app, '/journeys/simulate', 'crm_analyst', { journey: draft(NODES), player_id: 's1' });
  assert.equal(r.status, 200);
  const b = r.body as { path: string[]; steps: Step[]; status: string };
  assert.deepEqual(b.path, ['cond', 'espera', 'msg', 'fin']);
  const cond = b.steps.find((s) => s.node === 'cond')!;
  assert.equal(cond.branch, 'sí');
  assert.match(cond.explanation, /KYC/); assert.match(cond.explanation, /verified|Verificado/);
  assert.equal(cond.next, 'espera');
  assert.match(b.steps.find((s) => s.node === 'espera')!.explanation, /24 h/);
  assert.equal(b.steps.find((s) => s.node === 'msg')!.status, 'ok');
  assert.equal(app.registry.list(T).length, before, 'no guarda el borrador');
});

test('Suprimido: explica el motivo y por dónde sigue; rama «no» con el valor real', async () => {
  const { app, clock } = setup();
  onboard(app, clock, 's2', T, { email: false, verify: false }); app.policy.markRgFeedSynced(T);
  let b = (await call(app, '/journeys/simulate', 'crm_analyst', { journey: draft(NODES), player_id: 's2' })).body as { path: string[]; steps: Step[] };
  const cond = b.steps.find((s) => s.node === 'cond')!;
  assert.equal(cond.branch, 'no'); assert.equal(cond.next, 'fin');
  assert.deepEqual(b.path, ['cond', 'fin']);
  // sin la condición: el mensaje se suprime por consentimiento y el recorrido continúa
  b = (await call(app, '/journeys/simulate', 'crm_analyst', { journey: draft(NODES.slice(2), 'msg'), player_id: 's2' })).body as { path: string[]; steps: Step[] };
  const msg = b.steps.find((s) => s.node === 'msg')!;
  assert.equal(msg.status, 'blocked');
  assert.match(msg.explanation, /consentimiento/i);
  assert.match(msg.explanation, /sigue/i);
});

test('Borrador inválido: 422 con el bloque exacto que impide publicar', async () => {
  const { app, clock } = setup();
  onboard(app, clock, 's3');
  const bad = [{ ...NODES[0], on_false: 'nadie' }, ...NODES.slice(1)];
  const r = await call(app, '/journeys/simulate', 'crm_analyst', { journey: draft(bad), player_id: 's3' });
  assert.equal(r.status, 422);
  assert.equal((r.body as { node: string }).node, 'cond');
  assert.equal((await call(app, '/journeys/simulate', 'support', { journey: draft(NODES), player_id: 's3' })).status, 403);
});

test('Recorrido publicado: la simulación existente también trae pasos explicados y camino', async () => {
  const { app, clock } = setup();
  onboard(app, clock, 's4'); app.policy.markRgFeedSynced(T);
  app.ingestor.ingest(ev(T, 's4', 'deposit.settled', { deposit_id: 'd', amount_minor: 1000, currency: 'COP' }, clock.now().toISOString()));
  const j = app.registry.list(T).find((x) => x.status === 'published')!;
  const r = await call(app, `/journeys/${j.id}/simulate`, 'crm_analyst', { player_id: 's4' });
  const b = r.body as { path: string[]; steps: Step[] };
  assert.ok(b.path.length > 0 && b.steps.length > 0);
  assert.ok(b.steps.every((s) => s.title && s.explanation));
});
