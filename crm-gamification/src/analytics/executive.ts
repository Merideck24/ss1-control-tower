/**
 * Inteligencia ejecutiva del Control Tower: diccionario de KPIs con estado y procedencia,
 * Business Health Score explicable, motor de oportunidades basado en evidencia y Centro de
 * acciones (alerta u oportunidad → tarea con responsable, SLA, estados, historial y resultado).
 *
 * Reglas:
 *  · Un valor que no existe se muestra como «sin dato», nunca como cero.
 *  · Una moneda por cálculo (la del informe de rendimiento); lo excluido se declara.
 *  · Los indicadores de juego responsable se informan, no se optimizan, y no restan puntos
 *    por aplicar límites. Una alerta crítica de cumplimiento sin revisar impide «Excelente».
 *  · El impacto estimado de una oportunidad lleva su supuesto; si no se puede estimar, es null.
 */
import type { CampaignMetrics, PerformanceReport } from './performance.ts';
import type { KpiAlert } from './kpiAlerts.ts';

export type KpiUnit = 'money' | 'ratio' | 'count' | 'ms' | 'days';
export type KpiStatus = 'measured' | 'insufficient_sample' | 'blocked';
export type Confidence = 'high' | 'medium' | 'low';

export type KpiEntry = {
  id: string;
  name: string;
  definition: string;
  formula: string;
  source: string;
  period: string;
  unit: KpiUnit;
  /** Dirección deseable. null: indicador informativo o de protección (no se optimiza). */
  better: 'higher' | 'lower' | null;
  target: number | null;
  current: number | null;
  previous: number | null;
  /** Variación relativa frente al período anterior; null si alguno de los dos falta o el anterior es 0. */
  variance: number | null;
  trend: 'up' | 'down' | 'flat' | null;
  /** ¿La variación va en la dirección deseable? null si no aplica. */
  favorable: boolean | null;
  on_target: boolean | null;
  confidence: Confidence | null;
  sample: number | null;
  owner: string;
  /** Pantalla del backoffice donde se profundiza. */
  drilldown: string;
  action: string;
  status: KpiStatus;
  blocked_reason?: string;
};

export type ExecutiveInputs = {
  now: Date;
  days: number;
  current: PerformanceReport;
  previous: PerformanceReport;
  /** Totales operativos del período (todos los jugadores, no solo la cohorte). */
  operations: {
    deposits_minor: number | null; deposits_prev_minor: number | null;
    withdrawals_minor: number | null; withdrawals_prev_minor: number | null;
    deposit_count: number; withdrawal_count: number;
    verified: number; registered: number; verified_prev: number; registered_prev: number;
    rg_restricted: number; rg_total: number;
  };
  latency: { p95_ms: number | null; n: number; slo_p95_ms: number };
  deliveries: { accepted: number; failed: number };
  open_failures: number;
  dead_letters: number;
  /** Último día con inversión reportada por campaña. */
  last_spend: Map<string, string>;
  alerts: KpiAlert[];
  cost_per_ftd_target_minor: number;
};

const ratio = (a: number, b: number) => (b > 0 ? a / b : null);
const clamp = (x: number, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, x));
const round = (x: number, d = 4) => Math.round(x * 10 ** d) / 10 ** d;

function confidenceFor(sample: number | null, high: number, medium: number): Confidence | null {
  if (sample === null) return null;
  return sample >= high ? 'high' : sample >= medium ? 'medium' : 'low';
}

type Spec = Omit<KpiEntry, 'variance' | 'trend' | 'favorable' | 'on_target' | 'status' | 'confidence'> & { min_sample?: number; conf?: [number, number]; blocked_reason?: string };

function finish(s: Spec): KpiEntry {
  const { min_sample, conf, blocked_reason, ...k } = s;
  if (blocked_reason) return { ...k, current: null, previous: null, variance: null, trend: null, favorable: null, on_target: null, confidence: null, sample: null, status: 'blocked', blocked_reason };
  const insufficient = k.current === null || (min_sample !== undefined && (k.sample ?? 0) < min_sample);
  const variance = k.current !== null && k.previous !== null && k.previous !== 0 ? round((k.current - k.previous) / Math.abs(k.previous)) : null;
  const trend = variance === null ? null : Math.abs(variance) < 0.02 ? 'flat' : variance > 0 ? 'up' : 'down';
  const favorable = trend === null || k.better === null || trend === 'flat' ? null : (trend === 'up') === (k.better === 'higher');
  const on_target = k.target === null || k.current === null || k.better === null ? null : k.better === 'higher' ? k.current >= k.target : k.current <= k.target;
  return { ...k, variance, trend, favorable, on_target, confidence: insufficient ? 'low' : confidenceFor(k.sample, conf?.[0] ?? 100, conf?.[1] ?? 20), status: insufficient ? 'insufficient_sample' : 'measured' };
}

