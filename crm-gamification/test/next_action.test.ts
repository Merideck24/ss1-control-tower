// «Siguiente acción recomendada»: hallazgo con referencia, acción con quién y dónde, fundamento y limitaciones,
// acceso directo con el contexto, y medición. Sin datos suficientes, la acción es verificar la fuente o ampliar el período.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextForPeriods, nextForRanking, nextForFunnel } from '../src/analytics/nextAction.ts';
import { setup, onboard, ev, T } from './helpers.ts';
import { route } from '../src/api/router.ts';

const row = (period: string, o: Partial<Record<string, number>> = {}) => ({ period, currency: 'COP', deposits: 0, withdrawals: 0, net_deposits: 0, turnover: 0, wins: 0, ggr: 0, rtp: null, bonus_cost: 0, ngr: 0, active_players: 0, ftd: 0, registrations: 0, ...o });

test('Período: la mayor caída frente al período anterior se vuelve una acción con contexto y medición', () => {
  const rows = [...Array(14)].map((_, i) => row(`2026-11-${String(i + 1).padStart(2, '0')}`, { active_players: i < 7 ? 100 : 60, ngr: 1_000_000, ftd: 10, registrations: 40 }));
  const r = nextForPeriods(rows, { days: 14, granularity: 'day' });
  assert.equal(r.sufficient, true);
  assert.match(r.finding.what, /Jugadores activos/);
  assert.equal(r.finding.change_pct, -0.4);
  assert.match(r.finding.reference, /7 días anteriores/);
  assert.equal(r.link.tab, 'tower');
  assert.ok(r.action.who.length && r.action.screen);
  assert.ok(r.measure.kpi && r.measure.horizon_days > 0);
  assert.ok(r.basis.limitations.some((l) => /causa/.test(l)), 'no atribuye causa sin evidencia');
});

test('Período: con pocos datos la siguiente acción es ampliar el período o verificar la fuente', () => {
  const r = nextForPeriods([row('2026-11-01', { active_players: 3 })], { days: 1, granularity: 'day' });
  assert.equal(r.sufficient, false);
  assert.match(r.action.label, /Ampliar el período|verificar la fuente/i);
});

test('Ranking: un elemento «potencial» lleva a preparar una campaña; si solo hay atípicos o poca muestra, a verificar', () => {
  const base = { players: 30, bets: 300, turnover: 1, ggr: 1, ggr_per_player: 1, rtp: 0.9, acquisition_pct: 0.1, retention_pct: 0.8, growth_pct: 0.1, share_players: 0.05, atypical: false, enough_sample: true };
  const r = nextForRanking({ dimension: 'game', rows: [{ ...base, key: 'g_rio_magico', tags: ['potencial'] }, { ...base, key: 'g_x', tags: [] }] }, { days: 30 });
  assert.match(r.action.label, /campaña/i);
  assert.equal(r.link.kind, 'draft');
  assert.equal(r.link.ctx.juego, 'g_rio_magico');
  assert.equal(r.link.tab, 'campaigns', 'abre la campaña guiada');
  assert.equal(r.link.ctx.objetivo, 'visibility');
  const thin = nextForRanking({ dimension: 'game', rows: [{ ...base, key: 'g_y', tags: ['muestra insuficiente'], enough_sample: false }] }, { days: 7 });
  assert.equal(thin.sufficient, false);
});

test('Embudo de un recorrido: la mayor caída entre pasos lleva a revisar ese paso; con fallas de entrega, a un seguimiento para operaciones', () => {
  const r = nextForFunnel({ journey_id: 'j3', name: 'Aviso', steps: [{ node: 'entry', label: 'Entrada', reached: 100 }, { node: 'notify', label: 'Mensaje in-app', reached: 40, failed: 12, suppressed: 30 }, { node: 'end', label: 'Fin', reached: 40 }] }, { days: 30 });
  assert.match(r.finding.what, /Mensaje in-app/);
  assert.equal(r.link.ctx.nodo, 'notify');
  assert.equal(r.followup?.owner, 'operaciones');
  assert.ok(r.basis.limitations.length);
});

test('API: /reports/next-action responde al período y a los filtros activos', async () => {
  const { app, clock } = setup();
  onboard(app, clock, 'n1');
  app.ingestor.ingest(ev(T, 'n1', 'deposit.settled', { deposit_id: 'd1', amount_minor: 1_000_000, currency: 'COP' }, clock.now().toISOString()));
  const call = (q: string) => route(app, { method: 'GET', path: '/reports/next-action', query: new URLSearchParams(q), headers: { 'x-tenant-id': T, 'x-roles': 'crm_analyst', 'x-actor': 'a@ss1' }, body: {} });
  const r = await call('report=bi_period&days=30&granularity=day');
  assert.equal(r.status, 200);
  assert.equal((r.body as { context: { days: number } }).context.days, 30);
  assert.equal((await call('report=nada')).status, 422);
  assert.equal((await route(app, { method: 'GET', path: '/reports/next-action', query: new URLSearchParams('report=bi_period'), headers: { 'x-tenant-id': T, 'x-roles': 'support', 'x-actor': 's@ss1' }, body: {} })).status, 403);
});
