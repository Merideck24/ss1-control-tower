/**
 * «Siguiente acción recomendada» por tipo de reporte. Cada recomendación trae:
 *   1. hallazgo: qué cambió, cuánto y respecto de qué referencia;
 *   2. acción: un paso concreto, quién puede hacerlo y desde qué pantalla;
 *   3. fundamento: datos que la respaldan y limitaciones (nunca atribuye una causa que los datos no distinguen);
 *   4. acceso directo: pantalla de destino con el contexto (período, segmento, juego, paso…);
 *   5. medición: qué indicador revisar, en qué plazo y cómo volver a esta recomendación.
 * Sin datos suficientes, la acción es ampliar el período o verificar la fuente.
 */
import type { PeriodRow, RankRow } from './bi.ts';

export type NextAction = {
  report: string; sufficient: boolean;
  finding: { what: string; change_pct: number | null; value?: number; reference: string };
  action: { label: string; who: string[]; screen: string };
  basis: { data: string; limitations: string[] };
  link: { kind: 'detail' | 'draft' | 'followup'; tab: string; label: string; ctx: Record<string, string> };
  followup?: { title: string; owner: string; due_days: number };
  measure: { kpi: string; horizon_days: number; how_to_return: string };
};
const NO_CAUSE = 'La caída coincide en el tiempo con este período: los datos no permiten afirmar la causa.';
const insufficient = (report: string, why: string, ctx: Record<string, string>, tab: string): NextAction => ({
  report, sufficient: false,
  finding: { what: 'Datos insuficientes para comparar', change_pct: null, reference: why },
  action: { label: 'Ampliar el período o verificar la fuente de datos antes de decidir', who: ['crm_analyst', 'tenant_admin'], screen: 'Business Intelligence' },
  basis: { data: why, limitations: ['Con poca muestra, una variación puede ser ruido.'] },
  link: { kind: 'detail', tab, label: 'Ampliar a 90 días', ctx: { ...ctx, days: '90' } },
  measure: { kpi: 'muestra del período', horizon_days: 7, how_to_return: 'Vuelve a este reporte con el período ampliado.' },
});

