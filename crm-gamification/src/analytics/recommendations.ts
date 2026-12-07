/**
 * «Siguiente acción recomendada» por reporte.
 *
 * Cada recomendación tiene cinco partes: hallazgo (qué cambió, cuánto y frente a qué), acción (paso concreto,
 * quién y desde qué pantalla), fundamento (datos y limitaciones), acceso directo (con el contexto precargado) y
 * medición (qué indicador revisar, cuándo y cómo volver). Funciones puras: reciben los datos del reporte que el
 * usuario ya puede ver y devuelven recomendaciones; el router filtra el acceso directo según los permisos.
 *
 * Reglas que no se negocian:
 *  - No se atribuye una causa que los datos no distinguen: el texto dice «revisar», no «la causa es».
 *  - Con datos insuficientes, la siguiente acción es verificar la fuente o ampliar el período.
 *  - Nunca se recomienda estimular el juego a jugadores con señales de pérdida o restricción de juego responsable.
 */

export type RecContext = { days: number; brand: string | null; segment: unknown | null; filters: Record<string, string> };
export type RecCta =
  | { kind: 'open'; label: string; tab: string; context: Record<string, unknown> }
  | { kind: 'followup'; label: string; tab: 'actions'; context: Record<string, unknown>; draft: { title: string; owner_role: string; severity: 'high' | 'medium' | 'low'; due_days: number } }
  | { kind: 'action_from'; label: string; tab: 'actions'; context: Record<string, unknown>; source: { type: 'kpi_alert' | 'opportunity'; ref: string } }
  | { kind: 'campaign'; label: string; tab: 'builder'; context: Record<string, unknown> };
export type Recommendation = {
  id: string;
  report: string;
  status: 'ok' | 'insufficient_data';
  finding: { text: string; change: string | null; reference: string };
  action: { text: string; who: string[]; where: { tab: string; label: string } };
  basis: { data: string[]; limitations: string[] };
  cta: RecCta;
  measure: { kpi: string; horizon_days: number; how: string };
};
/** Permiso que exige cada destino del acceso directo (se valida en el servidor). */
export const CTA_PERMISSION: Record<RecCta['kind'], string | ((tab: string) => string)> = {
  open: (tab) => TAB_PERMISSION[tab] ?? 'executive.read',
  followup: 'actions.manage',
  action_from: 'actions.manage',
  campaign: 'journeys.draft',
};
export const TAB_PERMISSION: Record<string, string> = {
  tower: 'executive.read', kpis: 'executive.read', actions: 'actions.read', analytics: 'analytics.read', gamification: 'gamification.read', failures: 'failures.read',
  builder: 'journeys.simulate', segments: 'segments.preview', profile: 'players.read', integrations: 'integration.read', challenges: 'gamification.read',
};
const ROLE_L: Record<string, string> = { crm_analyst: 'CRM / Marketing', approver: 'Aprobador', tenant_admin: 'Administración', rg_officer: 'Juego responsable', support: 'Soporte', auditor: 'Auditoría' };
export const roleLabel = (r: string) => ROLE_L[r] ?? r;

/** puntos porcentuales con signo: −23 pp */
const pp = (x: number) => `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(Math.round(x * 100)).toLocaleString('es-CO')} pp`;
const pct = (x: number, d = 0) => `${(x * 100).toLocaleString('es-CO', { maximumFractionDigits: d, minimumFractionDigits: d })} %`;
const int = (n: number) => Math.round(n).toLocaleString('es-CO');
const ctxOf = (c: RecContext, extra: Record<string, unknown> = {}) => ({ days: c.days, brand: c.brand, segment: c.segment, filters: c.filters, ...extra });
const verify = (report: string, c: RecContext, what: string, data: string[], limitations: string[]): Recommendation => ({
  id: `${report}:insufficient`, report, status: 'insufficient_data',
  finding: { text: `Los datos de ${what} no alcanzan para recomendar una acción comercial.`, change: null, reference: `${c.days} días` },
  action: { text: c.days < 90 ? `Ampliar el período a ${Math.min(180, c.days * 2)} días o verificar la fuente antes de decidir.` : 'Verificar la fuente de datos con operaciones antes de decidir.', who: ['crm_analyst', 'tenant_admin'], where: { tab: 'actions', label: 'Centro de acciones' } },
  basis: { data, limitations },
  cta: { kind: 'followup', label: 'Crear seguimiento para verificar la fuente', tab: 'actions', context: ctxOf(c, { report }), draft: { title: `Verificar la fuente de ${what}`, owner_role: 'tenant_admin', severity: 'low', due_days: 7 } },
  measure: { kpi: 'Muestra disponible', horizon_days: 7, how: 'Vuelve a este reporte con el mismo período y filtros.' },
});

