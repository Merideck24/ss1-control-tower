import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, T, T2 } from './helpers.ts';
import { route } from '../src/api/router.ts';
import { seedAcquisitionHistory } from '../src/demoAcquisition.ts';
import { recFailures, recKpis, recMissions, recSegment, recAnalytics, recTower, MIN_MISSION_SAMPLE, type RecContext } from '../src/analytics/recommendations.ts';

const AT = '2026-11-23T15:00:00Z';
function world() {
  const { app, clock } = setup(AT);
  seedAcquisitionHistory(app, T, 90);
  const call = (method: string, path: string, roles: string, body: Record<string, unknown> = {}, tenant = T, headers: Record<string, string> = {}) => {
    const [p, q] = path.split('?');
    return route(app, { method, path: p, query: new URLSearchParams(q ?? ''), headers: { 'x-tenant-id': tenant, 'x-roles': roles, 'x-actor': `${roles}@ss1`, ...headers }, body });
  };
  return { app, clock, call };
}
const C: RecContext = { days: 30, brand: null, segment: null, filters: {} };
const FIVE = ['finding', 'action', 'basis', 'cta', 'measure'] as const;

test('Seguimiento desde un perfil: valida por campo, guarda el contexto, vence, se resuelve con resultado y aísla tenants', async () => {
  const { app, clock, call } = world();
  const pid = app.ingestor.all(T)[0].player_id;
  // sin campos indispensables: 422 con un mensaje por campo y un ejemplo
  let r = await call('POST', '/actions', 'crm_analyst', { kind: 'followup', source: 'player', title: 'ab', owner: '', due_at: 'mañana', context: { player_id: pid } });
  assert.equal(r.status, 422);
  const f = (r.body as { fields: Record<string, string> }).fields;
  assert.ok(f.title.includes('Ejemplo') && f.owner.includes('Ejemplo') && f.due_at.includes('Ejemplo'));
  // jugador de otro tenant o inexistente
  r = await call('POST', '/actions', 'crm_analyst', { kind: 'followup', source: 'player', title: 'Llamar al jugador', owner: 'soporte', context: { player_id: 'no-existe' } });
  assert.equal(r.status, 422); assert.ok((r.body as { fields: Record<string, string> }).fields.player_id);
  // válido, con contexto y vencimiento por fecha
  const body = { kind: 'followup', source: 'player', title: 'Llamar para confirmar el contacto', owner: 'soporte@rumbawin', due_at: '2026-11-25', severity: 'high', context: { player_id: pid, days: 30, filters: { kyc: 'verified' }, return_tab: 'profile', basura: 'x' } };
  r = await call('POST', '/actions', 'crm_analyst', body, T, { 'idempotency-key': 'k-1' });
  assert.equal(r.status, 201);
  const it = (r.body as { item: any }).item;
  assert.equal(it.source.type, 'player'); assert.equal(it.context.player_id, pid); assert.equal(it.context.return_tab, 'profile');
  assert.equal(it.context.basura, undefined, 'el contexto solo guarda claves conocidas');
  assert.equal(it.due_at, '2026-11-25T23:59:00.000Z');
  // reintento con la misma clave: el mismo seguimiento, sin duplicar
  r = await call('POST', '/actions', 'crm_analyst', body, T, { 'idempotency-key': 'k-1' });
  assert.equal(r.status, 200); assert.equal((r.body as { item: any }).item.id, it.id);
  assert.equal(app.actions.list(T, clock.now()).filter((a) => a.title === body.title).length, 1);
  // listado por jugador y aislamiento
  r = await call('GET', `/actions?player=${pid}`, 'support');
  assert.deepEqual((r.body as { items: any[] }).items.map((x) => x.id), [it.id]);
  r = await call('GET', `/actions?player=${pid}`, 'support', {}, T2);
  assert.equal((r.body as { items: any[] }).items.length, 0);
  // el auditor lee pero no crea
  r = await call('POST', '/actions', 'auditor', body);
  assert.equal(r.status, 403);
  // vence: al pasar la fecha aparece como vencido
  clock.set('2026-11-27T00:00:00Z');
  assert.equal(app.actions.list(T, clock.now()).find((a) => a.id === it.id)!.overdue, true);
  // resolver exige nota y guarda el resultado; queda en la auditoría
  r = await call('POST', `/actions/${it.id}/transition`, 'support', { to: 'resolved', note: 'Contacto confirmado por teléfono', result: 'Contacto actualizado' });
  assert.equal(r.status, 200);
  assert.equal((r.body as any).outcome.result, 'Contacto actualizado');
  assert.ok(app.audit.list(T, { action: 'action.resolved', subject: it.id }).length === 1);
  const csv = await call('GET', '/actions?format=csv', 'auditor');
  assert.match(String(csv.body), /Contacto actualizado/);
});