/** Diccionario de KPIs con valores del período y del período anterior de igual duración. */
export function kpiDictionary(i: ExecutiveInputs): KpiEntry[] {
  const c = i.current.totals, p = i.previous.totals, o = i.operations;
  const period = `${i.days} d (${i.current.window.from.slice(0, 10)} → ${i.current.window.to.slice(0, 10)}) frente a los ${i.days} d anteriores`;
  const src = { mkt: 'Marketing: marketing.spend_reported', pam: 'PAM: player.registered / player.verified', wallet: 'Wallet: deposit.settled / withdrawal.settled / bet.settled', bonus: 'Servicio de bonos: bonus.granted (confirmado)', events: 'Motor de eventos (ingestor)', channels: 'Hub de canales: recibos', rg: 'Servicio de juego responsable: rg.status_changed' };
  const cpc = (m: CampaignMetrics) => (m.clicks > 0 ? Math.round(m.spend_minor / m.clicks) : null);
  const freshest = [...i.last_spend.values()].sort().at(-1);
  const freshnessDays = freshest ? Math.max(0, Math.floor((i.now.getTime() - Date.parse(`${freshest}T23:59:59Z`)) / 86_400_000) + 1) : null;
  const specs: Spec[] = [
    { id: 'impressions', name: 'Impresiones', definition: 'Impresiones reportadas por las plataformas de medios.', formula: 'Σ impresiones', source: src.mkt, period, unit: 'count', better: 'higher', target: null, current: c.impressions, previous: p.impressions, sample: i.current.data_quality.spend_days_reported, conf: [14, 5], owner: 'Marketing Manager', drilldown: 'tower', action: 'Revisar fatiga de creatividades y frecuencia' },
    { id: 'clicks', name: 'Clics', definition: 'Clics reportados por las plataformas de medios.', formula: 'Σ clics', source: src.mkt, period, unit: 'count', better: 'higher', target: null, current: c.clicks, previous: p.clicks, sample: c.clicks, conf: [1000, 300], owner: 'Marketing Manager', drilldown: 'tower', action: 'Revisar segmentación y creatividades' },
    { id: 'ctr', name: 'CTR', definition: 'Proporción de impresiones que generan un clic.', formula: 'clics / impresiones', source: src.mkt, period, unit: 'ratio', better: 'higher', target: null, current: c.ctr, previous: p.ctr, sample: c.clicks, min_sample: 300, conf: [1000, 300], owner: 'Marketing Manager', drilldown: 'tower', action: 'Rotar creatividades con CTR en caída' },
    { id: 'cpc', name: 'CPC', definition: 'Costo medio por clic.', formula: 'inversión / clics', source: src.mkt, period, unit: 'money', better: 'lower', target: null, current: cpc(c), previous: cpc(p), sample: c.clicks, min_sample: 300, conf: [1000, 300], owner: 'Marketing Manager', drilldown: 'tower', action: 'Ajustar pujas en las campañas con CPC al alza' },
    { id: 'spend', name: 'Inversión', definition: 'Inversión en medios y afiliados reportada (no incluye bonos).', formula: 'Σ inversión reportada', source: src.mkt, period, unit: 'money', better: null, target: null, current: c.spend_minor, previous: p.spend_minor, sample: i.current.data_quality.spend_days_reported, conf: [14, 5], owner: 'Marketing Manager', drilldown: 'tower', action: 'Contrastar con el presupuesto aprobado' },
    { id: 'registrations', name: 'Registros nuevos', definition: 'Cuentas creadas en el período (cohorte del período).', formula: 'Σ player.registered', source: src.pam, period, unit: 'count', better: 'higher', target: null, current: c.registrations, previous: p.registrations, sample: c.registrations, conf: [100, 20], owner: 'Marketing Manager', drilldown: 'tower', action: 'Revisar el embudo de registro y los errores de onboarding' },
    { id: 'verification_rate', name: 'Tasa de verificación', definition: 'Proporción de cuentas registradas en el período con KYC verificado.', formula: 'cuentas verificadas / registros del período', source: src.pam, period, unit: 'ratio', better: 'higher', target: 0.7, current: ratio(o.verified, o.registered), previous: ratio(o.verified_prev, o.registered_prev), sample: o.registered, min_sample: 20, conf: [100, 20], owner: 'Casino Manager', drilldown: 'profile', action: 'Revisar fricciones del flujo KYC' },
    { id: 'ftd', name: 'FTD', definition: 'Jugadores de la cohorte con primer depósito liquidado.', formula: 'Σ primeros depósitos de la cohorte', source: src.wallet, period, unit: 'count', better: 'higher', target: null, current: c.ftd, previous: p.ftd, sample: c.ftd, conf: [30, 10], owner: 'CRM Manager', drilldown: 'tower', action: 'Revisar onboarding y pagos' },
    { id: 'ftd_rate', name: 'Conversión a FTD', definition: 'Proporción de registros de la cohorte que hacen su primer depósito.', formula: 'FTD / registros', source: `${src.pam} + ${src.wallet}`, period, unit: 'ratio', better: 'higher', target: null, current: c.ftd_rate, previous: p.ftd_rate, sample: c.registrations, min_sample: 15, conf: [100, 20], owner: 'CRM Manager', drilldown: 'tower', action: 'Revisar el paso registro → depósito (KYC, métodos de pago)' },
    { id: 'cpa', name: 'CPA', definition: 'Costo por jugador registrado.', formula: 'inversión / registros', source: `${src.mkt} + ${src.pam}`, period, unit: 'money', better: 'lower', target: null, current: c.cpa_minor, previous: p.cpa_minor, sample: c.registrations, min_sample: 15, conf: [100, 20], owner: 'Marketing Manager', drilldown: 'tower', action: 'Mover presupuesto a campañas con mejor costo por FTD' },
    { id: 'cost_per_ftd', name: 'Costo por FTD', definition: 'Costo de adquisición por jugador que deposita.', formula: 'inversión / FTD', source: `${src.mkt} + ${src.wallet}`, period, unit: 'money', better: 'lower', target: i.cost_per_ftd_target_minor, current: c.cost_per_ftd_minor, previous: p.cost_per_ftd_minor, sample: c.ftd, min_sample: 10, conf: [30, 10], owner: 'Marketing Manager', drilldown: 'tower', action: 'Reducir inversión en campañas sobre objetivo' },
    { id: 'deposits_total', name: 'Depósitos totales', definition: 'Depósitos liquidados de todos los jugadores en el período, netos de reversos.', formula: 'Σ deposit.settled − reversos', source: src.wallet, period, unit: 'money', better: null, target: null, current: o.deposits_minor, previous: o.deposits_prev_minor, sample: o.deposit_count, conf: [200, 30], owner: 'Finance Manager', drilldown: 'tower', action: 'Conciliar con la pasarela de pagos' },
    { id: 'withdrawals_total', name: 'Retiros totales', definition: 'Retiros liquidados de todos los jugadores en el período.', formula: 'Σ withdrawal.settled', source: src.wallet, period, unit: 'money', better: null, target: null, current: o.withdrawals_minor, previous: o.withdrawals_prev_minor, sample: o.withdrawal_count, conf: [100, 20], owner: 'Finance Manager', drilldown: 'tower', action: 'Revisar retiros pendientes y tiempos de pago' },
    { id: 'ggr', name: 'GGR (cohorte)', definition: 'Apuestas liquidadas menos premios pagados de la cohorte del período.', formula: 'Σ apuestas liquidadas − Σ premios', source: src.wallet, period, unit: 'money', better: 'higher', target: null, current: c.ggr_minor, previous: p.ggr_minor, sample: c.ftd, conf: [30, 10], owner: 'Finance Manager', drilldown: 'tower', action: 'Revisar mezcla de productos y RTP agregado' },
    { id: 'bonus_cost', name: 'Costo de bonos', definition: 'Bonos otorgados y confirmados a la cohorte.', formula: 'Σ bonus.granted confirmados', source: src.bonus, period, unit: 'money', better: 'lower', target: null, current: c.bonus_cost_minor, previous: p.bonus_cost_minor, sample: c.ftd, conf: [30, 10], owner: 'CRM Manager', drilldown: 'analytics', action: 'Revisar el retorno de los bonos con grupo de control' },
    { id: 'ngr', name: 'NGR (cohorte)', definition: 'GGR menos costo de bonos e impuesto sobre GGR (definición financiera versionada).', formula: `GGR − bonos − ${i.current.finance_definition.gaming_tax_rate * 100} % × GGR`, source: `${src.wallet} + ${src.bonus}`, period, unit: 'money', better: 'higher', target: null, current: c.ngr_minor, previous: p.ngr_minor, sample: c.ftd, conf: [30, 10], owner: 'Finance Manager', drilldown: 'tower', action: 'Revisar costo de bonos y calidad del tráfico' },
    { id: 'roi', name: 'ROI de adquisición', definition: 'Retorno del NGR de la cohorte sobre la inversión.', formula: '(NGR − inversión) / inversión', source: `${src.mkt} + ${src.wallet} + ${src.bonus}`, period, unit: 'ratio', better: 'higher', target: 0, current: c.roi, previous: p.roi, sample: c.ftd, min_sample: 10, conf: [30, 10], owner: 'Finance Manager', drilldown: 'tower', action: 'Reasignar inversión a campañas con payback más corto' },
    { id: 'retention_d7', name: 'Retención D7', definition: 'FTD con actividad 7 días o más después del primer depósito (solo FTD con 7 días de antigüedad).', formula: 'retenidos D7 / FTD elegibles', source: src.wallet, period, unit: 'ratio', better: 'higher', target: null, current: c.retention_d7.rate, previous: p.retention_d7.rate, sample: c.retention_d7.eligible, min_sample: 10, conf: [50, 10], owner: 'CRM Manager', drilldown: 'analytics', action: 'Revisar el onboarding de la primera semana' },
    { id: 'retention_d30', name: 'Retención D30', definition: 'FTD con actividad 30 días o más después del primer depósito (solo FTD con 30 días de antigüedad).', formula: 'retenidos D30 / FTD elegibles', source: src.wallet, period, unit: 'ratio', better: 'higher', target: 0.25, current: c.retention_d30.rate, previous: p.retention_d30.rate, sample: c.retention_d30.eligible, min_sample: 10, conf: [50, 10], owner: 'CRM Manager', drilldown: 'analytics', action: 'Revisar calidad del servicio y motivos de abandono' },
    { id: 'rg_restricted_share', name: 'Jugadores con medida de juego responsable', definition: 'Proporción de jugadores del período con autoexclusión, pausa o límite. Indicador de protección: se informa y se revisa, no se optimiza.', formula: 'jugadores con restricción / jugadores del período', source: src.rg, period, unit: 'ratio', better: null, target: null, current: ratio(o.rg_restricted, o.rg_total), previous: null, sample: o.rg_total, conf: [100, 20], owner: 'Responsible Gaming Officer', drilldown: 'rg', action: 'Revisar con JR las campañas con mayor proporción' },
    { id: 'delivery_failure_rate', name: 'Fallas de entrega', definition: 'Mensajes fallidos sobre los mensajes aceptados o fallidos por los canales.', formula: 'fallidos / (aceptados + fallidos)', source: src.channels, period: 'acumulado', unit: 'ratio', better: 'lower', target: 0.02, current: ratio(i.deliveries.failed, i.deliveries.accepted + i.deliveries.failed), previous: null, sample: i.deliveries.accepted + i.deliveries.failed, min_sample: 20, conf: [200, 20], owner: 'CRM Manager', drilldown: 'failures', action: 'Reprocesar la cola de fallas y revisar el proveedor' },
    { id: 'event_latency_p95', name: 'Latencia evento → decisión (p95)', definition: 'Tiempo desde que llega un evento hasta decidir y ejecutar, percentil 95. En la demo se mide en este proceso: no es evidencia de capacidad del backend en producción.', formula: 'p95(t decisión − t llegada)', source: src.events, period: `últimos ${i.latency.n} eventos`, unit: 'ms', better: 'lower', target: i.latency.slo_p95_ms, current: i.latency.p95_ms === null ? null : round(i.latency.p95_ms, 2), previous: null, sample: i.latency.n, min_sample: 50, conf: [500, 50], owner: 'Tenant Administrator', drilldown: 'integrations', action: 'Revisar consumidores lentos y la cola de errores' },
    { id: 'data_freshness', name: 'Frescura de datos de inversión', definition: 'Días desde el último reporte de inversión recibido de cualquier campaña.', formula: 'hoy − fecha del último marketing.spend_reported', source: src.mkt, period: 'al corte', unit: 'days', better: 'lower', target: 1, current: freshnessDays, previous: null, sample: i.last_spend.size, conf: [3, 1], owner: 'Tenant Administrator', drilldown: 'integrations', action: 'Verificar la conexión con las plataformas publicitarias' },
    { id: 'payback_days', name: 'Payback', definition: 'Días hasta que el NGR de la cohorte cubre la inversión.', formula: 'primer día con NGR acumulado ≥ inversión', source: `${src.mkt} + ${src.wallet}`, period: 'cohortes semanales', unit: 'days', better: 'lower', target: 60, current: null, previous: null, sample: null, owner: 'Finance Manager', drilldown: 'tower', action: 'Ver el detalle por cohorte en «Payback por campaña»', blocked_reason: 'Se calcula por cohorte y campaña (ver «Payback por campaña»); no hay un valor único del período.' },
    { id: 'customer_satisfaction', name: 'Satisfacción del cliente (CSAT/NPS)', definition: 'Satisfacción declarada en encuestas posteriores a la atención.', formula: 'respuestas positivas / respuestas', source: 'Sistema de soporte o encuestas (no conectado)', period, unit: 'ratio', better: 'higher', target: null, current: null, previous: null, sample: null, owner: 'Customer Support', drilldown: 'integrations', action: 'Conectar la fuente de encuestas', blocked_reason: 'Falta la fuente de encuestas de satisfacción (requiere integración con el sistema de soporte).' },
    { id: 'support_sla', name: 'Cumplimiento de SLA de soporte', definition: 'Tickets resueltos dentro del SLA.', formula: 'tickets dentro de SLA / tickets cerrados', source: 'Sistema de tickets (no conectado)', period, unit: 'ratio', better: 'higher', target: 0.9, current: null, previous: null, sample: null, owner: 'Customer Support', drilldown: 'integrations', action: 'Conectar el sistema de tickets', blocked_reason: 'Falta la fuente de casos de soporte (pendiente con SS1, ver CONTINUIDAD.md).' },
    { id: 'fraud_rate', name: 'Tasa de fraude de pagos', definition: 'Transacciones confirmadas como fraude o contracargo sobre el total.', formula: 'fraudes confirmados / transacciones', source: 'Pasarela de pagos / contracargos (no conectado)', period, unit: 'ratio', better: 'lower', target: null, current: null, previous: null, sample: null, owner: 'Finance Manager', drilldown: 'integrations', action: 'Conectar el feed de contracargos', blocked_reason: 'Sin feed de contracargos ni fraude confirmado. El riesgo de abuso de bonos sí se mide en «Analítica».' },
  ];
  return specs.map(finish);
}