// ——— Control Tower (resumen ejecutivo): la oportunidad de mayor prioridad ———
type Opp = { id: string; priority: 'P1' | 'P2' | 'P3'; problem: string; evidence: (string | null)[]; recommended_action: string; owner: string; success_kpi: string; impact: { text: string; assumption: string | null }; confidence: string; category: string };
export function recTower(c: RecContext, d: { opportunities: Opp[]; blocked_kpis: string[] }): Recommendation[] {
  const o = d.opportunities[0];
  if (!o) return [verify('tower', c, 'el resumen ejecutivo', [`${d.blocked_kpis.length} KPI sin fuente`], ['Sin alertas ni oportunidades activas en el período.'])];
  return [{
    id: `tower:${o.id}`, report: 'tower', status: 'ok',
    finding: { text: o.problem, change: o.evidence.filter(Boolean)[0] ?? null, reference: `${c.days} días frente a los ${c.days} anteriores` },
    action: { text: o.recommended_action, who: o.category === 'compliance' ? ['rg_officer'] : ['crm_analyst', 'tenant_admin'], where: { tab: 'actions', label: 'Centro de acciones' } },
    basis: { data: o.evidence.filter((x): x is string => !!x), limitations: [o.impact.assumption ? `Supuesto: ${o.impact.assumption}` : 'Impacto sin estimar.', `Confianza ${o.confidence === 'high' ? 'alta' : o.confidence === 'medium' ? 'media' : 'baja'}.`] },
    cta: { kind: 'action_from', label: 'Convertir en acción', tab: 'actions', context: ctxOf(c, { report: 'tower', opportunity: o.id }), source: { type: 'opportunity', ref: o.id } },
    measure: { kpi: o.success_kpi, horizon_days: o.priority === 'P1' ? 7 : 14, how: 'Al resolver la acción se guarda el KPI antes y después; vuelve desde la acción a esta recomendación.' },
  }];
}

// ——— Diccionario de KPI: el indicador medido más lejos de su objetivo o con peor variación ———
type Kpi = { id: string; name: string; status: string; current: number | null; previous: number | null; variance: number | null; favorable: boolean | null; on_target: boolean | null; target: number | null; unit: string; drilldown: string; action: string; owner: string; sample: number | null; blocked_reason?: string };
export function recKpis(c: RecContext, d: { kpis: Kpi[] }): Recommendation[] {
  const measured = d.kpis.filter((k) => k.status === 'measured' && k.variance !== null);
  const bad = measured.filter((k) => k.favorable === false || k.on_target === false).sort((a, b) => Math.abs(b.variance!) - Math.abs(a.variance!));
  const blocked = d.kpis.filter((k) => k.status === 'blocked');
  if (!bad.length) {
    if (!measured.length) return [verify('kpis', c, 'los KPI', [`${blocked.length} KPI bloqueados`], ['Ningún KPI tiene muestra suficiente en el período.'])];
    return [{
      id: 'kpis:sources', report: 'kpis', status: 'ok',
      finding: { text: `Los ${measured.length} KPI medidos están dentro del objetivo o mejoran; ${blocked.length} siguen sin fuente.`, change: null, reference: `${c.days} días frente a los ${c.days} anteriores` },
      action: { text: 'Conseguir la fuente de los KPI bloqueados para completar el tablero.', who: ['tenant_admin'], where: { tab: 'kpis', label: 'Diccionario de KPI' } },
      basis: { data: blocked.map((k) => `${k.name}: ${k.blocked_reason ?? 'sin fuente'}`), limitations: ['Un KPI bloqueado no muestra valor; no se toma como cero.'] },
      cta: { kind: 'followup', label: 'Crear seguimiento para las fuentes', tab: 'actions', context: ctxOf(c, { report: 'kpis' }), draft: { title: `Fuente para ${blocked.map((k) => k.name).join(', ') || 'KPI'}`, owner_role: 'tenant_admin', severity: 'low', due_days: 14 } },
      measure: { kpi: 'KPI con fuente', horizon_days: 14, how: 'Vuelve al diccionario: el estado pasa de «bloqueado» a «medido».' },
    }];
  }
  const k = bad[0];
  return [{
    id: `kpis:${k.id}`, report: 'kpis', status: 'ok',
    finding: { text: `${k.name} ${k.variance! < 0 ? 'bajó' : 'subió'} ${pct(Math.abs(k.variance!), 1)}${k.on_target === false ? ' y está fuera del objetivo' : ''}.`, change: pct(k.variance!, 1), reference: `periodo anterior de ${c.days} días` },
    action: { text: k.action, who: [k.owner], where: { tab: k.drilldown, label: k.drilldown } },
    basis: { data: [`Actual ${k.current} · anterior ${k.previous}${k.target !== null ? ` · objetivo ${k.target}` : ''}`, k.sample !== null ? `Muestra ${int(k.sample)}` : 'Muestra no informada'], limitations: ['La variación no explica la causa: revisa el detalle antes de cambiar la campaña.'] },
    cta: { kind: 'open', label: 'Abrir el detalle', tab: k.drilldown, context: ctxOf(c, { report: 'kpis', kpi: k.id }) },
    measure: { kpi: k.name, horizon_days: 7, how: 'Vuelve al diccionario con el mismo período: la variación debería acercarse a cero.' },
  }];
}