/** Reporte por período: compara la mitad reciente con la anterior (misma duración) y elige la mayor variación negativa. */
export function nextForPeriods(rows: PeriodRow[], ctx: { days: number; granularity: string; brand?: string }): NextAction {
  const c = { days: String(ctx.days), granularity: ctx.granularity, ...(ctx.brand ? { brand: ctx.brand } : {}) };
  if (rows.length < 2) return insufficient('bi_period', `Solo hay ${rows.length} período(s) con datos en los últimos ${ctx.days} días.`, c, 'bi');
  const half = Math.floor(rows.length / 2); const prev = rows.slice(0, half), cur = rows.slice(rows.length - half);
  const sum = (xs: PeriodRow[], k: keyof PeriodRow) => xs.reduce((s, r) => s + (Number(r[k]) || 0), 0);
  const avg = (xs: PeriodRow[], k: keyof PeriodRow) => sum(xs, k) / Math.max(1, xs.length);
  if (avg(cur, 'active_players') < 20 && avg(prev, 'active_players') < 20) return insufficient('bi_period', 'Menos de 20 jugadores activos por período en promedio.', c, 'bi');
  const METRICS: [keyof PeriodRow, string, NextAction['action'] & { tab: string; tlabel: string; kpi: string; tctx: Record<string, string> }][] = [
    ['active_players', 'Jugadores activos', { label: 'Revisar a los jugadores «En riesgo» e «Inactivos» y preparar un reto de regreso sin depósito', who: ['crm_analyst'], screen: 'Control Tower · Ruta del jugador', tab: 'tower', tlabel: 'Abrir la ruta del jugador', kpi: 'jugadores activos', tctx: { etapa: 'en_riesgo' } }],
    ['ftd', 'Primeros depósitos (FTD)', { label: 'Revisar las campañas de adquisición del período y su costo por FTD', who: ['crm_analyst', 'tenant_admin'], screen: 'Analítica', tab: 'analytics', tlabel: 'Abrir Analítica con el período', kpi: 'FTD y costo por FTD', tctx: {} }],
    ['ngr', 'NGR', { label: 'Revisar el costo de bonos y el GGR del período antes de cambiar campañas', who: ['crm_analyst', 'tenant_admin'], screen: 'Business Intelligence', tab: 'bi', tlabel: 'Ver el detalle por período', kpi: 'NGR y costo de bonos', tctx: {} }],
    ['registrations', 'Registros', { label: 'Revisar la adquisición por canal y campaña', who: ['crm_analyst'], screen: 'Analítica', tab: 'analytics', tlabel: 'Abrir Analítica con el período', kpi: 'registros por canal', tctx: {} }],
  ];
  const deltas = METRICS.map(([k, name, a]) => { const p = avg(prev, k), q = avg(cur, k); return { k, name, a, p, q, ch: p ? (q - p) / Math.abs(p) : null }; }).filter((d) => d.ch !== null);
  const worst = deltas.sort((x, y) => (x.ch as number) - (y.ch as number))[0];
  const bonusUp = avg(prev, 'bonus_cost') ? (avg(cur, 'bonus_cost') - avg(prev, 'bonus_cost')) / avg(prev, 'bonus_cost') : 0;
  if (!worst || (worst.ch as number) > -0.05) {
    return { report: 'bi_period', sufficient: true, finding: { what: 'Sin caídas relevantes', change_pct: worst?.ch ?? 0, reference: `${half} días recientes frente a los ${half} días anteriores` },
      action: { label: 'Mantener y revisar la próxima semana', who: ['crm_analyst'], screen: 'Business Intelligence' },
      basis: { data: 'Ningún indicador bajó más de 5 % frente al período anterior.', limitations: ['Datos sin conciliar con el reporte financiero de SS1.'] },
      link: { kind: 'detail', tab: 'bi', label: 'Ver el detalle por período', ctx: c }, measure: { kpi: 'jugadores activos y NGR', horizon_days: 7, how_to_return: 'Business Intelligence con el mismo período.' } };
  }
  const lims = [NO_CAUSE, 'Datos sin conciliar con el reporte financiero de SS1.'];
  if (worst.k === 'ngr' && bonusUp > 0.2) lims.push(`El costo de bonos subió ${Math.round(bonusUp * 100)} % en el mismo período.`);
  return {
    report: 'bi_period', sufficient: true,
    finding: { what: `${worst.name}: ${worst.ch! < 0 ? 'bajó' : 'subió'} ${Math.abs(Math.round(worst.ch! * 100))} %`, change_pct: +worst.ch!.toFixed(3), value: Math.round(worst.q), reference: `promedio de los ${half} días recientes frente a los ${half} días anteriores (${Math.round(worst.p)} → ${Math.round(worst.q)})` },
    action: { label: worst.a.label, who: worst.a.who, screen: worst.a.screen },
    basis: { data: `Reporte ${ctx.granularity === 'day' ? 'diario' : ctx.granularity} de los últimos ${ctx.days} días, ${rows.length} períodos.`, limitations: lims },
    link: { kind: 'detail', tab: worst.a.tab, label: worst.a.tlabel, ctx: { ...c, ...worst.a.tctx } },
    followup: { title: `Revisar la caída de ${worst.name.toLowerCase()} (${Math.round(worst.ch! * 100)} %)`, owner: 'crm', due_days: 3 },
    measure: { kpi: worst.a.kpi, horizon_days: 7, how_to_return: 'El seguimiento guarda este reporte como origen: desde él vuelves con el mismo período.' },
  };
}