// ——— Business Health Score ———

export type HealthComponent = { id: string; name: string; weight: number; score: number | null; detail: string; drivers: string[] };
export type HealthScore = {
  score: number | null;
  grade: 'Excelente' | 'Bueno' | 'Atención' | 'Crítico' | 'Sin datos';
  components: HealthComponent[];
  excluded: string[];
  capped_by: string[];
  method: string;
};

const GRADE = (s: number): HealthScore['grade'] => (s >= 85 ? 'Excelente' : s >= 70 ? 'Bueno' : s >= 50 ? 'Atención' : 'Crítico');
const COMPLIANCE_RULES = new Set(['rg_share_high']);

/** Ponderaciones iniciales configurables (SS1 Executive Performance Score). */
export const HEALTH_WEIGHTS: Record<string, number> = { financial: 20, growth: 15, customer_experience: 15, retention: 10, portfolio: 15, operations: 10, compliance: 15 };

export function healthScore(kpis: KpiEntry[], alerts: KpiAlert[]): HealthScore {
  const k = new Map(kpis.map((x) => [x.id, x]));
  const usable = (id: string) => { const e = k.get(id); return e && e.status === 'measured' ? e : undefined; };
  const comp: HealthComponent[] = [];
  const add = (id: string, name: string, parts: { score: number; why: string }[], detail: string) =>
    comp.push({ id, name, weight: HEALTH_WEIGHTS[id], score: parts.length ? Math.round(parts.reduce((s, p) => s + p.score, 0) / parts.length) : null, detail, drivers: parts.map((p) => p.why) });
  const varScore = (e: KpiEntry | undefined, label: string) => (e && e.variance !== null ? [{ score: clamp(50 + 100 * e.variance * (e.better === 'lower' ? -1 : 1)), why: `${label} ${e.variance >= 0 ? '+' : ''}${(e.variance * 100).toFixed(1)} % frente al período anterior` }] : []);

  const roi = usable('roi');
  add('financial', 'Desempeño financiero', [...varScore(usable('ngr'), 'NGR'), ...(roi && roi.current !== null ? [{ score: clamp(60 + roi.current * 40), why: `ROI de adquisición ${(roi.current * 100).toFixed(1)} %` }] : [])], 'Variación del NGR de la cohorte y ROI de adquisición.');
  const cpf = usable('cost_per_ftd');
  add('growth', 'Crecimiento sostenible', [...varScore(usable('ftd'), 'FTD'), ...varScore(usable('registrations'), 'Registros'), ...(cpf && cpf.current && cpf.target ? [{ score: clamp((100 * cpf.target) / cpf.current), why: `Costo por FTD ${cpf.on_target ? 'dentro' : 'fuera'} del objetivo` }] : [])], 'Variación de FTD y registros y eficiencia de adquisición (costo por FTD frente al objetivo).');
  const ver = usable('verification_rate'), csat = usable('customer_satisfaction'), sla = usable('support_sla');
  add('customer_experience', 'Experiencia del cliente', [
    ...(ver && ver.current !== null ? [{ score: clamp((100 * ver.current) / (ver.target ?? 0.7)), why: `Verificación KYC ${(ver.current * 100).toFixed(1)} % de los registros` }] : []),
    ...(csat && csat.current !== null ? [{ score: clamp(csat.current * 100), why: `Satisfacción ${(csat.current * 100).toFixed(1)} %` }] : []),
    ...(sla && sla.current !== null ? [{ score: clamp((100 * sla.current) / (sla.target ?? 0.9)), why: `SLA de soporte ${(sla.current * 100).toFixed(1)} %` }] : []),
  ], 'Fricción de onboarding (verificación KYC); satisfacción y SLA de soporte cuando se conecte su fuente.');
  const d30 = usable('retention_d30') ?? usable('retention_d7');
  add('retention', 'Retención', d30 && d30.current !== null ? [{ score: clamp((100 * d30.current) / (d30.target ?? 0.25)), why: `${d30.name} ${(d30.current * 100).toFixed(1)} %` }] : [], 'Retención D30 (o D7 si aún no hay cohortes maduras) frente al objetivo.');
  add('portfolio', 'Rendimiento del portafolio de juegos', [], 'Requiere datos por juego (apuestas, premios, jugadores y errores por juego) del agregador de SS1; hoy no llegan al CRM.');
  const lat = usable('event_latency_p95'), fail = usable('delivery_failure_rate'), fresh = usable('data_freshness');
  add('operations', 'Eficiencia operativa', [
    ...(lat && lat.current !== null ? [{ score: lat.on_target ? 100 : 40, why: `Latencia p95 ${lat.on_target ? 'dentro' : 'fuera'} del SLO` }] : []),
    ...(fail && fail.current !== null ? [{ score: clamp(100 - fail.current * 1000), why: `Fallas de entrega ${(fail.current * 100).toFixed(1)} %` }] : []),
    ...(fresh && fresh.current !== null ? [{ score: fresh.current <= 1 ? 100 : clamp(100 - (fresh.current - 1) * 25), why: `Datos de inversión con ${fresh.current} d de antigüedad` }] : []),
  ], 'Latencia de eventos, fallas de entrega y frescura de datos.');
  const openCompliance = alerts.filter((a) => COMPLIANCE_RULES.has(a.rule) && !a.acknowledged);
  add('compliance', 'Juego responsable y cumplimiento', [{ score: clamp(100 - openCompliance.filter((a) => a.severity === 'critical').length * 30 - openCompliance.filter((a) => a.severity !== 'critical').length * 10), why: openCompliance.length ? `${openCompliance.length} alerta(s) de cumplimiento sin revisar` : 'Sin alertas de cumplimiento abiertas' }], 'Alertas de cumplimiento sin revisar. Aplicar límites de juego responsable nunca resta puntos.');

  const scored = comp.filter((c) => c.score !== null);
  const wsum = scored.reduce((s, c) => s + c.weight, 0);
  let score = wsum ? Math.round(scored.reduce((s, c) => s + c.score! * c.weight, 0) / wsum) : null;
  const capped_by: string[] = [];
  if (score !== null && openCompliance.some((a) => a.severity === 'critical') && score > 69) { score = 69; capped_by.push('Alerta crítica de cumplimiento sin revisar: la calificación no puede superar «Atención».'); }
  return {
    score, grade: score === null ? 'Sin datos' : GRADE(score), components: comp, excluded: comp.filter((c) => c.score === null).map((c) => c.name), capped_by,
    method: 'Promedio ponderado de componentes 0–100. Los componentes sin datos se excluyen y los pesos se reparten entre los demás. Una alerta crítica de cumplimiento sin revisar limita la calificación a 69.',
  };
}