// ——— Gamificación: embudo de misiones (participan → completan) ———
type Mission = { id: string; name: string; status: string; participants: number; completions: number; completion_rate: number | null; target: number; kind: string };
export const MIN_MISSION_SAMPLE = 30;
export function recMissions(c: RecContext, d: { missions: Mission[] }): Recommendation[] {
  const act = d.missions.filter((m) => m.status === 'active');
  const enough = act.filter((m) => m.participants >= MIN_MISSION_SAMPLE);
  if (!enough.length) return [verify('gamification', c, 'las misiones', act.map((m) => `${m.name}: ${int(m.participants)} participan`), [`Hace falta al menos ${MIN_MISSION_SAMPLE} participantes por misión para comparar.`])];
  const avg = enough.reduce((s, m) => s + m.completions, 0) / Math.max(1, enough.reduce((s, m) => s + m.participants, 0));
  const worst = [...enough].sort((a, b) => (a.completions / a.participants) - (b.completions / b.participants))[0];
  const rate = worst.completions / worst.participants;
  const drop = worst.participants - worst.completions;
  return [{
    id: `gamification:${worst.id}`, report: 'gamification', status: 'ok',
    finding: { text: `La mayor caída del embudo está en «${worst.name}»: ${int(drop)} de ${int(worst.participants)} participantes no la completan (${pct(rate, 0)} completa).`, change: `${pp(rate - avg)} frente al promedio`, reference: `promedio de las misiones activas: ${pct(avg, 0)}` },
    action: { text: `Revisar la entrega y la meta de «${worst.name}» (${worst.kind === 'streak' ? `${worst.target} días seguidos` : `meta ${int(worst.target)}`}).`, who: ['crm_analyst'], where: { tab: 'gamification', label: 'Gamificación › Misiones' } },
    basis: { data: enough.map((m) => `${m.name}: ${int(m.completions)}/${int(m.participants)}`), limitations: ['Los datos no distinguen si la caída viene de la dificultad de la meta, de la comunicación o de la entrega: revisa antes de cambiarla.', 'Nunca se compensa con incentivos a jugadores con restricción de juego responsable: ya están excluidos de las misiones.'] },
    cta: { kind: 'open', label: 'Abrir la misión', tab: 'gamification', context: ctxOf(c, { report: 'gamification', mission: worst.id }) },
    measure: { kpi: `Tasa de completado de «${worst.name}»`, horizon_days: 7, how: 'Vuelve a Gamificación con el mismo período; compara con el promedio.' },
  }];
}

