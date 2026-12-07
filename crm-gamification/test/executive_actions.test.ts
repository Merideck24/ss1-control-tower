import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, T, T2 } from './helpers.ts';
import { route } from '../src/api/router.ts';
import { seedAcquisitionHistory } from '../src/demoAcquisition.ts';
import { HEALTH_WEIGHTS, healthScore, kpiDictionary, opportunities, ActionCenter, ActionError, type KpiEntry } from '../src/analytics/executive.ts';
import type { KpiAlert } from '../src/analytics/kpiAlerts.ts';

const AT = '2026-11-23T15:00:00Z';
function world() {
  const { app, clock } = setup(AT);
  seedAcquisitionHistory(app, T, 90);
  const call = (method: string, path: string, roles: string, body: Record<string, unknown> = {}, tenant = T) => {
    const [p, q] = path.split('?');
    return route(app, { method, path: p, query: new URLSearchParams(q ?? ''), headers: { 'x-tenant-id': tenant, 'x-roles': roles, 'x-actor': `${roles}@ss1` }, body });
  };
  return { app, clock, call };
}

test('Diccionario de KPIs: cada KPI trae definición, fórmula, fuente, responsable y estado; lo que falta no es cero', () => {
  const { app } = world();
  const { kpis, inputs } = app.executive(T, 30);
  assert.ok(kpis.length >= 25);
  assert.equal(new Set(kpis.map((k) => k.id)).size, kpis.length);
  for (const k of kpis) {
    assert.ok(k.name && k.definition && k.formula && k.source && k.period && k.owner && k.drilldown && k.action, `${k.id} incompleto`);
    if (k.status === 'blocked') {
      assert.equal(k.current, null, `${k.id} bloqueado no debe mostrar valor`);
      assert.ok(k.blocked_reason, `${k.id} sin motivo de bloqueo`);
    }
    if (k.current === null) assert.notEqual(k.status, 'measured', `${k.id} sin valor no puede estar medido`);
  }
  // el NGR coincide con el informe de rendimiento y la variación es la relativa frente al período anterior
  const ngr = kpis.find((k) => k.id === 'ngr')!;
  assert.equal(ngr.current, inputs.current.totals.ngr_minor);
  assert.equal(ngr.previous, inputs.previous.totals.ngr_minor);
  assert.ok(Math.abs(ngr.variance! - (ngr.current! - ngr.previous!) / Math.abs(ngr.previous!)) < 1e-4);
  for (const id of ['customer_satisfaction', 'support_sla', 'fraud_rate']) assert.equal(kpis.find((k) => k.id === id)!.status, 'blocked');
  // el indicador de juego responsable no tiene dirección deseable: se informa, no se optimiza
  const rg = kpis.find((k) => k.id === 'rg_restricted_share')!;
  assert.equal(rg.better, null);
  assert.equal(rg.favorable, null);
  // depósitos operativos: todos los jugadores del período, no solo la cohorte
  assert.ok(kpis.find((k) => k.id === 'deposits_total')!.current! >= inputs.current.totals.deposits_minor);
});

const kpi = (id: string, current: number | null, previous: number | null, extra: Partial<KpiEntry> = {}): KpiEntry => ({
  id, name: id, definition: 'd', formula: 'f', source: 's', period: 'p', unit: 'ratio', better: 'higher', target: null, current, previous,
  variance: current !== null && previous ? (current - previous) / Math.abs(previous) : null, trend: null, favorable: null, on_target: null,
  confidence: 'high', sample: 100, owner: 'o', drilldown: 'tower', action: 'a', status: current === null ? 'insufficient_sample' : 'measured', ...extra,
});
const alert = (rule: string, severity: KpiAlert['severity'], acknowledged = false): KpiAlert => ({ id: `${rule}:x`, rule, severity, title: rule, detail: 'd', current: 1, threshold: 1, unit: 'ratio', window: '30 d', action: 'a', ...(acknowledged ? { acknowledged: { by: 'x', at: AT } } : {}) });