// ——— Motor de oportunidades ———

export type OpportunityCategory = 'revenue_reporting' | 'operational_efficiency' | 'marketing_efficiency' | 'customer_experience' | 'product_performance' | 'financial_reconciliation' | 'data_quality' | 'compliance' | 'risk_prevention';
export type Opportunity = {
  id: string;
  category: OpportunityCategory;
  problem: string;
  evidence: string[];
  impact: { text: string; value_minor: number | null; assumption: string | null };
  confidence: Confidence;
  effort: 'low' | 'medium' | 'high';
  priority: 'P1' | 'P2' | 'P3';
  risk: string;
  owner: string;
  recommended_action: string;
  success_kpi: string;
  source: { type: 'kpi_alert' | 'analysis' | 'kpi_dictionary'; ref: string };
};

const RULE_CATEGORY: Record<string, { category: OpportunityCategory; kpi: string; owner: string; effort: Opportunity['effort']; risk: string }> = {
  ctr_drop: { category: 'marketing_efficiency', kpi: 'ctr', owner: 'Marketing Manager', effort: 'low', risk: 'Bajo: cambio de creatividades reversible.' },
  ftd_rate_drop: { category: 'customer_experience', kpi: 'ftd_rate', owner: 'CRM Manager', effort: 'medium', risk: 'Medio: la causa puede estar en KYC o pagos.' },
  cpa_rise: { category: 'marketing_efficiency', kpi: 'cpa', owner: 'Marketing Manager', effort: 'low', risk: 'Bajo: ajuste de pujas reversible.' },
  cost_per_ftd_above_target: { category: 'marketing_efficiency', kpi: 'cost_per_ftd', owner: 'Marketing Manager', effort: 'low', risk: 'Medio: reducir inversión puede bajar el volumen de registros.' },
  payback_overdue: { category: 'revenue_reporting', kpi: 'roi', owner: 'Finance Manager', effort: 'medium', risk: 'Medio: decisión de inversión con cohortes aún en maduración.' },
  payback_at_risk: { category: 'revenue_reporting', kpi: 'roi', owner: 'Finance Manager', effort: 'medium', risk: 'Medio: la proyección es incierta.' },
  rg_share_high: { category: 'compliance', kpi: 'rg_restricted_share', owner: 'Responsible Gaming Officer', effort: 'medium', risk: 'Alto si no se atiende: posible captación de jugadores vulnerables.' },
  bonus_budget: { category: 'operational_efficiency', kpi: 'bonus_cost', owner: 'CRM Manager', effort: 'low', risk: 'Bajo.' },
  spend_missing: { category: 'data_quality', kpi: 'data_freshness', owner: 'Tenant Administrator', effort: 'low', risk: 'Medio: CPA y ROI subestimados mientras falte el dato.' },
};

