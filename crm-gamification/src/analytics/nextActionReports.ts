/**
 * «Siguiente acción recomendada» para los reportes de Analítica y de operación que no la tenían: impacto de
 * recorridos, calidad de fuentes, tratamiento vs. control, experimentos, abuso de bonos y cola de fallas.
 * Mismo contrato que `nextAction.ts`: hallazgo con referencia, acción con rol y pantalla, fundamento con
 * limitaciones, acceso directo con contexto, medición y, si aplica, un seguimiento propuesto. Sin datos suficientes,
 * la acción es ampliar el período o verificar la fuente. Nunca atribuye una causa que los datos no distinguen.
 */
import type { NextAction } from './nextAction.ts';
import type { JourneyImpact } from './journeyImpact.ts';
import type { SourceQuality } from './affiliates.ts';
import type { VariantStats } from '../experiments/bandit.ts';

const n = (x: number) => x.toLocaleString('es-CO');
const pctS = (x: number) => `${Math.round(x * 100)} %`;
const COP = (minor: number) => `$${Math.round(minor / 100).toLocaleString('es-CO')}`;
const thin = (report: string, why: string, tab: string, ctx: Record<string, string>, label = 'Ampliar el período o verificar la fuente de datos antes de decidir'): NextAction => ({
  report, sufficient: false,
  finding: { what: 'Datos insuficientes para recomendar un cambio', change_pct: null, reference: why },
  action: { label, who: ['crm_analyst', 'tenant_admin'], screen: 'Analítica' },
  basis: { data: why, limitations: ['Con poca muestra, una diferencia puede ser ruido.'] },
  link: { kind: 'detail', tab, label: 'Abrir el reporte', ctx },
  measure: { kpi: 'tamaño de la muestra', horizon_days: 7, how_to_return: 'Vuelve a este reporte cuando haya más datos.' },
});

/** Impacto de recorridos frente a su grupo de control (NGR por jugador, intervalo del 95 %). */
export function nextForJourneyImpact(r: { window_days: number; journeys: JourneyImpact[]; names: Record<string, string> }): NextAction {
  const name = (id: string) => r.names[id] ?? id;
  const ok = r.journeys.filter((j) => j.lift.reliable && j.lift.ngr_ci95_minor);
  if (!ok.length) return thin('journey_impact', `${n(r.journeys.length)} recorridos de marketing; ninguno con resultado fiable frente a su control en la ventana de ${r.window_days} días.`, 'analytics', { reporte: 'journey_impact' }, 'Esperar a que maduren más entradas o verificar que los recorridos tengan grupo de control');
  const lims = ['El intervalo del 95 % compara con el grupo de control del mismo recorrido; no explica por qué cambia el resultado.', 'Solo cuentan entradas con la ventana cumplida.'];
  const neg = ok.filter((j) => j.lift.ngr_ci95_minor![1] < 0).sort((a, b) => a.lift.ngr_ci95_minor![1] - b.lift.ngr_ci95_minor![1])[0];
  const measure = { kpi: 'NGR incremental por jugador frente al control', horizon_days: r.window_days, how_to_return: 'Analítica · Ranking de recorridos por impacto.' };
  if (neg) return {
    report: 'journey_impact', sufficient: true,
    finding: { what: `«${name(neg.journey_id)}» reduce el NGR por jugador frente a su control`, change_pct: null, value: neg.lift.ngr_per_player_minor ?? undefined, reference: `control del mismo recorrido · intervalo 95 %: ${COP(neg.lift.ngr_ci95_minor![0])} a ${COP(neg.lift.ngr_ci95_minor![1])} por jugador` },
    action: { label: `Revisar el recorrido «${name(neg.journey_id)}» en el constructor antes de ampliarlo (pausarlo requiere aprobación)`, who: ['crm_analyst', 'approver'], screen: 'Constructor' },
    basis: { data: `${n(neg.treatment.n)} jugadores en tratamiento y ${n(neg.control.n)} en control, ventana de ${r.window_days} días.`, limitations: lims },
    link: { kind: 'detail', tab: 'builder', label: 'Abrir el recorrido', ctx: { recorrido: neg.journey_id } },
    followup: { title: `Revisar el efecto negativo de «${name(neg.journey_id)}» frente al control`, owner: 'crm_analyst', due_days: 3 },
    measure,
  };
  const best = ok.filter((j) => j.lift.ngr_ci95_minor![0] > 0).sort((a, b) => b.lift.ngr_ci95_minor![0] - a.lift.ngr_ci95_minor![0])[0];
  if (best) return {
    report: 'journey_impact', sufficient: true,
    finding: { what: `«${name(best.journey_id)}» mejora el NGR por jugador frente a su control`, change_pct: null, value: best.lift.ngr_per_player_minor ?? undefined, reference: `control del mismo recorrido · intervalo 95 %: ${COP(best.lift.ngr_ci95_minor![0])} a ${COP(best.lift.ngr_ci95_minor![1])} por jugador` },
    action: { label: `Evaluar ampliar la audiencia de «${name(best.journey_id)}» con una nueva versión y su aprobación`, who: ['crm_analyst', 'approver'], screen: 'Constructor' },
    basis: { data: `${n(best.treatment.n)} en tratamiento y ${n(best.control.n)} en control.`, limitations: [...lims, 'Una audiencia nueva puede responder distinto: mantén el grupo de control al ampliar.'] },
    link: { kind: 'detail', tab: 'builder', label: 'Abrir el recorrido', ctx: { recorrido: best.journey_id } },
    measure,
  };
  return { report: 'journey_impact', sufficient: true, finding: { what: 'Ningún recorrido difiere de su control de forma fiable', change_pct: 0, reference: 'intervalos del 95 % que incluyen el cero' }, action: { label: 'Mantener los recorridos y seguir midiendo', who: ['crm_analyst'], screen: 'Analítica' }, basis: { data: `${n(ok.length)} recorridos con resultado fiable.`, limitations: lims }, link: { kind: 'detail', tab: 'analytics', label: 'Abrir el ranking', ctx: { reporte: 'journey_impact' } }, measure };
}