test('Health Score: excluye componentes sin datos, reparte pesos y una alerta crítica de cumplimiento sin revisar limita la nota', () => {
  const good = [kpi('ngr', 200, 100), kpi('roi', 1, 0.5), kpi('ftd', 150, 100), kpi('registrations', 130, 100), kpi('cost_per_ftd', 100, 120, { better: 'lower', target: 200, on_target: true }), kpi('retention_d30', 0.4, 0.3, { target: 0.25 }), kpi('event_latency_p95', 10, null, { better: 'lower', target: 250, on_target: true }), kpi('delivery_failure_rate', 0, null, { better: 'lower' }), kpi('data_freshness', 1, null, { better: 'lower' })];
  const clean = healthScore(good, []);
  assert.equal(clean.grade, 'Excelente');
  assert.deepEqual(clean.capped_by, []);
  const capped = healthScore(good, [alert('rg_share_high', 'critical')]);
  assert.ok(capped.score! <= 69);
  assert.equal(capped.grade, 'Atención');
  assert.equal(capped.capped_by.length, 1);
  // revisada la alerta, deja de limitar
  assert.equal(healthScore(good, [alert('rg_share_high', 'critical', true)]).grade, 'Excelente');
  // aplicar límites de juego responsable nunca resta: la proporción de JR no entra al puntaje
  const withRg = healthScore([...good, kpi('rg_restricted_share', 0.4, 0.1, { better: null })], []);
  assert.equal(withRg.score, clean.score);
  // sin datos de retención el componente se excluye en lugar de contar como cero
  const noRet = healthScore(good.filter((k) => k.id !== 'retention_d30'), []);
  assert.ok(noRet.excluded.includes('Retención'));
  assert.equal(noRet.components.find((c) => c.id === 'retention')!.score, null);
  assert.equal(healthScore([], []).components.filter((c) => c.score !== null).length, 1); // solo cumplimiento
  assert.equal(healthScore(good, []).components.find((c) => c.id === 'portfolio')!.score, null, 'sin datos por juego el portafolio no cuenta como cero');
  assert.deepEqual(Object.values(HEALTH_WEIGHTS).reduce((a, b) => a + b, 0), 100);
});

test('Oportunidades: priorizadas, con evidencia, responsable y supuesto explícito cuando hay impacto estimado', () => {
  const { app } = world();
  const { opportunities: opps } = app.executive(T, 30);
  assert.ok(opps.length >= 5);
  assert.equal(opps[0].priority, 'P1');
  assert.equal(opps[0].category, 'compliance');
  const rank = { P1: 0, P2: 1, P3: 2 };
  for (let i = 1; i < opps.length; i++) assert.ok(rank[opps[i - 1].priority] <= rank[opps[i].priority]);
  for (const o of opps) {
    assert.ok(o.problem && o.evidence.length && o.owner && o.recommended_action && o.success_kpi);
    if (o.impact.value_minor !== null || /≈/.test(o.impact.text)) assert.ok(o.impact.assumption, `${o.id} estima impacto sin supuesto`);
  }
  assert.ok(opps.some((o) => o.source.type === 'kpi_dictionary' && o.category === 'data_quality'), 'los KPI bloqueados generan una oportunidad de integración');
});

test('Centro de acciones: crear desde alerta (idempotente), estados válidos, nota obligatoria, resultado medido y auditoría', async () => {
  const { app, clock, call } = world();
  const alerts = (await call('GET', '/kpi-alerts', 'crm_analyst')).body as { alerts: { id: string; severity: string }[] };
  const critical = alerts.alerts.find((a) => a.severity === 'critical')!;
  const c1 = await call('POST', '/actions', 'rg_officer', { source: 'kpi_alert', ref: critical.id });
  assert.equal(c1.status, 201);
  const item = (c1.body as { item: { id: string; severity: string; sla_due: string; owner: string; evidence: string[]; outcome: { kpi_before: number | null } } }).item;
  assert.equal(item.severity, 'critical');
  assert.equal(Date.parse(item.sla_due) - Date.parse(AT), 4 * 3_600_000);
  assert.equal(item.owner, 'Responsible Gaming Officer');
  assert.ok(item.evidence.length >= 2);
  // la misma alerta no abre una segunda acción
  const c2 = await call('POST', '/actions', 'crm_analyst', { source: 'kpi_alert', ref: critical.id });
  assert.equal(c2.status, 200);
  assert.equal((c2.body as { item: { id: string } }).item.id, item.id);
  // el cliente no puede inventar el contenido: solo el origen
  assert.equal((await call('POST', '/actions', 'crm_analyst', { source: 'kpi_alert', ref: 'no-existe' })).status, 404);
  assert.equal((await call('POST', '/actions', 'crm_analyst', { source: 'otro', ref: 'x' })).status, 422);
  // permisos y aislamiento
  assert.equal((await call('POST', '/actions', 'auditor', { source: 'kpi_alert', ref: critical.id })).status, 403);
  assert.equal((await call('GET', '/actions', 'auditor')).status, 200);
  assert.equal((await call('POST', `/actions/${item.id}/transition`, 'crm_analyst', { to: 'investigating' }, T2)).status, 404);
  // transiciones
  assert.equal((await call('POST', `/actions/${item.id}/transition`, 'crm_analyst', { to: 'reopened' })).status, 422);
  assert.equal((await call('POST', `/actions/${item.id}/assign`, 'crm_analyst', { owner: 'Ana (JR)' })).status, 200);
  assert.equal((await call('POST', `/actions/${item.id}/transition`, 'rg_officer', { to: 'investigating' })).status, 200);
  assert.equal((await call('POST', `/actions/${item.id}/transition`, 'rg_officer', { to: 'resolved' })).status, 422, 'resolver sin nota');
  clock.advance(6 * 3_600_000);
  const overdue = (await call('GET', '/actions?status=investigating', 'crm_analyst')).body as { items: { id: string; overdue: boolean }[] };
  assert.equal(overdue.items[0].overdue, true, 'pasado el SLA de 4 h la acción queda vencida');
  const res = await call('POST', `/actions/${item.id}/transition`, 'rg_officer', { to: 'resolved', note: 'Creatividades pausadas y segmentación revisada con JR' });
  assert.equal(res.status, 200);
  const done = res.body as { status: string; outcome: { note: string; measured_at: string }; history: { to: string }[] };
  assert.equal(done.status, 'resolved');
  assert.ok(done.outcome.measured_at && done.outcome.note);
  assert.deepEqual(done.history.map((h) => h.to), ['open', 'open', 'investigating', 'resolved']);
  assert.equal((await call('POST', `/actions/${item.id}/transition`, 'rg_officer', { to: 'reopened' })).status, 422, 'reabrir sin nota');
  assert.equal((await call('POST', `/actions/${item.id}/transition`, 'rg_officer', { to: 'reopened', note: 'Reaparece en la semana 49' })).status, 200);
  assert.deepEqual(app.audit.list(T, {}).filter((e) => e.action.startsWith('action.')).map((e) => e.action), ['action.created', 'action.assigned', 'action.investigating', 'action.resolved', 'action.reopened']);
  const csv = await call('GET', '/actions?format=csv', 'auditor');
  assert.equal(csv.status, 200);
  assert.match(String(csv.body), /^\uFEFF?id,titulo,severidad/);
  assert.equal(app.actions.list(T2, clock.now()).length, 0);
});