/** Ranking: el primer elemento «potencial» (o «emergente») sugiere preparar una campaña; si no, verificar o ampliar. */
export function nextForRanking(r: { dimension: string; rows: RankRow[] }, ctx: { days: number; brand?: string }): NextAction {
  const c = { days: String(ctx.days), dimension: r.dimension, ...(ctx.brand ? { brand: ctx.brand } : {}) };
  const ok = r.rows.filter((x) => x.enough_sample && !x.atypical);
  if (!ok.length) return insufficient('bi_ranking', r.rows.length ? 'Ningún elemento alcanza la muestra mínima sin ser atípico.' : 'No hay apuestas con este dato en el período.', c, 'bi');
  const pick = ok.find((x) => x.tags.includes('potencial')) ?? ok.find((x) => x.tags.includes('emergente'));
  if (!pick) return { report: 'bi_ranking', sufficient: true, finding: { what: 'Sin elementos con potencial poco visible ni emergentes', change_pct: null, reference: 'reglas del ranking (retención en el cuartil superior con baja participación; crecimiento > 50 %)' },
    action: { label: 'Revisar el ranking la próxima semana', who: ['crm_analyst'], screen: 'Business Intelligence' }, basis: { data: `${ok.length} elementos con muestra suficiente.`, limitations: ['Rankings sobre datos sin conciliar.'] },
    link: { kind: 'detail', tab: 'bi', label: 'Ver el ranking', ctx: c }, measure: { kpi: 'retención por elemento', horizon_days: 7, how_to_return: 'Business Intelligence con el mismo período y dimensión.' } };
  const tag = pick.tags.includes('potencial') ? 'potencial' : 'emergente';
  const key = r.dimension === 'game' ? 'juego' : r.dimension === 'provider' ? 'proveedor' : r.dimension === 'category' ? 'categoria' : 'site';
  return {
    report: 'bi_ranking', sufficient: true,
    finding: { what: `«${pick.key}» aparece como ${tag}: retención ${pick.retention_pct === null ? '—' : Math.round(pick.retention_pct * 100) + ' %'} con ${Math.round(pick.share_players * 100)} % de los jugadores`, change_pct: pick.growth_pct, reference: tag === 'potencial' ? 'cuartil superior de retención y participación por debajo de la mediana' : 'crecimiento de jugadores contra el período anterior' },
    action: { label: `Preparar una campaña informativa para dar visibilidad a «${pick.key}» (sin incentivo de apuesta)`, who: ['crm_analyst'], screen: 'Campañas · campaña guiada' },
    basis: { data: `${pick.players} jugadores y ${pick.bets} apuestas en ${ctx.days} días.`, limitations: ['Una retención alta en pocos jugadores puede reflejar un grupo particular, no el juego.', 'Rankings sobre datos sin conciliar.'] },
    link: { kind: 'draft', tab: 'campaigns', label: 'Preparar el borrador de campaña', ctx: { ...c, [key]: pick.key, objetivo: 'visibility', nombre: `Visibilidad: ${pick.key}`, origen: 'report' } },
    measure: { kpi: `jugadores nuevos en «${pick.key}» contra grupo de control`, horizon_days: 14, how_to_return: 'La campaña guarda este ranking como origen.' },
  };
}