test('Recomendaciones: cada reporte devuelve las cinco partes y el acceso directo respeta el rol', async () => {
  const { call } = world();
  for (const report of ['tower', 'kpis', 'gamification', 'failures', 'analytics']) {
    const r = await call('GET', `/recommendations?report=${report}&days=30&canal=email`, 'crm_analyst');
    assert.equal(r.status, 200, report);
    const b = r.body as { items: any[]; context: RecContext };
    assert.ok(b.items.length >= 1, report);
    assert.equal(b.context.filters.canal, 'email', 'los filtros activos viajan en el contexto');
    for (const x of b.items) {
      for (const k of FIVE) assert.ok(x[k], `${report}: falta ${k}`);
      assert.ok(x.finding.text && x.finding.reference, `${report}: hallazgo sin referencia`);
      assert.ok(x.action.text && x.action.who.length && x.action.where.tab, `${report}: acción incompleta`);
      assert.ok(Array.isArray(x.basis.data) && Array.isArray(x.basis.limitations));
      assert.ok(x.measure.kpi && x.measure.horizon_days > 0 && x.measure.how);
      assert.equal(typeof x.cta.allowed, 'boolean'); assert.equal(x.cta.context.days, 30);
    }
  }
  // segmento: necesita el segmento; con él, propone campaña
  let r = await call('POST', '/recommendations', 'crm_analyst', { report: 'segments' });
  assert.equal(r.status, 422);
  r = await call('POST', '/recommendations', 'crm_analyst', { report: 'segments', segment: { rules: { field: 'kyc', op: 'eq', value: 'verified' } } });
  assert.equal(r.status, 200);
  const seg = (r.body as { items: any[] }).items[0];
  assert.equal(seg.cta.kind, 'campaign'); assert.equal(seg.cta.allowed, true);
  // el aprobador ve la misma recomendación pero no puede crear el borrador: se dice quién puede
  r = await call('POST', '/recommendations', 'approver', { report: 'segments', segment: { rules: { field: 'kyc', op: 'eq', value: 'verified' } } });
  const segA = (r.body as { items: any[] }).items[0];
  assert.equal(segA.cta.allowed, false); assert.ok(segA.cta.who_can.includes('CRM / Marketing'));
  // soporte no ve el reporte de analítica: 403, no una recomendación con datos que no puede ver
  r = await call('GET', '/recommendations?report=analytics', 'support');
  assert.equal(r.status, 403);
  r = await call('GET', '/recommendations?report=nada', 'crm_analyst');
  assert.equal(r.status, 422);
});

test('Recomendaciones: con datos insuficientes se pide verificar la fuente o ampliar el período, sin atribuir causas', () => {
  const m = recMissions(C, { missions: [{ id: 'm1', name: 'Poca', status: 'active', participants: MIN_MISSION_SAMPLE - 1, completions: 1, completion_rate: null, target: 3, kind: 'count' }] });
  assert.equal(m[0].status, 'insufficient_data'); assert.match(m[0].action.text, /Ampliar el período a 60 días|verificar la fuente/i);
  assert.equal(m[0].cta.kind, 'followup');
  const k = recKpis(C, { kpis: [] }); assert.equal(k[0].status, 'insufficient_data');
  const a = recAnalytics(C, { journeys: [], channels: [] }); assert.equal(a[0].status, 'insufficient_data');
  const t = recTower({ ...C, days: 90 }, { opportunities: [], blocked_kpis: ['CSAT'] }); assert.match(t[0].action.text, /Verificar la fuente/);
  const s = recSegment(C, { size: 10, excluded: 3 }); assert.equal(s[0].status, 'insufficient_data'); assert.notEqual(s[0].cta.kind, 'campaign');
});