export function opportunities(i: ExecutiveInputs, kpis: KpiEntry[]): Opportunity[] {
  const out: Opportunity[] = [];
  const prio = (s: KpiAlert['severity']): Opportunity['priority'] => (s === 'critical' ? 'P1' : s === 'serious' ? 'P2' : 'P3');
  for (const a of i.alerts) {
    const m = RULE_CATEGORY[a.rule] ?? { category: 'operational_efficiency' as const, kpi: '—', owner: 'Casino Manager', effort: 'medium' as const, risk: 'Por evaluar.' };
    out.push({ id: `alert:${a.id}`, category: m.category, problem: a.title, evidence: [a.detail, `Ventana: ${a.window}`], impact: { text: 'No estimable con los datos disponibles; se mide antes y después de la acción.', value_minor: null, assumption: null }, confidence: a.severity === 'critical' || a.severity === 'serious' ? 'high' : 'medium', effort: m.effort, priority: prio(a.severity), risk: m.risk, owner: m.owner, recommended_action: a.action, success_kpi: m.kpi, source: { type: 'kpi_alert', ref: a.id } });
  }
  // Reasignación de inversión: campaña con peor y mejor costo por FTD, con muestra mínima
  const camps = i.current.campaigns.filter((c) => c.campaign_id !== 'organic' && c.cost_per_ftd_minor !== null && c.ftd >= 10 && c.spend_minor > 0);
  if (camps.length >= 2) {
    const sorted = [...camps].sort((a, b) => a.cost_per_ftd_minor! - b.cost_per_ftd_minor!);
    const best = sorted[0], worst = sorted.at(-1)!;
    if (worst.cost_per_ftd_minor! > best.cost_per_ftd_minor! * 1.3) {
      const move = Math.round(worst.spend_minor * 0.2);
      const extraFtd = move / best.cost_per_ftd_minor! - move / worst.cost_per_ftd_minor!;
      out.push({
        id: `realloc:${worst.campaign_id}->${best.campaign_id}`, category: 'marketing_efficiency',
        problem: `«${worst.campaign_name}» cuesta ${(worst.cost_per_ftd_minor! / best.cost_per_ftd_minor!).toFixed(1)} veces más por FTD que «${best.campaign_name}».`,
        evidence: [`${worst.campaign_name}: ${worst.ftd} FTD, costo por FTD ${worst.cost_per_ftd_minor! / 100}`, `${best.campaign_name}: ${best.ftd} FTD, costo por FTD ${best.cost_per_ftd_minor! / 100}`, `Moneda ${i.current.currency}, ${i.days} d`],
        impact: { text: `≈ ${extraFtd.toFixed(1)} FTD adicionales al mover el 20 % de la inversión`, value_minor: null, assumption: 'Costo marginal constante en ambas campañas; no garantiza el resultado. Validar con una prueba de 2 semanas.' },
        confidence: Math.min(worst.ftd, best.ftd) >= 30 ? 'medium' : 'low', effort: 'low', priority: 'P2', risk: 'Medio: la campaña receptora puede saturarse; revisar también la proporción de JR de su tráfico.', owner: 'Marketing Manager',
        recommended_action: `Prueba controlada: mover el 20 % de la inversión de «${worst.campaign_name}» a «${best.campaign_name}» durante 2 semanas y comparar costo por FTD y retención D7.`,
        success_kpi: 'cost_per_ftd', source: { type: 'analysis', ref: `${worst.campaign_id}|${best.campaign_id}` },
      });
    }
  }
  const dq = i.current.data_quality;
  if (dq.unattributed_registrations > 0) out.push({ id: 'dq:unattributed', category: 'data_quality', problem: `${dq.unattributed_registrations} registros del período sin atribución de campaña.`, evidence: [`Registros sin campaign_id en ${i.days} d`], impact: { text: 'CPA y ROI por campaña se calculan sin estos registros.', value_minor: null, assumption: null }, confidence: 'high', effort: 'medium', priority: 'P3', risk: 'Bajo.', owner: 'Marketing Manager', recommended_action: 'Revisar el paso de UTM y del identificador de afiliado al registro.', success_kpi: 'registrations', source: { type: 'analysis', ref: 'unattributed' } });
  if (dq.mixed_currency_excluded > 0) out.push({ id: 'dq:currency', category: 'financial_reconciliation', problem: `${dq.mixed_currency_excluded} filas en otra moneda excluidas de los totales en ${i.current.currency}.`, evidence: ['No se suman monedas sin conversión documentada'], impact: { text: 'Los totales no incluyen esa actividad.', value_minor: null, assumption: null }, confidence: 'high', effort: 'medium', priority: 'P3', risk: 'Bajo.', owner: 'Finance Manager', recommended_action: 'Definir con Finanzas la tasa y la fecha de conversión, o reportar por moneda.', success_kpi: 'ngr', source: { type: 'analysis', ref: 'currency' } });
  if (i.open_failures > 0) out.push({ id: 'ops:failures', category: 'operational_efficiency', problem: `${i.open_failures} entregas fallidas sin resolver en la cola de fallas.`, evidence: [`Cola de fallas: ${i.open_failures} abiertas · cola de errores de ingesta: ${i.dead_letters}`], impact: { text: 'Mensajes de servicio o recompensas que no llegaron al jugador.', value_minor: null, assumption: null }, confidence: 'high', effort: 'low', priority: i.open_failures > 20 ? 'P2' : 'P3', risk: 'Bajo: el reproceso revalida la política antes de reenviar.', owner: 'CRM Manager', recommended_action: 'Revisar y reprocesar la cola de fallas por motivo.', success_kpi: 'delivery_failure_rate', source: { type: 'analysis', ref: 'failures' } });
  for (const b of kpis.filter((x) => x.status === 'blocked' && x.id !== 'payback_days')) out.push({ id: `blocked:${b.id}`, category: 'data_quality', problem: `KPI sin fuente: ${b.name}.`, evidence: [b.blocked_reason ?? ''], impact: { text: 'El indicador no se puede medir ni usar en el Health Score.', value_minor: null, assumption: null }, confidence: 'high', effort: 'high', priority: 'P3', risk: 'Requiere integración externa.', owner: b.owner, recommended_action: b.action, success_kpi: b.id, source: { type: 'kpi_dictionary', ref: b.id } });
  const order = { P1: 0, P2: 1, P3: 2 };
  return out.sort((a, b) => order[a.priority] - order[b.priority]);
}