// ——— Cola de fallas: la clase y el canal con más fallas ———
type Failure = { journey_id: string; channel: string; class: string; reason_text: string; node_id: string };
export function recFailures(c: RecContext, d: { total: number; by_class: Record<string, number>; by_channel: Record<string, number>; items: Failure[] }): Recommendation[] {
  if (!d.total) return [{
    id: 'failures:none', report: 'failures', status: 'ok', finding: { text: 'No hay fallas de entrega abiertas.', change: null, reference: 'estado actual de la cola' },
    action: { text: 'Nada que reprocesar. Revisa de nuevo después del próximo envío.', who: ['crm_analyst', 'support'], where: { tab: 'failures', label: 'Cola de fallas' } },
    basis: { data: ['0 fallas abiertas'], limitations: [] },
    cta: { kind: 'open', label: 'Ver la cola', tab: 'failures', context: ctxOf(c, { report: 'failures' }) },
    measure: { kpi: 'Fallas abiertas', horizon_days: 1, how: 'Vuelve a la cola de fallas.' },
  }];
  const top = (o: Record<string, number>) => Object.entries(o).sort((a, b) => b[1] - a[1])[0];
  const [cls, nCls] = top(d.by_class); const [ch, nCh] = top(d.by_channel);
  const sample = d.items.find((x) => x.class === cls && x.channel === ch) ?? d.items[0];
  const correction = cls === 'requiere_correccion';
  return [{
    id: `failures:${cls}:${ch}`, report: 'failures', status: 'ok',
    finding: { text: `${int(nCh)} de ${int(d.total)} fallas son de ${ch}; ${int(nCls)} ${correction ? 'requieren corrección (reprocesar no las resuelve)' : cls === 'transitoria' ? 'son transitorias' : 'tienen resultado incierto'}.`, change: null, reference: 'cola abierta en este momento' },
    action: correction ? { text: `Revisar el canal ${ch} en el paso «${sample.node_id}» del recorrido ${sample.journey_id}: ${sample.reason_text}`, who: ['crm_analyst'], where: { tab: 'builder', label: 'Constructor' } }
      : { text: cls === 'transitoria' ? 'Reprocesar las fallas transitorias una por una con motivo.' : 'Conciliar las inciertas antes de reenviar.', who: ['crm_analyst', 'support'], where: { tab: 'failures', label: 'Cola de fallas' } },
    basis: { data: Object.entries(d.by_class).map(([k, n]) => `${k}: ${int(n)}`), limitations: ['Una falla por falta de contacto no se corrige reprocesando.'] },
    cta: correction ? { kind: 'followup', label: 'Crear seguimiento para operaciones', tab: 'actions', context: ctxOf(c, { report: 'failures', journey_id: sample.journey_id, node_id: sample.node_id, channel: ch }), draft: { title: `Corregir ${ch} en ${sample.journey_id} › ${sample.node_id}`, owner_role: 'crm_analyst', severity: 'medium', due_days: 3 } }
      : { kind: 'open', label: 'Abrir la cola filtrada', tab: 'failures', context: ctxOf(c, { report: 'failures', channel: ch, class: cls }) },
    measure: { kpi: `Fallas de ${ch}`, horizon_days: 3, how: 'Vuelve a la cola de fallas: deberían bajar tras el próximo envío.' },
  }];
}

// ——— Analítica: impacto de recorridos y entrega por canal ———
type JImpact = { id?: string; journey_id?: string; name: string; treatment: { n: number }; control: { n: number }; lift: { ngr_per_player_minor: number | null; ngr_ci95_minor: [number, number] | null; note?: string | null } };
type Chan = { channel: string; accepted: number; failed: number; suppressed: number };
export function recAnalytics(c: RecContext, d: { journeys: JImpact[]; channels: Chan[] }): Recommendation[] {
  const measured = d.journeys.filter((j) => j.lift.ngr_ci95_minor);
  const neg = measured.find((j) => j.lift.ngr_ci95_minor![1] < 0);
  const pos = measured.find((j) => j.lift.ngr_ci95_minor![0] > 0);
  const out: Recommendation[] = [];
  const jid = (j: JImpact) => j.journey_id ?? j.id ?? j.name;
  if (neg) out.push({
    id: `analytics:neg:${jid(neg)}`, report: 'analytics', status: 'ok',
    finding: { text: `«${neg.name}» tiene un efecto negativo en el NGR por jugador frente a su grupo de control.`, change: `intervalo ${neg.lift.ngr_ci95_minor!.join(' a ')}`, reference: `grupo de control (${int(neg.control.n)} jugadores)` },
    action: { text: `Revisar «${neg.name}» en el Constructor antes de seguir enviándolo; pausarlo si no hay una explicación.`, who: ['crm_analyst', 'approver'], where: { tab: 'builder', label: 'Constructor' } },
    basis: { data: [`Tratados ${int(neg.treatment.n)} / control ${int(neg.control.n)}`], limitations: ['El intervalo es de 95 %: una parte de los efectos así se explica por azar.'] },
    cta: { kind: 'open', label: 'Abrir el recorrido', tab: 'builder', context: ctxOf(c, { report: 'analytics', journey_id: jid(neg) }) },
    measure: { kpi: 'NGR incremental por jugador', horizon_days: 14, how: 'Vuelve a Analítica con el mismo período.' },
  });
  const ch = d.channels.filter((x) => x.accepted + x.failed >= 20).map((x) => ({ ...x, rate: x.failed / (x.accepted + x.failed) })).sort((a, b) => b.rate - a.rate)[0];
  if (ch && ch.rate >= 0.05) out.push({
    id: `analytics:channel:${ch.channel}`, report: 'analytics', status: 'ok',
    finding: { text: `${ch.channel}: ${pct(ch.rate, 1)} de los envíos fallan (${int(ch.failed)} de ${int(ch.accepted + ch.failed)}).`, change: pct(ch.rate, 1), reference: 'umbral operativo del 5 %' },
    action: { text: `Revisar la entrega de ${ch.channel} en la cola de fallas y corregir los contactos o el canal del recorrido.`, who: ['crm_analyst', 'support'], where: { tab: 'failures', label: 'Cola de fallas' } },
    basis: { data: [`Aceptados ${int(ch.accepted)} · fallidos ${int(ch.failed)} · suprimidos ${int(ch.suppressed)}`], limitations: ['Las supresiones por consentimiento o frecuencia no son fallas y no deben reprocesarse.'] },
    cta: { kind: 'followup', label: 'Crear seguimiento para operaciones', tab: 'actions', context: ctxOf(c, { report: 'analytics', channel: ch.channel }), draft: { title: `Revisar la entrega de ${ch.channel}`, owner_role: 'support', severity: 'medium', due_days: 3 } },
    measure: { kpi: `Tasa de falla de ${ch.channel}`, horizon_days: 7, how: 'Vuelve a Analítica › Canales de entrega.' },
  });
  if (pos && !neg) out.push({
    id: `analytics:pos:${jid(pos)}`, report: 'analytics', status: 'ok',
    finding: { text: `«${pos.name}» mejora el NGR por jugador frente a su grupo de control.`, change: `intervalo ${pos.lift.ngr_ci95_minor!.join(' a ')}`, reference: `grupo de control (${int(pos.control.n)} jugadores)` },
    action: { text: 'Mantenerlo y probar una variante en un segmento parecido, con grupo de control.', who: ['crm_analyst'], where: { tab: 'segments', label: 'Segmentos' } },
    basis: { data: [`Tratados ${int(pos.treatment.n)} / control ${int(pos.control.n)}`], limitations: ['Que funcione en este segmento no garantiza que funcione en otro: por eso se prueba con control.'] },
    cta: { kind: 'open', label: 'Elegir el segmento', tab: 'segments', context: ctxOf(c, { report: 'analytics', journey_id: jid(pos) }) },
    measure: { kpi: 'NGR incremental por jugador', horizon_days: 14, how: 'Vuelve a Analítica con el mismo período.' },
  });
  return out.length ? out : [verify('analytics', c, 'impacto de recorridos', d.journeys.map((j) => `${j.name}: ${j.lift.note ?? 'sin intervalo'}`), ['Ningún recorrido tiene un intervalo que excluya el cero o grupo de control suficiente.'])];
}

