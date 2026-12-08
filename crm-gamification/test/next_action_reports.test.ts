// «Siguiente acción recomendada» en los reportes que aún no la tenían: impacto de recorridos, calidad de fuentes,
// tratamiento vs. control, experimentos, abuso de bonos y cola de fallas. Cada una trae hallazgo con referencia,
// acción con rol y pantalla, fundamento con limitaciones (sin atribuir causas), acceso directo con contexto y medición.
// Con pocos datos, la acción es ampliar el período o verificar la fuente. Datos SINTÉTICOS armados en la prueba.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextForJourneyImpact, nextForSources, nextForCampaigns, nextForExperiments, nextForAbuse, nextForFailures } from '../src/analytics/nextActionReports.ts';
import type { NextAction } from '../src/analytics/nextAction.ts';
import { setup, T } from './helpers.ts';
import { route } from '../src/api/router.ts';

const complete = (na: NextAction) => {
  assert.ok(na.finding.what && na.finding.reference, 'hallazgo y referencia');
  assert.ok(na.action.label && na.action.who.length && na.action.screen, 'acción, quién y dónde');
  assert.ok(na.basis.data, 'fundamento');
  assert.ok(na.link.tab && na.link.label, 'acceso directo');
  assert.ok(na.measure.kpi && na.measure.horizon_days > 0 && na.measure.how_to_return, 'medición');
};
const arm = (n: number, dep: number, ngr: number) => ({ n, deposit_rate: dep, active_rate: 0.5, ngr_per_player_minor: ngr, ngr_sd_minor: 1000 });
const ji = (id: string, ci: [number, number] | null, reliable: boolean) => ({ journey_id: id, window_days: 14, mature: 400, maturing: 0, treatment: arm(300, 0.2, 5000), control: arm(100, 0.2, 5000), lift: { deposit_pp: 0, ngr_per_player_minor: ci ? (ci[0] + ci[1]) / 2 : null, ngr_ci95_minor: ci, incremental_ngr_minor: ci ? (ci[0] + ci[1]) * 150 : null, reliable }, cost_minor: 0, roi: null, rank_score: null });

test('Impacto de recorridos: efecto negativo fiable → revisar ese recorrido; sin resultados fiables → esperar muestra', () => {
  const na = nextForJourneyImpact({ window_days: 14, journeys: [ji('j_ok', [100, 900], true), ji('j_bad', [-900, -100], true)], names: { j_bad: 'Reactivación' } });
  complete(na); assert.equal(na.sufficient, true);
  assert.match(na.action.label, /Reactivación/); assert.equal(na.link.tab, 'builder'); assert.equal(na.link.ctx.recorrido, 'j_bad');
  assert.ok(na.basis.limitations.some((l) => /intervalo|control/i.test(l)));
  const thin = nextForJourneyImpact({ window_days: 14, journeys: [ji('j1', null, false)], names: {} });
  assert.equal(thin.sufficient, false); assert.match(thin.action.label, /Ampliar|verificar/i);
});

test('Fuentes de adquisición: la fuente «mala» con más inversión, sin afirmar que la fuente causa el valor', () => {
  const src = (id: string, verdict: string, spend: number) => ({ campaign_id: id, name: `Fuente ${id}`, channel: 'meta', registrations: 200, ftd: 40, ftd_rate: 0.2, predicted_value_30d_minor: 1000, d7_active_rate: 0.3, abuse_share: 0, rg_share: 0, spend_minor: spend, cost_per_ftd_minor: spend / 40, value_to_cpa: verdict === 'mala' ? 0.4 : 1.5, verdict, reasons: verdict === 'mala' ? ['valor sobre CPA 0,4'] : [] });
  const na = nextForSources({ days: 30, sources: [src('a', 'buena', 1e6), src('b', 'mala', 5e6), src('c', 'mala', 1e6)] as never });
  complete(na); assert.match(na.finding.what, /Fuente b/); assert.equal(na.link.ctx.fuente, 'b'); assert.equal(na.link.ctx.days, '30');
  assert.ok(na.basis.limitations.some((l) => /no prueba|causa/i.test(l)));
  assert.equal(nextForSources({ days: 30, sources: [src('x', 'sin_datos', 0)] as never }).sufficient, false);
});