test('Centro de acciones: crear desde una oportunidad y validación del dominio', async () => {
  const { app, call } = world();
  const opps = (await call('GET', '/opportunities', 'crm_analyst')).body as { items: { id: string; priority: string }[] };
  const o = opps.items.find((x) => x.id.startsWith('realloc:')) ?? opps.items.at(-1)!;
  const r = await call('POST', '/actions', 'crm_analyst', { source: 'opportunity', ref: o.id });
  assert.equal(r.status, 201);
  assert.equal((r.body as { item: { source: { type: string } } }).item.source.type, 'opportunity');
  const ac = new ActionCenter();
  assert.throws(() => ac.transition(T, 'act-99', 'x', new Date(AT), 'resolved', 'n', null), (e: unknown) => e instanceof ActionError && e.code === 'not_found');
  void app;
});

test('Resumen ejecutivo por rol: cada rol ve primero lo suyo y soporte no ve cifras financieras', async () => {
  const { call } = world();
  const admin = (await call('GET', '/executive/summary', 'tenant_admin')).body as { focus: { role: string }; health: { score: number | null; components: { id: string }[] }; headline: { id: string }[]; opportunities: { top: unknown[] }; data_quality: { blocked_kpis: string[] } };
  assert.equal(admin.focus.role, 'tenant_admin');
  assert.ok(admin.health.score !== null);
  assert.equal(admin.health.components[0].id, 'financial');
  assert.ok(admin.headline.some((k) => k.id === 'ngr'));
  assert.ok(admin.data_quality.blocked_kpis.length >= 3);
  const rg = (await call('GET', '/executive/summary', 'rg_officer')).body as { health: { components: { id: string }[] } };
  assert.equal(rg.health.components[0].id, 'compliance');
  const sup = (await call('GET', '/executive/summary', 'support')).body as { health: { score: number | null; components: { id: string }[] }; headline: { id: string }[] };
  assert.equal(sup.health.score, null);
  assert.ok(!sup.headline.some((k) => ['ngr', 'roi', 'deposits_total', 'cost_per_ftd'].includes(k.id)));
  assert.ok(sup.health.components.every((c) => ['operations', 'compliance', 'customer_experience'].includes(c.id)));
  const dict = (await call('GET', '/kpis/dictionary', 'support')).body as { kpis: { id: string }[] };
  assert.ok(!dict.kpis.some((k) => k.id === 'ngr'));
  const csv = await call('GET', '/kpis/dictionary?format=csv', 'auditor');
  assert.match(String(csv.body), /^\uFEFF?id,kpi,definicion,formula/);
  assert.equal((await call('GET', '/executive/summary', 'support', {}, 'tenant-desconocido')).status, 403);
});

test('Funciones puras: kpiDictionary y opportunities no inventan valores con datos vacíos', () => {
  const { app } = setup(AT);
  const ex = app.executive(T, 30);
  const measured = ex.kpis.filter((k) => k.status === 'measured');
  for (const k of measured) assert.notEqual(k.current, null);
  assert.ok(ex.kpis.find((k) => k.id === 'ctr')!.status !== 'measured', 'sin clics el CTR no se mide');
  assert.equal(ex.health.components.find((c) => c.id === 'growth')!.score === null || ex.health.components.find((c) => c.id === 'growth')!.drivers.every((d) => !d.includes('Costo por FTD')), true);
  // las mismas entradas dan el mismo resultado
  assert.deepEqual(kpiDictionary(ex.inputs).map((k) => k.current), ex.kpis.map((k) => k.current));
  assert.deepEqual(opportunities(ex.inputs, ex.kpis).map((o) => o.id), ex.opportunities.map((o) => o.id));
});