/** Calidad temprana de las fuentes de adquisición frente al promedio del período. */
export function nextForSources(r: { days: number; sources: SourceQuality[] }): NextAction {
  const withData = r.sources.filter((s) => s.verdict !== 'sin_datos');
  const ctx = { days: String(r.days) };
  if (!withData.length) return thin('acq_sources', `${n(r.sources.length)} fuentes sin datos suficientes en ${r.days} días.`, 'analytics', { ...ctx, days: '90', reporte: 'acq_sources' });
  const bad = withData.filter((s) => s.verdict === 'mala').sort((a, b) => b.spend_minor - a.spend_minor)[0] ?? withData.filter((s) => s.verdict === 'vigilar').sort((a, b) => b.spend_minor - a.spend_minor)[0];
  const lims = ['La calidad se mide sobre los jugadores que trajo cada fuente; no prueba que la fuente cause el valor.', 'El valor a 30 días es una predicción del modelo, no un resultado.'];
  const measure = { kpi: 'valor previsto sobre CPA y FTD de la fuente', horizon_days: 14, how_to_return: 'Analítica · Calidad de fuentes de adquisición, con el mismo período.' };
  if (!bad) return { report: 'acq_sources', sufficient: true, finding: { what: 'Ninguna fuente está por debajo del promedio', change_pct: 0, reference: `promedio del período (${r.days} días)` }, action: { label: 'Mantener la inversión y seguir midiendo', who: ['crm_analyst'], screen: 'Analítica' }, basis: { data: `${n(withData.length)} fuentes con datos.`, limitations: lims }, link: { kind: 'detail', tab: 'analytics', label: 'Abrir el reporte', ctx: { ...ctx, reporte: 'acq_sources' } }, measure };
  return {
    report: 'acq_sources', sufficient: true,
    finding: { what: `«${bad.name}» trae jugadores de calidad ${bad.verdict === 'mala' ? 'baja' : 'a vigilar'}${bad.value_to_cpa !== null ? `: valor previsto sobre CPA ${bad.value_to_cpa.toFixed(2).replace('.', ',')}` : ''}`, change_pct: null, value: bad.value_to_cpa ?? undefined, reference: `promedio del período (${r.days} días)${bad.reasons.length ? ` · ${bad.reasons.join('; ')}` : ''}` },
    action: { label: `Revisar la inversión en «${bad.name}» (${COP(bad.spend_minor)} en el período) con el equipo de adquisición`, who: ['crm_analyst', 'tenant_admin'], screen: 'Analítica · Calidad de fuentes' },
    basis: { data: `${n(bad.registrations)} registros, ${n(bad.ftd)} FTD (${pctS(bad.ftd_rate)}) y ${pctS(bad.abuse_share)} con señales de abuso.`, limitations: lims },
    link: { kind: 'detail', tab: 'analytics', label: 'Abrir la fuente', ctx: { ...ctx, reporte: 'acq_sources', fuente: bad.campaign_id } },
    followup: { title: `Revisar la inversión en la fuente «${bad.name}»`, owner: 'adquisicion', due_days: 7 },
    measure,
  };
}