// ——— Segmentos: tras la vista previa ———
export const MIN_CAMPAIGN_AUDIENCE = 50;
export function recSegment(c: RecContext, d: { size: number; excluded: number; reasons?: Record<string, number> }): Recommendation[] {
  if (d.size < MIN_CAMPAIGN_AUDIENCE) return [{
    id: 'segments:small', report: 'segments', status: 'insufficient_data',
    finding: { text: `El segmento tiene ${int(d.size)} jugadores elegibles: menos de ${MIN_CAMPAIGN_AUDIENCE}.`, change: null, reference: `mínimo para medir con grupo de control` },
    action: { text: 'Ampliar las condiciones del segmento antes de crear una campaña.', who: ['crm_analyst'], where: { tab: 'segments', label: 'Segmentos' } },
    basis: { data: [`${int(d.size)} elegibles · ${int(d.excluded)} excluidos`], limitations: ['Con pocos jugadores el resultado no se distingue del azar.'] },
    cta: { kind: 'open', label: 'Seguir editando el segmento', tab: 'segments', context: ctxOf(c, { report: 'segments' }) },
    measure: { kpi: 'Tamaño del segmento', horizon_days: 1, how: 'Vuelve a la vista previa.' },
  }];
  return [{
    id: 'segments:campaign', report: 'segments', status: 'ok',
    finding: { text: `${int(d.size)} jugadores elegibles; ${int(d.excluded)} quedan fuera por exclusiones, consentimiento o juego responsable.`, change: null, reference: 'definición actual del segmento' },
    action: { text: 'Crear una campaña para este segmento, con grupo de control.', who: ['crm_analyst'], where: { tab: 'builder', label: 'Constructor › Campaña' } },
    basis: { data: Object.entries(d.reasons ?? {}).map(([k, n]) => `${k}: ${int(n)}`), limitations: ['La audiencia se recalcula al activar: puede cambiar si cambian el consentimiento o las restricciones.'] },
    cta: { kind: 'campaign', label: 'Crear campaña con este segmento', tab: 'builder', context: ctxOf(c, { report: 'segments' }) },
    measure: { kpi: 'Conversión frente a control', horizon_days: 14, how: 'Vuelve a Analítica › Tratamiento vs. control.' },
  }];
}