/** Embudo de un recorrido: la mayor caída entre pasos consecutivos; si hubo fallas de entrega, seguimiento para operaciones. */
export function nextForFunnel(f: { journey_id: string; name: string; steps: { node: string; label: string; reached: number; failed?: number; suppressed?: number }[] }, ctx: { days: number }): NextAction {
  const c = { days: String(ctx.days), recorrido: f.journey_id };
  if (!f.steps.length || f.steps[0].reached < 20) return insufficient('journey_funnel', `Solo ${f.steps[0]?.reached ?? 0} entradas al recorrido.`, c, 'builder');
  let worst = { i: -1, drop: 0 };
  for (let i = 1; i < f.steps.length; i++) { const a = f.steps[i - 1].reached, b = f.steps[i].reached; const d = a ? (a - b) / a : 0; if (d > worst.drop) worst = { i, drop: d }; }
  if (worst.i < 0) return { report: 'journey_funnel', sufficient: true, finding: { what: 'Sin caídas entre pasos', change_pct: 0, reference: 'paso anterior' }, action: { label: 'Mantener el recorrido', who: ['crm_analyst'], screen: 'Constructor' }, basis: { data: `${f.steps[0].reached} entradas.`, limitations: [] }, link: { kind: 'detail', tab: 'builder', label: 'Abrir el recorrido', ctx: c }, measure: { kpi: 'tasa de llegada al final', horizon_days: 7, how_to_return: 'Constructor · Seguimiento del recorrido.' } };
  const s = f.steps[worst.i], before = f.steps[worst.i - 1];
  const failed = s.failed ?? 0, supp = s.suppressed ?? 0;
  const lims = [NO_CAUSE];
  if (supp) lims.push(`${supp} supresiones por política (consentimiento, topes, horario o juego responsable): son protecciones, no fallas.`);
  return {
    report: 'journey_funnel', sufficient: true,
    finding: { what: `La mayor caída es en «${s.label}»: ${Math.round(worst.drop * 100)} % no avanza`, change_pct: -+worst.drop.toFixed(3), value: s.reached, reference: `paso anterior «${before.label}» (${before.reached} → ${s.reached})` },
    action: { label: failed ? `Revisar la entrega de «${s.label}»: ${failed} fallas de canal` : `Revisar el paso «${s.label}» en el constructor`, who: failed ? ['crm_analyst', 'tenant_admin'] : ['crm_analyst'], screen: 'Constructor · Seguimiento del recorrido' },
    basis: { data: `${f.steps[0].reached} entradas en ${ctx.days} días; ${failed} fallas y ${supp} supresiones en este paso.`, limitations: lims },
    link: { kind: 'detail', tab: 'builder', label: 'Abrir ese paso', ctx: { ...c, nodo: s.node } },
    ...(failed ? { followup: { title: `Revisar ${failed} fallas de entrega en «${s.label}» (${f.name})`, owner: 'operaciones', due_days: 1 } } : {}),
    measure: { kpi: `llegada a «${s.label}» y fallas de entrega`, horizon_days: 7, how_to_return: 'El seguimiento guarda el recorrido y el paso como origen.' },
  };
}

export type MissionStage = { key: 'assigned' | 'started' | 'completed' | 'rewarded'; label: string; count: number; failed?: number; suppressed?: number; pending?: number };
/**
 * Embudo de una misión: asignada (elegibles hoy, más quienes ya iniciaron) → iniciada en el período → completada →
 * recompensa confirmada. Recompensas fallidas o en duda son fallas de entrega; las supresiones por política son
 * protecciones (juego responsable, consentimiento) y no se cuentan como fallas.
 */