type CampaignRow = { campaign: string; treatment: { n: number; conversions: number; rate: number }; control: { n: number; conversions: number; rate: number }; estimated_lift: { absolute: number | null; ci95: [number, number] | null; reliable: boolean }; cost_minor: number };
/** Tratamiento vs. control (depósito en 14 días tras entrar). */
export function nextForCampaigns(r: { campaigns: CampaignRow[]; names: Record<string, string> }): NextAction {
  const name = (id: string) => r.names[id] ?? id;
  const active = r.campaigns.filter((c) => c.treatment.n > 0);
  if (!active.length) return thin('campaign_uplift', 'Ninguna campaña de marketing tiene entradas todavía.', 'analytics', { reporte: 'campaign_uplift' });
  const measure = { kpi: 'incremento de depósito a 14 días frente al control', horizon_days: 14, how_to_return: 'Analítica · Tratamiento vs. control.' };
  const noCtl = active.filter((c) => c.control.n === 0).sort((a, b) => b.treatment.n - a.treatment.n)[0];
  if (noCtl) return {
    report: 'campaign_uplift', sufficient: true,
    finding: { what: `«${name(noCtl.campaign)}» no tiene grupo de control: su incremento no se puede medir`, change_pct: null, value: noCtl.treatment.n, reference: `${n(noCtl.treatment.n)} jugadores en tratamiento y 0 en control` },
    action: { label: `Agregar un grupo de control a «${name(noCtl.campaign)}» en una nueva versión del recorrido`, who: ['crm_analyst', 'approver'], screen: 'Constructor' },
    basis: { data: `Conversión observada ${pctS(noCtl.treatment.rate)} sin referencia.`, limitations: ['Sin control, la conversión observada incluye a quienes habrían depositado de todos modos.'] },
    link: { kind: 'detail', tab: 'builder', label: 'Abrir el recorrido', ctx: { recorrido: noCtl.campaign } },
    measure,
  };
  const neg = active.filter((c) => c.estimated_lift.reliable && c.estimated_lift.ci95 && c.estimated_lift.ci95[1] < 0)[0];
  if (neg) return {
    report: 'campaign_uplift', sufficient: true,
    finding: { what: `«${name(neg.campaign)}» convierte menos que su control`, change_pct: neg.estimated_lift.absolute, reference: `control · intervalo 95 %: ${pctS(neg.estimated_lift.ci95![0])} a ${pctS(neg.estimated_lift.ci95![1])}` },
    action: { label: `Revisar el mensaje y la audiencia de «${name(neg.campaign)}»`, who: ['crm_analyst'], screen: 'Constructor' },
    basis: { data: `${n(neg.treatment.n)} en tratamiento y ${n(neg.control.n)} en control.`, limitations: ['El intervalo compara con el control; no explica por qué.'] },
    link: { kind: 'detail', tab: 'builder', label: 'Abrir el recorrido', ctx: { recorrido: neg.campaign } },
    measure,
  };
  return { report: 'campaign_uplift', sufficient: true, finding: { what: 'Ninguna campaña convierte menos que su control de forma fiable', change_pct: 0, reference: 'grupos de control de cada campaña' }, action: { label: 'Mantener las campañas y seguir midiendo', who: ['crm_analyst'], screen: 'Analítica' }, basis: { data: `${n(active.length)} campañas con entradas.`, limitations: ['Con muestras pequeñas el intervalo es amplio.'] }, link: { kind: 'detail', tab: 'analytics', label: 'Abrir el reporte', ctx: { reporte: 'campaign_uplift' } }, measure };
}