test('Tratamiento vs. control: sin grupo de control → agregarlo para poder medir el incremento', () => {
  const c = (id: string, ctl: number) => ({ campaign: id, treatment: { n: 500, conversions: 50, rate: 0.1 }, control: { n: ctl, conversions: 0, rate: 0 }, estimated_lift: { absolute: null, ci95: null, reliable: false, note: '' }, cost_minor: 0 });
  const na = nextForCampaigns({ campaigns: [c('j_a', 0)] as never, names: { j_a: 'Bienvenida' } });
  complete(na); assert.match(na.action.label, /grupo de control/i); assert.equal(na.link.ctx.recorrido, 'j_a');
  assert.equal(nextForCampaigns({ campaigns: [] as never, names: {} }).sufficient, false);
});

test('Experimentos: una variante con probabilidad ≥ 95 % → proponer promoverla con aprobación; si no, seguir midiendo', () => {
  const v = (id: string, pb: number, decided: number) => ({ id, label: `Variante ${id}`, assigned: decided, decided, conversions: Math.round(decided * 0.1), rate: 0.1, ci95: [0.05, 0.15], p_best: pb, allocation: 0.5 });
  const na = nextForExperiments({ splits: [{ journey_id: 'j_x', journey_name: 'Bono', node_id: 's1', variants: [v('a', 0.97, 400), v('b', 0.03, 400)] }] as never });
  complete(na); assert.match(na.action.label, /Variante a/); assert.ok(na.action.who.includes('approver') || /aprob/i.test(na.action.label));
  const open = nextForExperiments({ splits: [{ journey_id: 'j_x', journey_name: 'Bono', node_id: 's1', variants: [v('a', 0.6, 400), v('b', 0.4, 400)] }] as never });
  assert.match(open.action.label, /Seguir|esperar/i);
});

test('Abuso de bonos: revisar a los de nivel «Alto»; nunca sugiere bloquear depósitos ni el juego', () => {
  const na = nextForAbuse({ players: 900, tiers: { ok: 870, watch: 20, high: 10, valuable: 0 }, held_grants: 4 } as never);
  complete(na); assert.match(na.action.label, /10/); assert.ok(!/bloquear (el )?(depósito|juego)/i.test(na.action.label));
  assert.ok(na.basis.limitations.some((l) => /reglas|intención/i.test(l)));
});

test('Cola de fallas: el grupo mayor; transitorias → reprocesar; inciertas → conciliar antes; con seguimiento para operaciones', () => {
  const f = (cls: string, channel: string, reason: string) => ({ class: cls, channel, reason, reason_text: `motivo ${reason}`, status: 'failed' });
  const items = [...Array(6)].map(() => f('incierta', 'sms', 'timeout')).concat([...Array(3)].map(() => f('transitoria', 'email', 'rate_limit')));
  const na = nextForFailures({ items } as never);
  complete(na); assert.match(na.action.label, /Conciliar/i); assert.equal(na.link.tab, 'failures'); assert.equal(na.link.ctx.reason, 'timeout'); assert.equal(na.followup?.owner, 'operaciones');
  const tr = nextForFailures({ items: items.slice(6) } as never);
  assert.match(tr.action.label, /Reprocesar/i);
  assert.equal(nextForFailures({ items: [] } as never).finding.what, 'Sin fallas pendientes');
});

test('API: los seis reportes responden con la forma completa y respetan permisos', async () => {
  const { app } = setup();
  const get = (q: string, role = 'tenant_admin') => route(app, { method: 'GET', path: '/reports/next-action', query: new URLSearchParams(q), headers: { 'x-tenant-id': T, 'x-roles': role, 'x-actor': `${role}@ss1` }, body: {} });
  for (const r of ['journey_impact', 'acq_sources', 'campaign_uplift', 'experiments', 'bonus_abuse', 'failures']) {
    const res = await get(`report=${r}&days=30`);
    assert.equal(res.status, 200, `${r}: ${JSON.stringify(res.body)}`);
    complete(res.body as NextAction);
    assert.equal((res.body as NextAction).report, r);
  }
  assert.equal((await get('report=failures', 'rg_officer')).status, 403, 'sin permiso de la cola de fallas');
  assert.equal((await get('report=acq_sources', 'support')).status, 403);
});