export function nextForMission(f: { mission_id: string; name: string; stages: MissionStage[] }, ctx: { days: number; audiencia?: string }): NextAction {
  const n = (x: number) => x.toLocaleString('es-CO');
  const c = { days: String(ctx.days), mision: f.mission_id, ...(ctx.audiencia ? { audiencia: ctx.audiencia } : {}) };
  const [assigned, started, completed, rewarded] = f.stages;
  if (assigned.count < 20 || started.count < 5) {
    const why = `${n(assigned.count)} asignados y ${n(started.count)} inicios en ${ctx.days} días.`;
    return { ...insufficient('mission_funnel', why, c, 'gamification'), action: { label: 'Ampliar el período o verificar la fuente de eventos de juego antes de decidir', who: ['crm_analyst', 'tenant_admin'], screen: 'Gamificación · Misiones' }, link: { kind: 'detail', tab: 'gamification', label: 'Ampliar a 90 días', ctx: { ...c, days: '90' } } };
  }
  const failed = (rewarded.failed ?? 0), supp = rewarded.suppressed ?? 0;
  const lims = [NO_CAUSE, 'La asignación se mide con los jugadores elegibles hoy (marca, vigencia, segmento, juego responsable y preferencias), más quienes ya iniciaron: no es un registro histórico de asignación.'];
  if (supp) lims.push(`${supp} recompensas suprimidas por política (juego responsable o consentimiento): son protecciones, no fallas.`);
  const drops = [1, 2, 3].map((i) => ({ i, a: f.stages[i - 1].count, b: f.stages[i].count, d: f.stages[i - 1].count ? (f.stages[i - 1].count - f.stages[i].count) / f.stages[i - 1].count : 0 }));
  const worst = drops.reduce((x, y) => (y.d > x.d ? y : x));
  const measure = (kpi: string) => ({ kpi, horizon_days: 7, how_to_return: 'Gamificación · Misiones: el embudo se abre con la misión, el período y el segmento de esta recomendación.' });
  // con fallas de entrega de recompensas, lo primero es operativo
  if (failed > 0) return {
    report: 'mission_funnel', sufficient: true,
    finding: { what: `${n(failed)} de ${n(completed.count)} recompensas de «${f.name}» no se entregaron`, change_pct: completed.count ? -+(failed / completed.count).toFixed(3) : null, value: failed, reference: `misiones completadas en ${ctx.days} días (${n(completed.count)})` },
    action: { label: `Revisar la entrega de la recompensa: ${failed} fallas o en duda`, who: ['tenant_admin', 'crm_analyst'], screen: 'Gamificación · Misiones' },
    basis: { data: `${n(completed.count)} completadas, ${n(rewarded.count)} recompensas confirmadas, ${n(failed)} fallidas o en duda${rewarded.pending ? ` y ${rewarded.pending} pendientes` : ''}.`, limitations: lims },
    link: { kind: 'detail', tab: 'gamification', label: 'Abrir la etapa de recompensa', ctx: { ...c, etapa: 'rewarded' } },
    followup: { title: `Revisar ${failed} recompensas no entregadas de la misión «${f.name}»`, owner: 'operaciones', due_days: 1 },
    measure: measure('recompensas confirmadas sobre completadas'),
  };
  if (worst.d <= 0) return { report: 'mission_funnel', sufficient: true, finding: { what: 'Sin caídas entre etapas', change_pct: 0, reference: 'etapa anterior' }, action: { label: 'Mantener la misión', who: ['crm_analyst'], screen: 'Gamificación · Misiones' }, basis: { data: `${n(assigned.count)} asignados.`, limitations: lims }, link: { kind: 'detail', tab: 'gamification', label: 'Abrir la misión', ctx: c }, measure: measure('inicios sobre asignados') };
  const step = [null, { etapa: 'started', what: 'entre la asignación y el inicio', action: 'Revisar la entrega de la misión: dónde y cuándo la ve el jugador', kpi: 'inicios sobre asignados' },
    { etapa: 'completed', what: 'entre el inicio y la finalización', action: 'Revisar si la meta y el plazo de la misión son alcanzables (sin aumentar la presión para jugar)', kpi: 'completadas sobre iniciadas' },
    { etapa: 'rewarded', what: 'entre la finalización y la recompensa', action: 'Revisar la configuración y el presupuesto de la recompensa', kpi: 'recompensas confirmadas sobre completadas' }][worst.i]!;
  return {
    report: 'mission_funnel', sufficient: true,
    finding: { what: `La mayor caída de «${f.name}» está ${step.what}: ${Math.round(worst.d * 100)} % no avanza`, change_pct: -+worst.d.toFixed(3), value: worst.b, reference: `etapa anterior (${n(worst.a)} → ${n(worst.b)})` },
    action: { label: step.action, who: ['crm_analyst'], screen: 'Gamificación · Misiones' },
    basis: { data: `${n(assigned.count)} asignados, ${n(started.count)} iniciaron, ${n(completed.count)} completaron y ${n(rewarded.count)} recompensas confirmadas en ${ctx.days} días.`, limitations: lims },
    link: { kind: 'detail', tab: 'gamification', label: 'Abrir esa etapa de la misión', ctx: { ...c, etapa: step.etapa } },
    measure: measure(step.kpi),
  };
}