type SplitRow = { journey_id: string; journey?: string; journey_name?: string; node?: string; node_id?: string; variants: VariantStats[] };
/** Experimentos A/B/n en recorridos: probabilidad de ser la mejor variante. */
export function nextForExperiments(r: { splits: SplitRow[] }): NextAction {
  if (!r.splits.length) return thin('experiments', 'No hay experimentos activos en los recorridos.', 'analytics', { reporte: 'experiments' }, 'Crear un experimento en un recorrido o verificar que el reparto esté publicado');
  const measure = { kpi: 'conversión de la variante fijada frente a la anterior', horizon_days: 14, how_to_return: 'Analítica · Experimentos A/B/n en recorridos.' };
  const lims = ['La probabilidad de ser la mejor se calcula con resultados cerrados; los casos abiertos no cuentan.', 'Una ganadora en este recorrido no garantiza el mismo resultado en otro.'];
  const ready = r.splits.map((s) => ({ s, lead: [...s.variants].sort((a, b) => (b.p_best ?? 0) - (a.p_best ?? 0))[0] })).filter((x) => x.lead && (x.lead.p_best ?? 0) >= 0.95)[0];
  if (ready) {
    const jn = ready.s.journey ?? ready.s.journey_name ?? ready.s.journey_id;
    return {
      report: 'experiments', sufficient: true,
      finding: { what: `«${ready.lead.label}» es la mejor variante de «${jn}» con ${pctS(ready.lead.p_best!)} de probabilidad`, change_pct: null, value: ready.lead.rate ?? undefined, reference: `las demás variantes del mismo reparto (umbral: 95 %)` },
      action: { label: `Proponer fijar «${ready.lead.label}» como ganadora en una nueva versión, con aprobación`, who: ['crm_analyst', 'approver'], screen: 'Constructor' },
      basis: { data: ready.s.variants.map((v) => `${v.label}: ${n(v.conversions)}/${n(v.decided)}`).join(' · '), limitations: lims },
      link: { kind: 'detail', tab: 'builder', label: 'Abrir el reparto', ctx: { recorrido: ready.s.journey_id, nodo: ready.s.node ?? ready.s.node_id ?? '' } },
      measure,
    };
  }
  const best = r.splits.map((s) => [...s.variants].sort((a, b) => (b.p_best ?? 0) - (a.p_best ?? 0))[0]).filter(Boolean).sort((a, b) => (b.p_best ?? 0) - (a.p_best ?? 0))[0];
  return { report: 'experiments', sufficient: true, finding: { what: 'Sin ganadora clara todavía', change_pct: null, reference: `la mejor tiene ${pctS(best?.p_best ?? 0)} de probabilidad; se pide 95 %` }, action: { label: 'Seguir midiendo: no cambies el reparto hasta tener una ganadora', who: ['crm_analyst'], screen: 'Analítica' }, basis: { data: `${n(r.splits.length)} ${r.splits.length === 1 ? 'experimento activo' : 'experimentos activos'}.`, limitations: lims }, link: { kind: 'detail', tab: 'analytics', label: 'Abrir los experimentos', ctx: { reporte: 'experiments' } }, measure };
}