// ——— Centro de acciones ———

export type ActionStatus = 'open' | 'investigating' | 'escalated' | 'resolved' | 'reopened';
export type ActionSeverity = 'critical' | 'high' | 'medium' | 'low' | 'opportunity';
export type ActionItem = {
  id: string;
  tenant_id: string;
  source: { type: ActionSourceType; ref: string };
  /** Contexto de origen para volver sin reconstruirlo: jugador, segmento, período, filtros, reporte o recomendación. */
  context: ActionContext | null;
  title: string;
  what: string;
  severity: ActionSeverity;
  kpi: string;
  hypothesis: string;
  evidence: string[];
  recommended_action: string;
  owner: string | null;
  created_at: string;
  created_by: string;
  sla_due: string;
  /** Vencimiento elegido por quien crea el seguimiento (si no, el SLA por severidad). */
  due_at: string;
  status: ActionStatus;
  history: { at: string; by: string; from: ActionStatus | null; to: ActionStatus; note?: string; owner?: string }[];
  outcome: { kpi_before: number | null; kpi_after: number | null; note: string | null; measured_at: string | null; result: string | null };
};
export type ActionSourceType = 'kpi_alert' | 'opportunity' | 'player' | 'segment' | 'journey' | 'report' | 'failure' | 'event' | 'manual';
export const FOLLOWUP_SOURCES: ActionSourceType[] = ['player', 'segment', 'journey', 'report', 'failure', 'event', 'manual'];
export type ActionContext = { player_id?: string; segment?: unknown; days?: number; brand?: string | null; filters?: Record<string, string>; report?: string; recommendation_id?: string; journey_id?: string; node_id?: string; event_id?: string; channel?: string; mission?: string; return_tab?: string };
export type FollowupInput = { title?: unknown; owner?: unknown; due_at?: unknown; severity?: unknown; kpi?: unknown; note?: unknown; source?: unknown; ref?: unknown; context?: unknown };
/** Error de validación por campo: la interfaz lo muestra junto al campo y conserva lo escrito. */
export class FollowupValidation extends Error {
  fields: Record<string, string>;
  constructor(fields: Record<string, string>) { super('Revisa los campos marcados.'); this.fields = fields; }
}
const CTX_KEYS = ['player_id', 'segment', 'days', 'brand', 'filters', 'report', 'recommendation_id', 'journey_id', 'node_id', 'event_id', 'channel', 'mission', 'return_tab'] as const;
function cleanContext(c: unknown): ActionContext | null {
  if (!c || typeof c !== 'object') return null;
  const o = c as Record<string, unknown>; const out: Record<string, unknown> = {};
  for (const k of CTX_KEYS) {
    const v = o[k]; if (v === undefined || v === null || v === '') continue;
    if (k === 'days') { const n = Number(v); if (Number.isFinite(n) && n > 0 && n <= 366) out.days = Math.round(n); continue; }
    if (k === 'segment') { const t = JSON.stringify(v); if (t.length <= 4000) out.segment = JSON.parse(t); continue; }
    if (k === 'filters') { if (typeof v === 'object') out.filters = Object.fromEntries(Object.entries(v as object).slice(0, 20).map(([a, b]) => [String(a).slice(0, 40), String(b).slice(0, 200)])); continue; }
    out[k] = String(v).slice(0, 200);
  }
  return Object.keys(out).length ? (out as ActionContext) : null;
}