test('Recomendación de misiones: señala la mayor caída del embudo frente al promedio y no afirma la causa', () => {
  const ms = [
    { id: 'a', name: 'Fácil', status: 'active', participants: 300, completions: 200, completion_rate: 0.66, target: 3, kind: 'count' },
    { id: 'b', name: 'Racha', status: 'active', participants: 200, completions: 10, completion_rate: 0.05, target: 3, kind: 'streak' },
    { id: 'c', name: 'Pausada', status: 'paused', participants: 900, completions: 0, completion_rate: 0, target: 3, kind: 'count' },
  ];
  const [r] = recMissions(C, { missions: ms });
  assert.equal(r.status, 'ok'); assert.match(r.finding.text, /Racha/); assert.match(r.finding.text, /190 de 200/);
  assert.match(r.finding.reference, /42 %/, 'referencia: promedio ponderado de las activas (210/500)');
  assert.equal(r.finding.change, '−37 pp frente al promedio', 'la diferencia entre tasas va en puntos porcentuales (5 % − 42 %)');
  assert.match(r.action.text, /^Revisar/); assert.ok(r.basis.limitations.some((l) => /no distinguen/.test(l)));
  assert.equal(r.cta.kind, 'open'); assert.equal(r.cta.context.mission, 'b');
});

test('Recomendación de fallas: las que requieren corrección van a un seguimiento, no a reprocesar', () => {
  const items = [{ journey_id: 'j1', channel: 'whatsapp', class: 'requiere_correccion', reason_text: 'Sin contacto', node_id: 'wa' }];
  const [r] = recFailures(C, { total: 40, by_class: { requiere_correccion: 38, transitoria: 2 }, by_channel: { whatsapp: 37, email: 3 }, items });
  assert.equal(r.cta.kind, 'followup'); assert.match(r.finding.text, /37 de 40/); assert.match(r.action.text, /j1/);
  const [ok] = recFailures(C, { total: 0, by_class: {}, by_channel: {}, items: [] });
  assert.equal(ok.status, 'ok'); assert.equal(ok.cta.kind, 'open');
});

test('Vista previa de campaña: valida por campo y estima audiencia, consentimiento, horario silencioso y conflictos sin efectos', async () => {
  const { app, call } = world();
  let r = await call('POST', '/campaigns/preview', 'crm_analyst', {});
  assert.equal(r.status, 422);
  assert.deepEqual(Object.keys((r.body as { fields: object }).fields).sort(), ['audience', 'channel', 'message']);
  const tpl = app.channels.templates(T).find((t) => t.purpose === 'marketing')!;
  const alertsBefore = app.policy.alerts().length;
  const auditBefore = app.audit.list(T).length;
  r = await call('POST', '/campaigns/preview', 'crm_analyst', { segment: { rules: { field: 'kyc', op: 'eq', value: 'verified' }, exclusions: { field: 'rg', op: 'neq', value: 'none' } }, channel: 'email', template: tpl.key, trigger: 'player.verified', starts_at: '2026-11-24', ends_at: '2026-11-30' });
  assert.equal(r.status, 200);
  const b = r.body as any;
  assert.ok(b.audience.segment_size > 0);
  assert.equal(b.delivery.allow + b.delivery.defer_quiet_hours + b.delivery.suppress, b.audience.segment_size, 'cada jugador del segmento cae en una sola categoría');
  assert.ok(b.quiet_hours.length >= 1 && typeof b.quiet_hours[0].start === 'number');
  assert.ok(Array.isArray(b.conflicts) && b.note);
  assert.equal(app.policy.alerts().length, alertsBefore, 'la vista previa no genera alertas operativas');
  assert.equal(app.audit.list(T).length, auditBefore, 'la vista previa no escribe en la auditoría');
  r = await call('POST', '/campaigns/preview', 'crm_analyst', { segment: { rules: { field: 'kyc', op: 'eq', value: 'verified' } }, channel: 'email', template: tpl.key, starts_at: '2026-11-30', ends_at: '2026-11-24' });
  assert.equal(r.status, 422); assert.ok((r.body as { fields: Record<string, string> }).fields.schedule);
  r = await call('POST', '/campaigns/preview', 'support', { segment: { rules: { field: 'kyc', op: 'eq', value: 'verified' } }, channel: 'email', template: tpl.key });
  assert.equal(r.status, 403);
});