/** Abuso de bonos: reglas explicables; «Alto» pausa incentivos hasta revisión humana. */
export function nextForAbuse(r: { players: number; tiers: Record<string, number>; held_grants: number }): NextAction {
  const lims = ['La puntuación sale de reglas explicables; no prueba intención.', 'Nunca bloquea depósitos, retiros ni el juego: solo pausa o reduce incentivos.'];
  const measure = { kpi: 'jugadores en «Alto» y premios retenidos', horizon_days: 7, how_to_return: 'Analítica · Abuso de bonos.' };
  if (r.players < 20) return thin('bonus_abuse', `${n(r.players)} jugadores con historial de bonos.`, 'analytics', { reporte: 'bonus_abuse' });
  const high = r.tiers.high ?? 0;
  if (!high) return { report: 'bonus_abuse', sufficient: true, finding: { what: 'Ningún jugador en nivel «Alto»', change_pct: 0, reference: `${n(r.players)} jugadores evaluados` }, action: { label: `Revisar los ${n(r.tiers.watch ?? 0)} en «Vigilar» solo si sus bonos crecen`, who: ['crm_analyst'], screen: 'Analítica · Abuso de bonos' }, basis: { data: `${n(r.tiers.watch ?? 0)} en «Vigilar».`, limitations: lims }, link: { kind: 'detail', tab: 'analytics', label: 'Abrir el reporte', ctx: { reporte: 'bonus_abuse' } }, measure };
  return {
    report: 'bonus_abuse', sufficient: true,
    finding: { what: `${n(high)} jugadores en nivel «Alto» con incentivos en pausa`, change_pct: null, value: high, reference: `${n(r.players)} jugadores evaluados · ${n(r.held_grants)} premios retenidos` },
    action: { label: `Revisar a los ${n(high)} jugadores en «Alto» y decidir caso por caso si se liberan sus incentivos`, who: ['tenant_admin', 'approver'], screen: 'Analítica · Abuso de bonos' },
    basis: { data: `${n(high)} en «Alto», ${n(r.tiers.watch ?? 0)} en «Vigilar», ${n(r.held_grants)} premios retenidos.`, limitations: lims },
    link: { kind: 'detail', tab: 'analytics', label: 'Abrir la lista', ctx: { reporte: 'bonus_abuse' } },
    followup: { title: `Revisar ${n(high)} jugadores en nivel «Alto» de abuso de bonos`, owner: 'riesgo', due_days: 2 },
    measure,
  };
}

type FailureRow = { class: string; channel: string; reason: string; reason_text: string; status: string };
/** Cola de fallas de entrega: el grupo mayor por motivo y canal. */
export function nextForFailures(r: { items: FailureRow[] }): NextAction {
  const open = r.items.filter((x) => x.status !== 'resolved');
  const measure = { kpi: 'fallas abiertas por motivo', horizon_days: 1, how_to_return: 'Cola de fallas, filtrada por el mismo motivo y canal.' };
  if (!open.length) return { report: 'failures', sufficient: true, finding: { what: 'Sin fallas pendientes', change_pct: 0, reference: 'cola de fallas' }, action: { label: 'Nada que reprocesar', who: ['support'], screen: 'Cola de fallas' }, basis: { data: '0 fallas abiertas.', limitations: [] }, link: { kind: 'detail', tab: 'failures', label: 'Abrir la cola', ctx: {} }, measure };
  const groups = new Map<string, FailureRow[]>();
  for (const f of open) { const k = `${f.reason}|${f.channel}`; groups.set(k, [...(groups.get(k) ?? []), f]); }
  const [, g] = [...groups].sort((a, b) => b[1].length - a[1].length)[0];
  const f = g[0];
  const verb = f.class === 'incierta' ? `Conciliar con el proveedor de ${f.channel} antes de reprocesar las ${n(g.length)} fallas inciertas (evita envíos duplicados)`
    : f.class === 'transitoria' ? `Reprocesar las ${n(g.length)} fallas transitorias de ${f.channel}`
    : `Corregir la causa indicada y luego reprocesar las ${n(g.length)} fallas de ${f.channel}`;
  return {
    report: 'failures', sufficient: true,
    finding: { what: `El grupo mayor es «${f.reason_text}» en ${f.channel}: ${n(g.length)} de ${n(open.length)} fallas abiertas`, change_pct: null, value: g.length, reference: `cola de fallas abierta (${n(open.length)})` },
    action: { label: verb, who: ['support', 'tenant_admin'], screen: 'Cola de fallas' },
    basis: { data: `${n(groups.size)} grupos por motivo y canal.`, limitations: ['El motivo es el que informó el proveedor o la validación; la cola no ve dentro del proveedor.'] },
    link: { kind: 'detail', tab: 'failures', label: 'Abrir el grupo en la cola', ctx: { reason: f.reason, channel: f.channel } },
    followup: { title: `${f.class === 'incierta' ? 'Conciliar' : 'Resolver'} ${n(g.length)} fallas «${f.reason_text}» en ${f.channel}`, owner: 'operaciones', due_days: 1 },
    measure,
  };
}
