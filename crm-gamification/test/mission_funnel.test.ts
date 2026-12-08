// Embudo de una misión (asignada → iniciada → completada → recompensa confirmada) con «Siguiente acción recomendada»:
// responde al período y al segmento activos; la mayor caída entre asignación e inicio recomienda revisar la entrega de
// la misión y el acceso directo abre ese paso con el contexto; con recompensas fallidas propone un seguimiento para
// operaciones; con pocos datos la acción es ampliar el período o verificar la fuente; nunca atribuye una causa.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, onboard, ev, T } from './helpers.ts';
import { route } from '../src/api/router.ts';

const W = { starts_at: '2026-11-01T00:00:00Z', ends_at: '2026-12-31T00:00:00Z' };
const analyst = { id: 'ana', tenant_id: T };
type NA = { report: string; sufficient: boolean; finding: { what: string; reference: string; change_pct: number | null }; action: { label: string; who: string[]; screen: string }; basis: { data: string; limitations: string[] }; link: { kind: string; tab: string; label: string; ctx: Record<string, string> }; followup?: { title: string; owner: string }; measure: { kpi: string; horizon_days: number; how_to_return: string }; stages: { key: string; label: string; count: number; failed?: number; suppressed?: number; pending?: number }[]; context: Record<string, unknown> };
const get = async (app: ReturnType<typeof setup>['app'], q: string, role = 'crm_analyst') =>
  (await route(app, { method: 'GET', path: '/reports/next-action', query: new URLSearchParams(q), headers: { 'x-tenant-id': T, 'x-roles': role, 'x-actor': `${role}@ss1` }, body: {} }));

function world(n = 25) {
  const s = setup('2026-11-15T15:00:00Z');
  let k = 0;
  const bet = (p: string) => s.app.ingestor.ingest(ev(T, p, 'bet.settled', { bet_id: `b${++k}`, stake: { amount_minor: 10_000, currency: 'COP' }, product: 'casino' }, s.clock.now().toISOString()));
  for (let i = 0; i < n; i++) onboard(s.app, s.clock, `p${i}`);
  s.app.gamification.save(analyst, { id: 'ms_m1', brand_id: 'rumbawin', name: 'Dos apuestas', description: 'd', kind: 'count', event_type: 'bet.settled', target: 2, reward: { xp: 40 }, ...W });
  s.app.gamification.activate({ ...analyst, canApprove: false }, 'ms_m1');
  return { ...s, bet };
}

test('Embudo de misión: etapas y mayor caída entre asignación e inicio → revisar la entrega, con el paso y el contexto', async () => {
  const { app, bet } = world();
  for (let i = 0; i < 6; i++) bet(`p${i}`); // 6 inician
  for (let i = 0; i < 3; i++) bet(`p${i}`); // 3 completan
  const r = await get(app, 'report=mission_funnel&mission=ms_m1&days=30');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const na = r.body as NA;
  assert.deepEqual(na.stages.map((s) => [s.key, s.count]), [['assigned', 25], ['started', 6], ['completed', 3], ['rewarded', 3]]);
  assert.equal(na.sufficient, true);
  assert.match(na.finding.what, /asignación|inicio/i);
  assert.match(na.finding.reference, /25 → 6/);
  assert.match(na.action.label, /Revisar la entrega de la misión/);
  assert.equal(na.link.tab, 'gamification');
  assert.deepEqual({ m: na.link.ctx.mision, e: na.link.ctx.etapa, d: na.link.ctx.days }, { m: 'ms_m1', e: 'started', d: '30' });
  assert.ok(na.basis.limitations.some((l) => /no permiten afirmar la causa/.test(l)), 'no atribuye una causa');
  assert.ok(na.basis.limitations.some((l) => /elegibles hoy/i.test(l)), 'explica que la asignación se mide con la elegibilidad actual');
  assert.ok(na.measure.kpi && na.measure.horizon_days > 0 && na.measure.how_to_return);
  assert.equal(na.followup, undefined, 'sin fallas, sin seguimiento a operaciones');
  assert.ok(!/apuest|deposit/i.test(na.action.label), 'no recomienda presionar a jugar o depositar');
});

test('Embudo de misión: responde al segmento activo y a los permisos', async () => {
  const { app, bet } = world();
  for (let i = 0; i < 6; i++) bet(`p${i}`);
  // segmento: jugadores con al menos 1 apuesta → todos los asignados del segmento iniciaron
  const seg = JSON.stringify({ field: 'stats.bets_count', op: 'gte', value: 1 });
  const na = (await get(app, `report=mission_funnel&mission=ms_m1&days=30&audiencia=${encodeURIComponent(seg)}`)).body as NA;
  assert.equal(na.stages[0].count, 6, 'la asignación cuenta solo el segmento');
  assert.equal(na.link.ctx.audiencia, seg, 'el acceso directo conserva el segmento');
  assert.equal((await get(app, 'report=mission_funnel&mission=ms_m1&days=30', 'support')).status, 403);
  assert.equal((await get(app, 'report=mission_funnel&mission=nope&days=30')).status, 404);
});

test('Embudo de misión: pocos datos → ampliar el período o verificar la fuente', async () => {
  const { app, bet } = world(5);
  bet('p0');
  const na = (await get(app, 'report=mission_funnel&mission=ms_m1&days=7')).body as NA;
  assert.equal(na.sufficient, false);
  assert.match(na.action.label, /Ampliar el período o verificar la fuente/);
  assert.equal(na.link.ctx.days, '90');
  assert.equal(na.link.ctx.mision, 'ms_m1', 'conserva la misión al ampliar');
});

test('Embudo de misión: recompensas fallidas → seguimiento para operaciones; las supresiones no son fallas', async () => {
  const { app, bet } = world();
  // premio aprobado con presupuesto para 2 entregas: el resto falla por presupuesto agotado (falla de entrega real)
  app.rewards.addItem({ id: 'rw_e2e_budget', name: 'Giro de prueba', tenant_id: T, brand_id: 'rumbawin', reward_type: 'free_spins', value: { amount_minor: 1000, currency: 'COP' }, validity_days: 7, budget_minor: 2000, approved_by: 'compliance@ss1' } as never);
  app.gamification.save(analyst, { id: 'ms_m2', brand_id: 'rumbawin', name: 'Con premio', description: 'd', kind: 'count', event_type: 'bet.settled', target: 1, reward: { reward_id: 'rw_e2e_budget' }, ...W });
  app.gamification.activate({ ...analyst, canApprove: false }, 'ms_m2'); // envía a aprobación
  app.gamification.activate({ id: 'aprobador', tenant_id: T, canApprove: true }, 'ms_m2'); // otra persona aprueba
  for (let i = 0; i < 25; i++) bet(`p${i}`); // todos inician y completan; solo 2 premios caben en el presupuesto
  const na = (await get(app, 'report=mission_funnel&mission=ms_m2&days=30')).body as NA;
  const rewarded = na.stages.find((s) => s.key === 'rewarded')!;
  assert.equal(rewarded.count + (rewarded.failed ?? 0) + (rewarded.suppressed ?? 0) + (rewarded.pending ?? 0), 25, 'cada completada queda en una sola situación');
  assert.ok((rewarded.failed ?? 0) > 0, JSON.stringify(rewarded));
  assert.match(na.action.label, /recompensa/i);
  assert.equal(na.followup?.owner, 'operaciones');
  assert.match(na.followup?.title ?? '', /Con premio/);
});