test('Simular el borrador del lienzo: camino seguido, explicación de cada paso, sin efectos y bloque que impide publicar', async () => {
  const { app, call } = world();
  const p = app.ingestor.all(T).find((x) => x.kyc?.value === 'verified')!;
  // una plantilla cuyas variables aporta el disparador (las demás bloquean la publicación, como se prueba abajo)
  const mk = (key: string) => ({ id: 'jx_borrador', name: 'Borrador', purpose: 'marketing', control_group_pct: 10, trigger: { event_type: 'player.verified' }, entry: 'x', nodes: [{ id: 'm', type: 'message', channel: 'inapp', template: key, next: 'x' }, { id: 'x', type: 'exit' }] });
  let tpl = app.channels.templates(T)[0];
  for (const t of app.channels.templates(T)) { const rr = await call('POST', '/journeys/review', 'crm_analyst', mk(t.key)); if ((rr.body as { valid: boolean }).valid) { tpl = t; break; } }
  const def = { id: 'jx_borrador', name: 'Borrador', purpose: 'marketing', control_group_pct: 10, trigger: { event_type: 'player.verified' }, entry: 'c1', nodes: [
    { id: 'c1', type: 'condition', rule: { field: 'kyc', op: 'eq', value: 'verified' }, on_true: 'w1', on_false: 'x' },
    { id: 'w1', type: 'wait', duration_ms: 2 * 86_400_000, next: 'm1' },
    { id: 'm1', type: 'message', channel: 'inapp', template: tpl.key, next: 'x' },
    { id: 'x', type: 'exit' }] };
  const auditBefore = app.audit.list(T).length;
  let r = await call('POST', '/journeys/simulate-draft', 'crm_analyst', { definition: def, player_id: p.player_id });
  assert.equal(r.status, 200);
  const b = r.body as any;
  assert.deepEqual(b.path.slice(0, 3), ['c1', 'w1', 'm1'], 'toma la rama «sí» porque el jugador está verificado');
  assert.match(b.trace.find((t: any) => t.node === 'c1' && t.type === 'condition').explain, /rama «sí»/);
  assert.match(b.trace.find((t: any) => t.node === 'w1').explain, /2 días/);
  assert.match(b.trace.find((t: any) => t.node === 'm1').explain, /Cola de fallas|No se enviaría/);
  assert.equal(b.publishable, true);
  assert.equal(app.audit.list(T).length, auditBefore, 'la simulación no escribe en la auditoría');
  assert.equal(app.registry.list(T).some((j) => j.id === 'jx_borrador'), false, 'no guarda el borrador');
  // plantilla inexistente: se señala el bloque exacto
  const bad = { ...def, nodes: def.nodes.map((n) => n.id === 'm1' ? { ...n, template: 'no_existe' } : n) };
  r = await call('POST', '/journeys/simulate-draft', 'crm_analyst', { definition: bad, player_id: p.player_id });
  assert.equal((r.body as any).publishable, false);
  assert.ok((r.body as any).blocking.some((i: any) => i.node === 'm1'));
  // rama colgante: bloqueado sin simular
  r = await call('POST', '/journeys/simulate-draft', 'crm_analyst', { definition: { ...def, nodes: def.nodes.filter((n) => n.id !== 'x') }, player_id: p.player_id });
  assert.equal((r.body as any).status, 'blocked');
  r = await call('POST', '/journeys/simulate-draft', 'support', { definition: def, player_id: p.player_id });
  assert.equal(r.status, 403);
});