export const ACTION_TRANSITIONS: Record<ActionStatus, ActionStatus[]> = {
  open: ['investigating', 'escalated', 'resolved'],
  investigating: ['escalated', 'resolved'],
  escalated: ['investigating', 'resolved'],
  resolved: ['reopened'],
  reopened: ['investigating', 'escalated', 'resolved'],
};
/** SLA de primera resolución por severidad (horas). */
export const ACTION_SLA_HOURS: Record<ActionSeverity, number> = { critical: 4, high: 24, medium: 72, low: 168, opportunity: 168 };

export class ActionError extends Error {
  code: string;
  constructor(code: string, message: string) { super(message); this.code = code; }
}

export class ActionCenter {
  #items = new Map<string, ActionItem>();
  #idem = new Map<string, string>();
  #seq = 0;

  list(tenant: string, now: Date, f: { status?: string; owner?: string; player?: string; source?: string } = {}): (ActionItem & { overdue: boolean })[] {
    return [...this.#items.values()].filter((a) => a.tenant_id === tenant && (!f.status || a.status === f.status) && (!f.owner || a.owner === f.owner)
      && (!f.player || a.context?.player_id === f.player) && (!f.source || a.source.type === f.source))
      .map((a) => ({ ...a, overdue: a.status !== 'resolved' && Date.parse(a.due_at) < now.getTime() }))
      .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id));
  }
  get(tenant: string, id: string) { const a = this.#items.get(id); return a && a.tenant_id === tenant ? a : undefined; }

  /** Una sola acción abierta por origen: si ya existe sin resolver, se devuelve la misma. */
  create(tenant: string, by: string, now: Date, d: Pick<ActionItem, 'source' | 'title' | 'what' | 'severity' | 'kpi' | 'hypothesis' | 'evidence' | 'recommended_action'> & { owner?: string | null; kpi_before: number | null; context?: ActionContext | null; due_at?: string }): { item: ActionItem; created: boolean } {
    const existing = [...this.#items.values()].find((a) => a.tenant_id === tenant && a.source.type === d.source.type && a.source.ref === d.source.ref && a.status !== 'resolved');
    if (existing) return { item: existing, created: false };
    const at = now.toISOString();
    const item: ActionItem = {
      id: `act-${++this.#seq}`, tenant_id: tenant, source: d.source, title: d.title, what: d.what, severity: d.severity, kpi: d.kpi, hypothesis: d.hypothesis, evidence: d.evidence, recommended_action: d.recommended_action,
      owner: d.owner ?? null, created_at: at, created_by: by, sla_due: new Date(now.getTime() + ACTION_SLA_HOURS[d.severity] * 3_600_000).toISOString(), status: 'open',
      context: d.context ?? null, due_at: '',
      history: [{ at, by, from: null, to: 'open' }], outcome: { kpi_before: d.kpi_before, kpi_after: null, note: null, measured_at: null, result: null },
    };
    item.due_at = d.due_at ?? item.sla_due;
    this.#items.set(item.id, item);
    return { item, created: true };
  }

  /**
   * Seguimiento creado por una persona (desde un perfil, segmento, reporte, falla o a mano).
   * Valida por campo; con la misma clave de idempotencia devuelve el mismo seguimiento (reintentos sin duplicados).
   */
  createFollowup(tenant: string, by: string, now: Date, input: FollowupInput, idemKey: string | null, playerExists: (id: string) => boolean): { item: ActionItem; created: boolean } {
    if (idemKey) { const prev = this.#idem.get(`${tenant}|${idemKey}`); if (prev) return { item: this.#items.get(prev)!, created: false }; }
    const f: Record<string, string> = {};
    const title = typeof input.title === 'string' ? input.title.trim() : '';
    if (title.length < 4) f.title = 'Escribe qué hay que hacer (mínimo 4 caracteres). Ejemplo: «Llamar para confirmar el contacto».';
    else if (title.length > 140) f.title = 'Máximo 140 caracteres.';
    const owner = typeof input.owner === 'string' ? input.owner.trim() : '';
    if (!owner) f.owner = 'Indica un responsable (correo o equipo). Ejemplo: «soporte@rumbawin» u «Operaciones».';
    else if (owner.length > 80) f.owner = 'Máximo 80 caracteres.';
    const sev = (['high', 'medium', 'low'].includes(String(input.severity)) ? input.severity : 'medium') as ActionSeverity;
    let due = ACTION_SLA_HOURS[sev] * 3_600_000 + now.getTime();
    if (input.due_at !== undefined && input.due_at !== '') {
      const t = Date.parse(String(input.due_at));
      if (!Number.isFinite(t)) f.due_at = 'Fecha no válida. Ejemplo: 2026-12-10.';
      else if (t < now.getTime() - 86_400_000) f.due_at = 'El vencimiento no puede estar en el pasado.';
      else if (t > now.getTime() + 366 * 86_400_000) f.due_at = 'Máximo un año.';
      else due = /^\d{4}-\d{2}-\d{2}$/.test(String(input.due_at)) ? t + 23 * 3_600_000 + 59 * 60_000 : t; // fecha sola: vence al final del día (UTC)
    }
    const source = FOLLOWUP_SOURCES.includes(String(input.source) as ActionSourceType) ? String(input.source) as ActionSourceType : 'manual';
    const context = cleanContext(input.context);
    if (source === 'player' || context?.player_id) {
      const pid = context?.player_id ?? String(input.ref ?? '');
      if (!pid || !playerExists(pid)) f.player_id = 'El jugador no existe en este tenant.';
    }
    if (Object.keys(f).length) throw new FollowupValidation(f);
    const ref = String(input.ref ?? context?.player_id ?? context?.recommendation_id ?? context?.journey_id ?? '').slice(0, 200) || `manual-${this.#seq + 1}`;
    const note = typeof input.note === 'string' ? input.note.trim().slice(0, 500) : '';
    const at = now.toISOString();
    const item: ActionItem = {
      id: `act-${++this.#seq}`, tenant_id: tenant, source: { type: source, ref }, context, title, what: note || title, severity: sev,
      kpi: typeof input.kpi === 'string' && input.kpi.trim() ? input.kpi.trim().slice(0, 80) : 'seguimiento', hypothesis: '—', evidence: note ? [note] : [], recommended_action: title,
      owner, created_at: at, created_by: by, sla_due: new Date(now.getTime() + ACTION_SLA_HOURS[sev] * 3_600_000).toISOString(), due_at: new Date(due).toISOString(), status: 'open',
      history: [{ at, by, from: null, to: 'open', owner }], outcome: { kpi_before: null, kpi_after: null, note: null, measured_at: null, result: null },
    };
    this.#items.set(item.id, item);
    if (idemKey) this.#idem.set(`${tenant}|${idemKey}`, item.id);
    return { item, created: true };
  }

  assign(tenant: string, id: string, by: string, now: Date, owner: string): ActionItem {
    const a = this.#must(tenant, id);
    if (!owner.trim()) throw new ActionError('invalid_owner', 'Indica un responsable.');
    a.owner = owner.trim().slice(0, 80);
    a.history.push({ at: now.toISOString(), by, from: a.status, to: a.status, owner: a.owner, note: 'Responsable asignado' });
    return a;
  }

  transition(tenant: string, id: string, by: string, now: Date, to: ActionStatus, note: string | undefined, kpiNow: number | null, result?: string): ActionItem {
    const a = this.#must(tenant, id);
    if (!ACTION_TRANSITIONS[a.status].includes(to)) throw new ActionError('invalid_transition', `No se puede pasar de «${a.status}» a «${to}».`);
    if ((to === 'resolved' || to === 'reopened' || to === 'escalated') && !note?.trim()) throw new ActionError('note_required', 'Resolver, escalar o reabrir exige una nota.');
    const at = now.toISOString();
    a.history.push({ at, by, from: a.status, to, note: note?.trim().slice(0, 500) });
    a.status = to;
    if (to === 'resolved') a.outcome = { ...a.outcome, kpi_after: kpiNow, note: note!.trim().slice(0, 500), measured_at: at, result: result?.trim() ? result.trim().slice(0, 200) : null };
    if (to === 'reopened') a.outcome = { ...a.outcome, kpi_after: null, note: null, measured_at: null, result: null };
    return a;
  }

  /** Limpia un contexto recibido del cliente (claves conocidas, tamaños acotados). */
  context(c: unknown) { return cleanContext(c); }

  #must(tenant: string, id: string) {
    const a = this.get(tenant, id);
    if (!a) throw new ActionError('not_found', 'La acción no existe en este tenant.');
    return a;
  }
}

/** Orden de los componentes del resumen según el rol: cada rol ve primero lo que decide. */
export const ROLE_FOCUS: Record<string, { label: string; components: string[]; kpis: string[] }> = {
  tenant_admin: { label: 'Dirección / administración', components: ['financial', 'growth', 'compliance', 'customer_experience', 'retention', 'portfolio', 'operations'], kpis: ['ngr', 'ftd', 'cost_per_ftd', 'roi', 'retention_d30', 'deposits_total'] },
  approver: { label: 'Casino Manager / aprobación', components: ['compliance', 'financial', 'growth', 'retention', 'customer_experience', 'portfolio', 'operations'], kpis: ['ngr', 'ftd', 'retention_d30', 'bonus_cost', 'cost_per_ftd', 'rg_restricted_share'] },
  crm_analyst: { label: 'CRM / Marketing', components: ['growth', 'retention', 'customer_experience', 'financial', 'operations', 'compliance', 'portfolio'], kpis: ['ftd', 'ftd_rate', 'cost_per_ftd', 'ctr', 'retention_d7', 'bonus_cost'] },
  rg_officer: { label: 'Juego responsable', components: ['compliance', 'customer_experience', 'operations', 'retention', 'growth', 'financial', 'portfolio'], kpis: ['rg_restricted_share', 'verification_rate', 'registrations', 'delivery_failure_rate'] },
  support: { label: 'Soporte', components: ['customer_experience', 'operations', 'compliance'], kpis: ['delivery_failure_rate', 'verification_rate', 'support_sla', 'customer_satisfaction'] },
  auditor: { label: 'Auditoría (solo lectura)', components: ['compliance', 'financial', 'operations', 'growth', 'customer_experience', 'retention', 'portfolio'], kpis: ['ngr', 'deposits_total', 'withdrawals_total', 'rg_restricted_share', 'data_freshness', 'event_latency_p95'] },
};

/** Componentes visibles por rol: soporte no ve finanzas ni marketing. */
export function focusFor(roles: string[]) {
  const r = ['tenant_admin', 'approver', 'rg_officer', 'crm_analyst', 'auditor', 'support'].find((x) => roles.includes(x)) ?? 'crm_analyst';
  return { role: r, ...ROLE_FOCUS[r] };
}
