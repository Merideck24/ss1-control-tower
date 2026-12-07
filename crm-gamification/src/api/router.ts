import { ev, type App } from '../app.ts';
import type { CopilotSession, CopilotTools } from '../copilot/tools.ts';
import { report } from '../experiments/experiments.ts';
import { journeyAsList, validateJourney, type JourneyDefinition } from '../journeys/model.ts';
import { AuditLog } from '../audit/audit.ts';
import { eventLabel } from '../journeys/vars.ts';
import { fieldMeta, ruleText } from '../segments/ruleText.ts';
import { autoLayout, reviewJourney } from '../journeys/builder.ts';
import { SplitTracker } from '../experiments/bandit.ts';
import { CHANNELS, EVENT_TYPES, NON_PLAYER_EVENTS } from '../domain/events.ts';
import { isSent } from '../channels/channels.ts';
import { ACHIEVEMENTS } from '../gamification/achievements.ts';
import type { Actor, Role } from '../journeys/registry.ts';
import { simulateJourney } from '../journeys/runtime.ts';
import { profileView } from '../profile/projection.ts';
import { journeyState } from '../profile/journeyState.ts';
import { runSegment, validateRules, SEGMENT_FIELDS } from '../segments/segmentEngine.ts';
import { DomainError, HOUR, toCsv } from '../shared/util.ts';
import { ActionError, FollowupValidation, focusFor, type ActionSeverity, type ActionStatus, type FollowupInput } from '../analytics/executive.ts';
import { CTA_PERMISSION, recAnalytics, recFailures, recKpis, recMissions, recSegment, recTower, roleLabel, TAB_PERMISSION, type RecContext, type Recommendation } from '../analytics/recommendations.ts';
import { DISQUALIFY_CODES } from '../gamification/contests.ts';
import { ACTIVITY_EVENTS, challengeImpact } from '../analytics/gamImpact.ts';
import { operatorTasks, playerRoute, ROUTE_STAGES } from '../gamification/route.ts';
import { journeyImpact } from '../analytics/journeyImpact.ts';
import { sourceQuality } from '../analytics/affiliates.ts';
import { CSV_TYPES, csvToEvents } from '../ingestion/csvImport.ts';
import { WEBHOOK_EVENTS } from '../integration/outbound.ts';
import { PERM_SCOPES } from '../integration/serviceKeys.ts';
import { findEndpoint } from './catalog.ts';
import { buildOpenApi, API_VERSION } from './openapi.ts';
import { computeRfm, distribution, lifecycleOf, LIFECYCLE_LABELS, RFM_LABELS } from '../analytics/rfm.ts';
import { ABUSE_RULES } from '../analytics/bonusAbuse.ts';
import { RISK_RULES } from '../risk/riskMonitor.ts';
import { PLACEMENTS, type Placement } from '../onsite/onsite.ts';
import { baseWriter, type WriterFn } from '../content/studio.ts';
import { moderate, MODERATION_RULES } from '../content/moderation.ts';
import { Ss1Client } from '../integration/ss1Client.ts';
import { CONNECTORS, connectorQuery, mapTriggerCatalog, runConnector, SS1_ENDPOINTS, type ConnectorName } from '../integration/ss1Connectors.ts';
import { deriveBrandTokens, parseThemeConfig } from '../integration/theme.ts';

const THEME_CACHE = new Map<string, { until: number; body: unknown }>();

export type ApiRequest = { method: string; path: string; query: URLSearchParams; headers: Record<string, string | undefined>; body: Record<string, unknown> };
export type ApiResponse = { status: number; body: unknown; contentType?: string; filename?: string };
export type AskFn = (tools: CopilotTools, session: CopilotSession, question: string) => Promise<unknown>;

/** Permisos por acción (RBAC). La interfaz los usa para mostrar solo lo permitido. */
/** Ejemplo del disparador para el simulador cuando no se envía uno (las plantillas necesitan sus datos). */
const SAMPLE_PAYLOAD: Record<string, unknown> = {
  'deposit.settled': { deposit_id: 'sim-deposito', amount_minor: 50_000_00, currency: 'COP' },
  'withdrawal.settled': { withdrawal_id: 'sim-retiro', amount_minor: 100_000_00, currency: 'COP' },
  'reward.granted': { grant_id: 'sim-recompensa', reward_id: 'welcome_fs_10', reward_type: 'free_spins', value: { amount_minor: 20_000_00, currency: 'COP' }, expires_at: new Date(Date.now() + 7 * 86_400_000).toISOString() },
  'loyalty.threshold_crossed': { level: 'Plata', season: '2026-Q4', percent: 50 },
  'loyalty.level_up': { level: 'Plata', previous_level: 'Bronce', season: '2026-Q4' },
  'bet.settled': { bet_id: 'sim-apuesta', stake: { amount_minor: 10_000_00, currency: 'COP' }, win: { amount_minor: 0, currency: 'COP' }, product: 'casino' },
  'player.verified': { kyc_status: 'verified' },
};


/** Definiciones y ventanas de las métricas de gamificación (se muestran en el Control Tower). */
const GAM_DEFINITIONS = {
  eligible: 'Jugadores del tenant que hoy cumplen marca, mercado, segmento, vigencia y juego responsable (sin restricción, sin caso abierto, sin señal de riesgo en 30 días).',
  enrolled: 'Inscripciones activas: el jugador se inscribió voluntariamente y no salió ni fue suspendido.',
  participants: 'Inscripción × período (un reto diario cuenta una vez por día).',
  start_rate: 'Participaciones con algún avance ÷ participaciones, en el período vigente y los anteriores.',
  completion_rate: 'Participaciones completadas ÷ participaciones.',
  rewards_confirmed: 'Recompensas que el servicio responsable confirmó (XP y monedas: el libro del CRM; bonos: el servicio de bonos tras conciliar).',
  rewards_pending: 'Bonos pedidos sin confirmación todavía (respuesta incierta en conciliación).',
  share_metrics: 'Clic en compartir, descarga y visita atribuida (apertura del enlace público) se cuentan por separado; «publicación confirmada» solo con evidencia del canal.',
};

/** Definiciones de las métricas de regalos instantáneos. */
const GIFT_DEFINITIONS = {
  assigned: 'Jugadores a los que se asignó el regalo al aprobarlo (elegibles en ese momento, en orden de id, hasta el cupo).',
  claimed: 'Regalos reclamados por el jugador; el efecto se registró una sola vez con la clave del regalo y el jugador.',
  claim_rate: 'Reclamados ÷ asignados.',
  held: 'En pausa al reclamar por juego responsable o política; se pueden reclamar cuando se resuelva, dentro de la vigencia.',
  expired: 'Asignados que no se reclamaron antes del vencimiento.',
  skipped: 'Destinatarios que quedaron fuera al asignar, por motivo (restricción, caso abierto, señal reciente, otra marca, cupo).',
};

export const PERMISSIONS: Record<string, Role[]> = {
  'journeys.draft': ['crm_analyst', 'tenant_admin'],
  'journeys.submit': ['crm_analyst', 'tenant_admin'],
  'journeys.approve': ['approver'],
  'journeys.publish': ['crm_analyst', 'tenant_admin', 'approver'],
  'journeys.pause': ['crm_analyst', 'tenant_admin', 'rg_officer', 'approver'],
  'journeys.close': ['tenant_admin', 'approver', 'rg_officer'],
  'failures.read': ['crm_analyst', 'tenant_admin', 'support', 'auditor', 'approver'],
  // jugador: en producción lo llama el backend del sitio con una llave de servicio (players:write) y el id del jugador de su sesión
  'gamification.player': ['support', 'tenant_admin', 'crm_analyst'],
  'failures.reprocess': ['crm_analyst', 'tenant_admin'],
  'journeys.simulate': ['crm_analyst', 'approver', 'tenant_admin'],
  'runtime.tick': ['crm_analyst', 'tenant_admin', 'rg_officer'],
  'runtime.global_pause': ['tenant_admin', 'rg_officer'],
  'players.read': ['crm_analyst', 'approver', 'support', 'rg_officer', 'tenant_admin', 'auditor'],
  'segments.preview': ['crm_analyst', 'approver', 'tenant_admin'],
  'rewards.reconcile': ['tenant_admin', 'approver'],
  'analytics.read': ['crm_analyst', 'approver', 'tenant_admin', 'auditor'],
  'performance.read': ['crm_analyst', 'approver', 'tenant_admin', 'auditor'],
  'alerts.read': ['crm_analyst', 'approver', 'tenant_admin', 'auditor', 'rg_officer'],
  'alerts.ack': ['crm_analyst', 'approver', 'tenant_admin', 'rg_officer'],
  'alerts.configure': ['tenant_admin'],
  'executive.read': ['crm_analyst', 'approver', 'tenant_admin', 'auditor', 'rg_officer', 'support'],
  'actions.read': ['crm_analyst', 'approver', 'tenant_admin', 'auditor', 'rg_officer', 'support'],
  'actions.manage': ['crm_analyst', 'approver', 'tenant_admin', 'rg_officer', 'support'],
  'integration.sync': ['tenant_admin'],
  'gamification.read': ['crm_analyst', 'approver', 'tenant_admin', 'auditor', 'support'],
  'player.preferences': ['support', 'tenant_admin'],
  'integration.read': ['crm_analyst', 'approver', 'tenant_admin'],
  'ingest.csv': ['tenant_admin'],
  'events.write': ['tenant_admin'],
  'policy.read': ['tenant_admin', 'approver', 'rg_officer', 'auditor', 'crm_analyst'],
  'policy.propose': ['tenant_admin', 'rg_officer'],
  'content.read': ['crm_analyst', 'approver', 'tenant_admin', 'auditor'],
  'onsite.read': ['crm_analyst', 'approver', 'tenant_admin', 'auditor'],
  'rg.monitor': ['rg_officer', 'tenant_admin', 'auditor'],
  'rg.act': ['rg_officer'],
  'abuse.read': ['crm_analyst', 'approver', 'tenant_admin', 'auditor', 'rg_officer'],
  'abuse.review': ['approver', 'tenant_admin'],
  'audit.read': ['auditor', 'tenant_admin', 'approver'],
};

// llaves de servicio: el permiso debe estar cubierto por uno de sus alcances (las aprobaciones nunca lo están)
const can = (a: Actor, perm: string) => a.scopes ? (PERM_SCOPES[perm] ?? []).some((s) => a.scopes!.includes(s)) : PERMISSIONS[perm]?.some((r) => a.roles.includes(r)) ?? false;
const forbid = (perm: string): ApiResponse => ({ status: 403, body: { error: 'forbidden', message: `Tu rol no tiene permiso para esta acción. Roles con permiso: ${PERMISSIONS[perm].join(', ')}` } });

/**
 * Sesión de desarrollo vía cabeceras (x-tenant-id, x-actor, x-roles).
 * En producción se reemplaza por el servicio de identidad SS1 (OIDC) y RBAC central.
 */
export function sessionFrom(headers: ApiRequest['headers']): Actor {
  const tenant_id = String(headers['x-tenant-id'] ?? 'tenant-rumbawin');
  const id = String(headers['x-actor'] ?? 'analyst@ss1');
  const roles = String(headers['x-roles'] ?? 'crm_analyst').split(',').map((r) => r.trim()) as Role[];
  return { id, tenant_id, roles };
}

const moneyFmt = (minor: number) => (minor / 100).toLocaleString('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 });

export function controlTower(app: App, tenant: string, brand?: string) {
  const inBrand = (player: string) => !brand || app.ingestor.get(tenant, player)?.brand_id === brand;
  const instances = app.runtime.instances(tenant).filter((i) => inBrand(i.player_id));
  const receipts = app.channels.receipts(tenant).filter((r) => inBrand(r.player_id));
  const lat = app.ingestor.latency(tenant);
  const count = <T,>(xs: T[], f: (x: T) => string) => xs.reduce<Record<string, number>>((m, x) => ((m[f(x)] = (m[f(x)] ?? 0) + 1), m), {});
  return {
    as_of: app.clock.now().toISOString(),
    global_pause: app.runtime.isGloballyPaused(tenant),
    brand: brand ?? null,
    latency: { ...lat, slo_p95_ms: 250, within_slo: lat.p95_ms === null ? null : lat.p95_ms <= 250 },
    journeys: app.registry.list(tenant).filter((j) => !brand || j.brand_id === brand).map((j) => ({ id: j.id, name: j.name, version: j.version, status: j.status, purpose: j.purpose, control_group_pct: j.control_group_pct ?? 0, instances: count(instances.filter((i) => i.journey_id === j.id && i.version === j.version), (i) => i.status) })),
    deliveries: count(receipts, (r) => `${r.channel}:${r.status}`),
    suppression_reasons: count(receipts.filter((r) => r.status === 'suppressed').flatMap((r) => (r.reason ?? '').split(',')), (x) => x),
    deferred: receipts.filter((r) => r.status === 'deferred').length,
    failures: receipts.filter((r) => r.status === 'failed' || r.status === 'uncertain').slice(-10),
    failure_queue_open: receipts.filter((r) => r.status === 'failed' || r.status === 'uncertain').length,
    gamification: (() => {
      const cs = app.challenges.stats(tenant, () => 0).filter((c) => !brand || c.brand_id === brand);
      const sum = (k: 'participants' | 'enrolled' | 'rewards_confirmed' | 'rewards_pending' | 'rewards_reversed' | 'rewards_suppressed') => cs.reduce((a, c) => a + (c[k] as number), 0);
      const done = cs.reduce((a, c) => a + (c.completion_rate ?? 0) * c.participants, 0);
      const started = cs.reduce((a, c) => a + (c.start_rate ?? 0) * c.participants, 0);
      const share = app.achievements.shareMetrics(tenant).reduce((a, m) => ({ share_click: a.share_click + m.share_click, download: a.download + m.download, visit: a.visit + m.visit, post_confirmed: a.post_confirmed + m.post_confirmed }), { share_click: 0, download: 0, visit: 0, post_confirmed: 0 });
      return { challenges_active: cs.filter((c) => c.status === 'active').length, enrolled: sum('enrolled'), participants: sum('participants'),
        start_rate: sum('participants') ? started / sum('participants') : null, completion_rate: sum('participants') ? done / sum('participants') : null,
        rewards: { confirmed: sum('rewards_confirmed'), pending: sum('rewards_pending'), reversed: sum('rewards_reversed'), suppressed: sum('rewards_suppressed') }, share, ...app.challenges.ops(tenant) };
    })(),
    budgets: app.rewards.catalog(tenant).map((i) => ({ reward_id: i.id, name: i.name, ...app.rewards.budget(tenant, i.id) })),
    alerts: app.policy.alerts().filter((a) => a.tenant_id === tenant).slice(-10),
    dead_letters: app.ingestor.deadLetters().length,
    source_metrics: app.ingestor.sourceMetrics(),
  };
}

/** Enrutador puro: lo usan el servidor HTTP y la versión estática en navegador. */
/** `ss1` lo entrega el servidor cuando la petición trae un token del admin ya validado. */
export type Ss1Context = { apiBase: string; token: string; fetchImpl?: typeof fetch };

export async function route(app: App, req: ApiRequest, opts: { ask?: AskFn; write?: WriterFn; actor?: Actor; ss1?: Ss1Context } = {}): Promise<ApiResponse> {
  // con identidad SS1 el servidor entrega el actor ya validado; las cabeceras solo valen en desarrollo/demo
  const actor = opts.actor ?? sessionFrom(req.headers);
  const T = actor.tenant_id;
  const ok = (body: unknown, status = 200): ApiResponse => ({ status, body });
  // versión estable de la API: /api/v1/… equivale a /api/…
  const rawPath = req.path.startsWith('/v1/') ? req.path.slice(3) : req.path;
  let path = rawPath;
  try { path = decodeURIComponent(rawPath); } catch { /* ruta mal codificada: se usa tal cual */ }
  const r0 = `${req.method} ${path}`;
  if (r0 === 'GET /openapi.json') return ok(buildOpenApi());
  if (r0 === 'GET /health') return ok({ status: 'ok', api_version: API_VERSION, tenants: app.tenants.length });
  const m = (pattern: RegExp) => r0.match(pattern);
  let r: RegExpMatchArray | null;
  // tarjeta compartida: pública por diseño (sin sesión ni tenant; el enlace opaco identifica la tarjeta; revocable)
  if ((r = m(/^GET \/public\/share\/([A-Za-z0-9_-]{16,64})$/))) {
    const card = app.achievements.publicCard(r[1]);
    if (!card) return { status: 404, body: { error: 'not_found', message: 'Esta tarjeta ya no está disponible.' } };
    const esc = (x: string) => x.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
    return { status: 200, contentType: 'text/html; charset=utf-8', body: `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(card.text)}</title><meta property="og:title" content="${esc(card.text)}"><style>body{margin:0;background:#062B3D;display:grid;place-items:center;min-height:100vh}svg{max-width:100%;height:auto}</style></head><body>${card.svg}</body></html>` };
  }
  // llaves de servicio: solo rutas del catálogo que declaren uno de sus alcances
  if (actor.scopes) {
    const ep = findEndpoint(req.method, path);
    if (!ep || !ep.scope || !actor.scopes.includes(ep.scope)) return { status: 403, body: { error: 'scope_required', message: ep?.scope ? `La llave necesita el alcance «${ep.scope}».` : 'Esta operación no está disponible para llaves de servicio.' } };
  }
  try {
    if (!app.tenants.includes(T)) return { status: 403, body: { error: 'tenant_unknown', message: `Tenant ${T} no habilitado` } };
    if (r0 === 'GET /session') return ok({ now: app.clock.now().toISOString(), actor, permissions: Object.keys(PERMISSIONS).filter((p) => can(actor, p)), copilot_tools: app.copilot.definitionsFor(copilotSession(actor)).map((t) => t.name), copilot_ask: Boolean(opts.ask) });
    const brand = req.query.get('brand') || undefined;
    if (r0 === 'GET /control-tower') return ok(controlTower(app, T, brand));
    if (r0 === 'GET /integration/service-keys') {
      if (!can(actor, 'integration.read')) return forbid('integration.read');
      return ok({ keys: app.serviceKeys.list(T), note: 'Envía la llave como «Authorization: Bearer ss1crm_…». Solo llega a rutas cuyo alcance tenga; nunca a aprobaciones. Límite de 600 peticiones por minuto.' });
    }
    if (r0 === 'POST /integration/service-keys') {
      if (!can(actor, 'integration.sync')) return forbid('integration.sync');
      return ok(app.serviceKeys.create(actor, req.body as never), 201);
    }
    if ((r = m(/^POST \/integration\/service-keys\/([\w-]+)\/revoke$/))) {
      if (!can(actor, 'integration.sync')) return forbid('integration.sync');
      return ok(app.serviceKeys.revoke(actor, r[1]));
    }
    if (r0 === 'GET /webhooks') {
      if (!can(actor, 'integration.read')) return forbid('integration.read');
      const ds = app.webhooks.deliveries(T);
      return ok({ events: WEBHOOK_EVENTS, subscriptions: app.webhooks.list(T).map((s) => { const mine = ds.filter((d) => d.subscription_id === s.id); return { ...s, deliveries: { delivered: mine.filter((d) => d.status === 'delivered').length, pending: mine.filter((d) => d.status === 'pending').length, failed: mine.filter((d) => d.status === 'failed').length, dead: mine.filter((d) => d.status === 'dead').length } }; }),
        recent: ds.slice(0, 30).map(({ body: _b, ...d }) => d), bus_topics: app.bus.topics(),
        note: 'Firma: cabecera X-SS1-CRM-Signature «t=<seg>,v1=<HMAC-SHA256(secreto, "<t>.<cuerpo>")>»; X-SS1-CRM-Delivery es el id para deduplicar. Reintentos a 1 min, 5 min, 30 min, 2 h y 6 h; 4xx (salvo 408/429) no se reintenta; 20 fallos seguidos desactivan la suscripción.' });
    }
    if (r0 === 'POST /webhooks') {
      if (!can(actor, 'integration.sync')) return forbid('integration.sync');
      return ok(app.webhooks.create(actor, req.body as never), 201);
    }
    if ((r = m(/^POST \/webhooks\/([\w-]+)\/(pause|resume|rotate)$/))) {
      if (!can(actor, 'integration.sync')) return forbid('integration.sync');
      return ok(r[2] === 'rotate' ? app.webhooks.rotate(actor, r[1]) : app.webhooks.setStatus(actor, r[1], r[2] === 'pause' ? 'paused' : 'active'));
    }
    if ((r = m(/^POST \/webhooks\/deliveries\/([\w-]+)\/retry$/))) {
      if (!can(actor, 'integration.sync')) return forbid('integration.sync');
      return ok(app.webhooks.retry(actor, r[1]));
    }
    if (r0 === 'POST /webhooks/dispatch') {
      if (!can(actor, 'integration.sync')) return forbid('integration.sync');
      return ok(await app.webhooks.dispatch());
    }
    if (r0 === 'GET /brands') {
      const counts = new Map<string, number>();
      for (const p of app.ingestor.all(T)) counts.set(p.brand_id, (counts.get(p.brand_id) ?? 0) + 1);
      for (const p of app.policy.listPolicies(T)) if (!counts.has(p.brand_id)) counts.set(p.brand_id, 0);
      return ok([...counts].map(([brand_id, players]) => ({ brand_id, players })).sort((a, b) => b.players - a.players));
    }
    if (r0 === 'POST /ingest/csv') {
      if (!can(actor, 'ingest.csv')) return forbid('ingest.csv');
      const type = String(req.body.event_type ?? '') as never;
      const conv = csvToEvents(type, String(req.body.csv ?? ''), { tenant_id: T, brand_id: String(req.body.brand_id ?? 'rumbawin'), source: `csv.${actor.id}` });
      const dry = req.body.dry_run !== false;
      // histórico por defecto: actualiza perfiles y métricas sin disparar recorridos ni mensajes
      const live = req.body.mode === 'tiempo_real';
      const tally = { applied: 0, duplicate: 0, rejected: 0 };
      if (!dry && !conv.errors.length) for (const e of conv.events) { const r = app.ingestor.ingest(e, { replay: !live }); tally[r.status === 'applied' ? 'applied' : r.status === 'duplicate' ? 'duplicate' : 'rejected']++; }
      if (!dry && !conv.errors.length) app.audit.record(T, actor.id, 'ingest.csv', String(type), { rows: conv.rows, ...tally, mode: live ? 'tiempo_real' : 'historico' });
      return ok({ event_type: type, rows: conv.rows, valid: conv.events.length, errors: conv.errors.slice(0, 50), error_count: conv.errors.length, dry_run: dry, mode: live ? 'tiempo_real' : 'historico', ...(dry ? {} : tally),
        note: conv.errors.length ? 'No se cargó nada: corrige las filas con error y vuelve a subir el archivo (todo o nada).' : dry ? 'Validación sin cambios. Envía con dry_run=false para cargar.' : 'Carga aplicada. Volver a subir el mismo archivo no duplica eventos.', types: Object.keys(CSV_TYPES) });
    }
    if (r0 === 'POST /events') {
      if (!can(actor, 'events.write')) return forbid('events.write');
      if (req.body.tenant_id !== T) return { status: 403, body: { error: 'tenant_mismatch' } };
      const out = app.ingestor.ingest(req.body);
      return ok({ status: out.status, reason: out.reason }, out.status === 'rejected' ? 422 : 202);
    }
    if (r0 === 'GET /players') {
      if (!can(actor, 'players.read')) return forbid('players.read');
      const q = req.query.get('q') ?? '';
      const recent = req.query.get('sort') === 'recent';
      const all = app.ingestor.all(T).filter((p) => p.player_id.includes(q) && (!brand || p.brand_id === brand));
      if (recent) all.sort((a, b) => (b.timeline.at(-1)?.occurred_at ?? '').localeCompare(a.timeline.at(-1)?.occurred_at ?? ''));
      const limit = Math.min(5000, Math.max(1, Number(req.query.get('limit')) || 100));
      return ok(all.slice(0, limit).map((p) => ({ player_id: p.player_id, kyc: p.kyc?.value, rg: p.rg?.value, deposits_minor: p.stats.deposits_minor, currency: p.stats.currency, level: app.loyalty.program(T, p.brand_id) ? app.loyalty.progress(T, p.brand_id, p.player_id).level : null })));
    }
    if ((r = m(/^GET \/players\/([\w-]+)\/route$/))) {
      if (!can(actor, 'players.read')) return forbid('players.read');
      const p = app.ingestor.get(T, r[1]);
      if (!p) return { status: 404, body: { error: 'not_found', message: `No existe el jugador ${r[1]} en ${T}` } };
      return ok(playerRoute(app, T, p));
    }
    if (r0 === 'GET /route/stages') {
      if (!can(actor, 'players.read')) return forbid('players.read');
      return ok(ROUTE_STAGES);
    }
    if (r0 === 'GET /route/distribution') {
      if (!can(actor, 'analytics.read')) return forbid('analytics.read');
      const counts: Record<string, number> = Object.fromEntries(ROUTE_STAGES.map((x) => [x.key, 0]));
      const actions: Record<string, { ready: number; blocked: number }> = {};
      for (const p of app.ingestor.all(T)) { const rt = playerRoute(app, T, p); counts[rt.stage]++; for (const a of rt.actions) { const k = a.id.split(':')[0]; actions[k] ??= { ready: 0, blocked: 0 }; a.status === 'lista' ? actions[k].ready++ : actions[k].blocked++; } }
      return ok({ as_of: app.clock.now().toISOString(), stages: ROUTE_STAGES.map((x) => ({ key: x.key, label: x.label, players: counts[x.key] })), actions });
    }
    if (r0 === 'GET /proactive/tasks') {
      if (!can(actor, 'gamification.read')) return forbid('gamification.read');
      return ok({ as_of: app.clock.now().toISOString(), tasks: operatorTasks(app, T) });
    }
    if ((r = m(/^GET \/players\/([\w-]+)$/))) {
      if (!can(actor, 'players.read')) return forbid('players.read');
      const p = app.ingestor.get(T, r[1]);
      if (!p) return { status: 404, body: { error: 'not_found', message: `No existe el jugador ${r[1]} en ${T}` } };
      const decisions = Object.fromEntries(CHANNELS.map((c) => [c, app.policy.decide({ profile: p, purpose: 'marketing', channel: c })]));
      const incentive = app.policy.decide({ profile: p, purpose: 'marketing', incentive: true });
      const loyaltyNow = app.loyalty.program(T, p.brand_id) ? app.loyalty.progress(T, p.brand_id, p.player_id) : null;
      return ok({
        as_of: app.clock.now().toISOString(),
        profile: profileView(p),
        journey_state: journeyState({ profile: p, now: app.clock.now(), marketing: decisions, incentive, loyalty: loyaltyNow,
          grants: app.rewards.grants(T).filter((g) => g.player_id === p.player_id && g.status === 'confirmed').length,
          open_predictions: app.store.predictions(T).filter((x) => x.status === 'open' && !app.store.picks(T, x.id).get(p.player_id)).length,
          spins_left: app.games.games(T).reduce((n, g) => n + app.games.spinsLeft(T, g.id, p.player_id), 0) }),
        loyalty: app.loyalty.program(T, p.brand_id) ? { ...app.loyalty.progress(T, p.brand_id, p.player_id), movements: app.loyalty.movements(T, p.player_id).slice(-20) } : null,
        eligibility_explanation: { marketing: decisions, incentive: app.policy.decide({ profile: p, purpose: 'marketing', incentive: true }) },
        receipts: app.channels.receipts(T, p.player_id),
        journeys: app.runtime.instances(T, { player_id: p.player_id }),
        grants: app.rewards.grants(T).filter((g) => g.player_id === p.player_id),
        gamification: { ...app.gamification.playerView(T, p.player_id),
          tournaments: app.games.tournaments(T).filter((t) => t.status === 'active' || t.status === 'finished').map((t) => { const st = app.games.standings(T, t.id); const me = st.find((x) => x.player_id === p.player_id); return { id: t.id, name: t.name, status: t.status, ends_at: t.ends_at, rank: me?.rank ?? null, score: me?.score ?? 0, participants: st.length }; }),
          minigames: app.games.games(T).map((g) => ({ id: g.id, name: g.name, spins_left: app.games.spinsLeft(T, g.id, p.player_id) })),
          coins: app.store.balance(T, p.player_id), coin_ledger: app.store.ledger(T, p.player_id).slice(-8), redemptions: app.store.redemptions(T, p.player_id),
          store: app.store.items(T).filter((i) => i.active).map((i) => ({ id: i.id, name: i.name, price_coins: i.price_coins, stock: i.stock })),
          predictions: app.store.predictions(T).map((x) => ({ id: x.id, name: x.name, question: x.question, options: x.options, closes_at: x.closes_at, status: x.status, resolved_option: x.resolved_option ?? null, reward: x.reward, my_pick: app.store.picks(T, x.id).get(p.player_id)?.option ?? null })) },
        segmentation: (() => {
          const now = app.clock.now();
          const life = lifecycleOf(p, now);
          const s = computeRfm(app.ingestor.all(T), now).get(p.player_id);
          const pid = app.personas(T).assignment.get(p.player_id);
          return { lifecycle: { key: life, label: LIFECYCLE_LABELS[life] }, rfm: s ? { ...s, label: RFM_LABELS[s.segment] } : null, predictions: app.models(T).predictions.get(p.player_id) ?? null,
            persona: pid ? app.personas(T).personas.find((x) => x.id === pid) ?? null : null, nba: app.nba(T, p.player_id) ?? null };
        })(),
        rg_risk: can(actor, 'rg.monitor') ? { ...app.risk.assess(T, p.player_id, p.timezone?.value), cases: app.risk.cases(T).filter((c) => c.player_id === p.player_id) } : undefined,
        bonus_abuse: can(actor, 'abuse.read') ? app.abuse(T, p.player_id) ?? null : undefined,
      });
    }
    if ((r = m(/^GET \/players\/([\w-]+)\/inbox$/))) {
      if (!can(actor, 'players.read')) return forbid('players.read');
      return ok({ ...app.adapters.inapp.list(T, r[1], { include_archived: req.query.get('archived') === '1' }), as_of: app.clock.now().toISOString() });
    }
    if ((r = m(/^POST \/players\/([\w-]+)\/inbox\/read-all$/))) {
      if (!can(actor, 'player.preferences')) return forbid('player.preferences');
      return ok(app.adapters.inapp.markAllRead(T, r[1]));
    }
    if ((r = m(/^POST \/players\/([\w-]+)\/inbox\/([^/]+)\/(read|archive)$/))) {
      if (!can(actor, 'player.preferences')) return forbid('player.preferences');
      return ok(r[3] === 'read' ? app.adapters.inapp.markRead(T, r[1], r[2]) : app.adapters.inapp.archive(T, r[1], r[2]));
    }
    if (r0 === 'GET /channels/status') {
      if (!can(actor, 'analytics.read')) return forbid('analytics.read');
      const rs = app.channels.receipts(T);
      return ok({ channels: CHANNELS.map((c) => { const x = rs.filter((r) => r.channel === c); const reasons = new Map<string, number>(); for (const r of x) if (!isSent(r.status) && r.reason) { const k = r.reason.split(':')[0]; reasons.set(k, (reasons.get(k) ?? 0) + 1); }
        return { channel: c, accepted: x.filter((r) => isSent(r.status)).length, delivered: x.filter((r) => r.status === 'delivered').length, failed: x.filter((r) => r.status === 'failed').length, uncertain: x.filter((r) => r.status === 'uncertain' || r.status === 'requested').length, suppressed: x.filter((r) => r.status === 'suppressed').length, deferred: x.filter((r) => r.status === 'deferred').length, top_reasons: [...reasons].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([reason, n]) => ({ reason, n })) }; }),
        inbox: app.adapters.inapp.stats(T),
        transport: app.demoProviders ? 'simulado (demo)' : 'sin configurar', note: 'SMS, WhatsApp y Telegram usan transporte simulado y contactos sintéticos en la demo. En producción, el gateway de SS1 resuelve teléfono y chat al enviar e inyecta las credenciales; el CRM no los almacena.' });
    }
    if (r0 === 'GET /segments/fields') return ok(req.query.get('detail') === '1' ? fieldMeta(SEGMENT_FIELDS) : SEGMENT_FIELDS); // detail=1: tipos y valores para el constructor de reglas
    if (r0 === 'GET /models') {
      if (!can(actor, 'analytics.read')) return forbid('analytics.read');
      const m = app.models(T);
      const preds = [...m.predictions.values()];
      return ok({ as_of: m.as_of, models: m.models, value: m.value, vip_threshold_minor: m.vip_threshold_minor, notes: m.notes,
        summary: { scored: preds.length, high_churn: preds.filter((p) => (p.churn?.p ?? 0) >= 0.6).length, vip_early: preds.filter((p) => p.vip_early).length, not_promo_eligible: preds.filter((p) => !p.promo_eligible).length } });
    }
    if (r0 === 'GET /gamification/missions') {
      if (!can(actor, 'gamification.read')) return forbid('gamification.read');
      return ok({ missions: app.gamification.stats(T), badges: app.gamification.playerView(T, '__catalog__').badge_catalog });
    }
    if (r0 === 'GET /gamification/tournaments') {
      if (!can(actor, 'gamification.read')) return forbid('gamification.read');
      return ok(app.games.tournaments(T).map((t) => ({ ...t, standings: app.games.standings(T, t.id).slice(0, 10), participants: app.games.standings(T, t.id).length })));
    }
    if (r0 === 'POST /gamification/tournaments') {
      if (!can(actor, 'journeys.draft')) return forbid('journeys.draft');
      return ok(app.games.saveTournament(actor, req.body as never), 201);
    }
    if ((r = m(/^POST \/gamification\/tournaments\/([\w-]+)\/(activate|finalize|close|approve-results)$/))) {
      if (!app.games.tournament(T, r[1])) return { status: 404, body: { error: 'not_found', message: 'Torneo inexistente' } };
      // cerrar (finalize = nombre anterior) concilia y propone premios; aprobar resultados (otra persona) paga
      if (r[2] === 'finalize' || r[2] === 'close') { if (!can(actor, 'journeys.close') && !can(actor, 'journeys.submit')) return forbid('journeys.close'); return ok(app.games.finalizeTournament(actor, r[1])); }
      if (r[2] === 'approve-results') { if (!can(actor, 'journeys.approve')) return forbid('journeys.approve'); return ok(app.games.approveResults(actor, r[1])); }
      if (!can(actor, 'journeys.submit') && !can(actor, 'journeys.approve')) return forbid('journeys.submit');
      return ok(app.games.activateTournament({ ...actor, canApprove: can(actor, 'journeys.approve') }, r[1]));
    }
    if ((r = m(/^GET \/gamification\/tournaments\/([\w-]+)\/rebuild$/))) {
      if (!can(actor, 'gamification.read')) return forbid('gamification.read');
      const t = app.games.tournament(T, r[1]);
      if (!t) return { status: 404, body: { error: 'not_found', message: 'Torneo inexistente' } };
      const rb = app.games.rebuild(T, r[1]);
      return ok({ tournament_id: r[1], events: rb.events, hash: rb.hash, standings: rb.raw.slice(0, 100), matches_close: t.results ? t.results.hash === app.games.rebuild(T, r[1]).hash || null : null, rules_hash: t.rules_hash ?? null, late: t.late ?? null });
    }
    if ((r = m(/^GET \/leaderboards\/(tournament|challenge|season)\/([\w-]+)$/))) {
      if (!can(actor, 'gamification.read')) return forbid('gamification.read');
      return ok(app.leaderboards.board(T, r[1] as never, r[2], { page: Number(req.query.get('page')) || 1, size: Number(req.query.get('size')) || 20 }));
    }
    if (r0 === 'GET /gamification/season') {
      if (!can(actor, 'gamification.read')) return forbid('gamification.read');
      const season = app.loyalty.program(T, 'rumbawin')?.season ?? 'sin-temporada';
      return ok({ season, tiers: app.seasonPass.view(T, '__catalogo__', season).tiers.map(({ state: _s, ...x }) => x), pass: app.seasonPass.stats(T, season), tickets: app.tickets.stats(T), medals: app.medals.holders(T),
        rules: { pass: 'El pase avanza solo con XP de actividades del CRM (retos, regalos, torneos, concursos); el XP de apuestas no cuenta. Gratis, sin versión de pago.', tickets: 'Cada recompensa confirmada da 1 boleto; cada nivel del pase da 1 (3 en los niveles 5, 10, 15 y 20). No se compran ni se cambian por dinero. Sirven para inscribirse en torneos con boletos de entrada.', rg: 'Con restricción, caso abierto o señal reciente no se ganan ni se usan boletos ni se reclaman niveles.' } });
    }
    if (r0 === 'GET /gamification/store') {
      if (!can(actor, 'gamification.read')) return forbid('gamification.read');
      const reds = app.store.redemptions(T);
      return ok({ items: app.store.items(T).map((i) => ({ ...i, redeemed: reds.filter((r) => r.item_id === i.id && r.status === 'fulfilled').length, refunded: reds.filter((r) => r.item_id === i.id && r.status === 'refunded').length })), coin_rate: `1 moneda por cada ${moneyFmt(app.store.coinRateMinor)} apostados`,
        predictions: app.store.predictions(T).map((p) => { const picks = [...app.store.picks(T, p.id).values()]; return { ...p, picks: picks.length, distribution: Object.fromEntries(p.options.map((o) => [o, picks.filter((x) => x.option === o).length])) }; }) });
    }
    if (r0 === 'POST /gamification/store/items') {
      if (!can(actor, 'alerts.configure')) return forbid('alerts.configure');
      return ok(app.store.saveItem(actor, req.body as never), 201);
    }
    if (r0 === 'POST /gamification/store/redeem') {
      if (!can(actor, 'player.preferences')) return forbid('player.preferences'); // backoffice: soporte/admin en nombre del jugador
      return ok(await app.store.redeem(T, String(req.body.player_id), String(req.body.item_id), String(req.body.request_id ?? '')));
    }
    if ((r = m(/^POST \/players\/([\w-]+)\/coins$/))) {
      if (!can(actor, 'alerts.configure')) return forbid('alerts.configure');
      return ok(app.store.adjust(actor, r[1], Number(req.body.amount), String(req.body.reason ?? ''), String(req.body.request_id ?? '')));
    }
    if (r0 === 'POST /gamification/predictions') {
      if (!can(actor, 'journeys.draft')) return forbid('journeys.draft');
      return ok(app.store.savePrediction(actor, req.body as never), 201);
    }
    if ((r = m(/^POST \/gamification\/predictions\/([\w-]+)\/(pick|resolve)$/))) {
      if (r[2] === 'resolve') { if (!can(actor, 'journeys.approve')) return forbid('journeys.approve'); return ok(app.store.resolve(actor, r[1], String(req.body.option))); }
      if (!can(actor, 'player.preferences')) return forbid('player.preferences');
      return ok(app.store.pick(T, r[1], String(req.body.player_id), String(req.body.option)));
    }
    if (r0 === 'GET /gamification/minigames') {
      if (!can(actor, 'gamification.read')) return forbid('gamification.read');
      return ok(app.games.games(T).map((g) => {
        const spins = app.games.spinsOf(T, g.id);
        const observed = Object.fromEntries(g.prizes.map((p) => [p.id, spins.filter((s) => s.outcome === p.id).length]));
        return { ...g, expected: app.games.expected(T, g), seeds: app.games.seeds(T, g.id), spins: spins.length, observed };
      }));
    }
    if ((r = m(/^POST \/gamification\/minigames\/([\w-]+)\/(spin|rotate-seed)$/))) {
      if (r[2] === 'rotate-seed') { if (!can(actor, 'alerts.configure')) return forbid('alerts.configure'); return ok(app.games.rotateSeed(actor, r[1])); }
      if (!can(actor, 'player.preferences')) return forbid('player.preferences'); // en el backoffice: soporte/admin en nombre del jugador
      return ok(app.games.spin(T, r[1], String(req.body.player_id), String(req.body.request_id ?? '')));
    }
    if ((r = m(/^GET \/gamification\/minigames\/([\w-]+)\/verify$/))) {
      const g = app.games.game(T, r[1]); if (!g) return { status: 404, body: { error: 'not_found' } };
      const seed = req.query.get('seed') ?? '';
      const { outcomeFor } = await import('../gamification/games.ts');
      const { sha256 } = await import('../shared/util.ts');
      return ok({ commit: sha256(seed), outcome: outcomeFor(seed, req.query.get('player') ?? '', Number(req.query.get('nonce')), g.prizes).id });
    }
    if (r0 === 'POST /gamification/missions') {
      if (!can(actor, 'journeys.draft')) return forbid('journeys.draft');
      return ok(app.gamification.save(actor, req.body as never), 201);
    }
    if ((r = m(/^POST \/gamification\/missions\/([\w-]+)\/(activate|pause)$/))) {
      const perm = r[2] === 'pause' ? 'journeys.pause' : 'journeys.submit';
      if (!can(actor, perm) && !can(actor, 'journeys.approve')) return forbid(perm);
      return ok(r[2] === 'pause' ? app.gamification.pause(actor, r[1]) : app.gamification.activate({ ...actor, canApprove: can(actor, 'journeys.approve') }, r[1]));
    }
    if ((r = m(/^POST \/players\/([\w-]+)\/gamification-preference$/))) {
      if (!can(actor, 'player.preferences')) return forbid('player.preferences');
      if (!app.ingestor.get(T, r[1])) return { status: 404, body: { error: 'not_found' } };
      const optOut = req.body.opt_out === true;
      app.loyalty.setOptOut(T, r[1], optOut);
      app.audit.record(T, actor.id, 'player.gamification_preference', r[1], { opt_out: optOut });
      return ok({ player_id: r[1], opt_out: optOut });
    }
    if (r0 === 'GET /personas') {
      if (!can(actor, 'segments.preview')) return forbid('segments.preview');
      const pm = app.personas(T);
      return ok({ k: pm.k, personas: pm.personas, method: 'k-means determinista (k-means++, semilla fija) sobre variables estandarizadas: peso del casino, apuesta media, días activos y depósitos en 30 días, recencia, uso de bonos y juego nocturno. Nombre = rasgos que más distinguen al grupo.' });
    }
    if (r0 === 'GET /nba/summary') {
      if (!can(actor, 'analytics.read')) return forbid('analytics.read');
      const rows = app.ingestor.all(T).map((p) => app.nba(T, p.player_id)!).filter(Boolean);
      const by = new Map<string, { label: string; players: number; expected_value_minor: number }>();
      let blocked = 0;
      for (const r of rows) {
        const g = by.get(r.chosen.action) ?? { label: r.chosen.label, players: 0, expected_value_minor: 0 };
        g.players++; g.expected_value_minor += r.chosen.expected_value_minor; by.set(r.chosen.action, g);
        if (r.candidates.some((c) => !c.allowed)) blocked++;
      }
      return ok({ players: rows.length, actions: [...by].map(([action, v]) => ({ action, ...v })).sort((a, b) => b.players - a.players), with_blocked_candidates: blocked, note: 'Recomendaciones; se ejecutan solo mediante recorridos aprobados. Efectos supuestos a calibrar con grupos de control.' });
    }
    if (r0 === 'GET /policies') {
      if (!can(actor, 'policy.read')) return forbid('policy.read');
      const props = app.governance.proposals(T);
      return ok({ policies: app.policy.listPolicies(T).map((p) => ({ ...p, history: app.governance.history(T, p.brand_id, p.market), pending: props.filter((x) => x.status === 'pending' && x.market === p.market && x.brand_id === p.brand_id).length })),
        proposals: props.slice(0, 30), channels: CHANNELS,
        note: 'Cada cambio crea una versión nueva que aprueba otra persona; recién entonces se aplica. Lo que relaja una protección exige justificación. Las decisiones registran la versión de política que se usó.' });
    }
    if (r0 === 'POST /policies/proposals') {
      if (!can(actor, 'policy.propose')) return forbid('policy.propose');
      return ok(app.governance.propose(actor, req.body.policy as never, String(req.body.justification ?? '')), 201);
    }
    if ((r = m(/^POST \/policies\/proposals\/([\w.-]+)\/(approve|reject)$/))) {
      if (!can(actor, 'journeys.approve')) return forbid('journeys.approve');
      return ok(app.governance.decide(actor, r[1], r[2] === 'approve', String(req.body.reason ?? '')));
    }
    if (r0 === 'GET /content/drafts') {
      if (!can(actor, 'content.read')) return forbid('content.read');
      return ok({ drafts: app.content.drafts(T), ai_enabled: Boolean(opts.write), moderation_version: MODERATION_RULES.version,
        note: opts.write ? 'La IA escribe borradores; la moderación y la aprobación de otra persona son obligatorias antes de que exista la plantilla.' : 'IA no configurada en esta demo: se genera un texto base para editar. La moderación y la aprobación son las mismas.' });
    }
    if (r0 === 'POST /content/drafts') {
      if (!can(actor, 'journeys.draft')) return forbid('journeys.draft');
      return ok(await app.content.generate(actor, req.body as never, opts.write ?? baseWriter), 201);
    }
    if (r0 === 'POST /content/moderate') {
      if (!can(actor, 'journeys.draft')) return forbid('journeys.draft');
      const b = req.body as { texts?: Record<string, { subject?: string; body: string; sms?: string }>; purpose?: 'marketing' | 'service'; vars?: string[] };
      return ok({ issues: moderate(b.texts ?? {}, { purpose: b.purpose === 'service' ? 'service' : 'marketing', allowedVars: b.vars ?? [] }), version: MODERATION_RULES.version });
    }
    if ((r = m(/^POST \/content\/drafts\/([\w-]+)\/(edit|submit|approve|reject)$/))) {
      const perm = r[2] === 'edit' ? 'journeys.draft' : r[2] === 'submit' ? 'journeys.submit' : 'journeys.approve';
      if (!can(actor, perm)) return forbid(perm);
      if (r[2] === 'edit') return ok(app.content.edit(actor, r[1], (req.body.texts ?? {}) as never));
      if (r[2] === 'submit') return ok(app.content.submit(actor, r[1]));
      return ok(app.content.decide(actor, r[1], r[2] === 'approve', String(req.body.reason ?? '')));
    }
    if (r0 === 'GET /onsite/campaigns') {
      if (!can(actor, 'onsite.read')) return forbid('onsite.read');
      const st = app.onsite.stats(T);
      const now = app.clock.now().toISOString();
      return ok({ placements: PLACEMENTS, campaigns: app.onsite.campaigns(T).sort((a, b) => a.placement.localeCompare(b.placement) || b.priority - a.priority).map((c) => ({ ...c, rules_text: ruleText(c.rules as never), live: c.status === 'active' && c.starts_at <= now && c.ends_at > now, stats: st.get(c.id) ?? { impressions: 0, unique_players: 0, clicks: 0, ctr: null, dismisses: 0 } })),
        note: 'El sitio pide qué mostrar en cada ubicación. Se aplican las mismas reglas que a los mensajes (consentimiento in-app, juego responsable, casos de riesgo abiertos), la prioridad, el tope diario por jugador y los descartes. Solo texto plano y enlaces https de la marca.' });
    }
    if (r0 === 'POST /onsite/campaigns') {
      if (!can(actor, 'journeys.draft')) return forbid('journeys.draft');
      return ok(app.onsite.save(actor, req.body as never), 201);
    }
    if ((r = m(/^POST \/onsite\/campaigns\/([\w-]+)\/(submit|approve|pause|resume)$/))) {
      const perm = r[2] === 'submit' ? 'journeys.submit' : r[2] === 'approve' ? 'journeys.approve' : 'journeys.pause';
      if (!can(actor, perm)) return forbid(perm);
      return ok(r[2] === 'submit' ? app.onsite.submit(actor, r[1]) : r[2] === 'approve' ? app.onsite.approve(actor, r[1]) : app.onsite.setPaused(actor, r[1], r[2] === 'pause'));
    }
    if ((r = m(/^GET \/onsite\/serve\/([\w-]+)$/))) {
      if (!can(actor, 'players.read')) return forbid('players.read');
      const p = app.ingestor.get(T, r[1]);
      if (!p) return { status: 404, body: { error: 'not_found', message: `No existe el jugador ${r[1]}` } };
      const placement = req.query.get('placement') as Placement;
      if (!PLACEMENTS.includes(placement)) return { status: 422, body: { error: 'invalid_placement', message: `Usa: ${PLACEMENTS.join(', ')}` } };
      return ok(app.onsite.serve(p, placement, { locale: req.query.get('locale') ?? p.locale?.value ?? 'es', request_id: req.query.get('request_id') ?? '' }));
    }
    if ((r = m(/^POST \/onsite\/events\/([\w-]+)$/))) {
      if (!can(actor, 'players.read')) return forbid('players.read');
      return ok(app.onsite.track(T, r[1], { campaign_id: String(req.body.campaign_id ?? ''), type: String(req.body.type ?? '') as never, request_id: String(req.body.request_id ?? '') }));
    }
    if (r0 === 'GET /risk/rg-monitor') {
      if (!can(actor, 'rg.monitor')) return forbid('rg.monitor');
      const cases = app.risk.cases(T).sort((a, b) => (a.status === 'closed' ? 1 : 0) - (b.status === 'closed' ? 1 : 0) || (b.level === 'high' ? 1 : 0) - (a.level === 'high' ? 1 : 0) || b.opened_at.localeCompare(a.opened_at));
      const open = cases.filter((c) => c.status !== 'closed');
      const bySignal = new Map<string, { label: string; cases: number }>();
      for (const c of open) for (const s of c.signals) { const g = bySignal.get(s.code) ?? { label: s.label, cases: 0 }; g.cases++; bySignal.set(s.code, g); }
      const inst = app.runtime.instances(T).filter((i) => i.journey_id === 'jrg_intervention');
      const receipts = inst.length ? app.channels.receipts(T).filter((r) => r.template.startsWith('rg_')) : [];
      return ok({ as_of: app.clock.now().toISOString(), rules: RISK_RULES,
        summary: { open: open.length, high: open.filter((c) => c.level === 'high').length, medium: open.filter((c) => c.level === 'medium').length, in_review: open.filter((c) => c.status === 'in_review').length, closed: cases.length - open.length, marketing_on_hold: open.filter((c) => c.level === 'high').length },
        signals: [...bySignal].map(([code, v]) => ({ code, ...v })).sort((a, b) => b.cases - a.cases),
        interventions: { started: inst.length, messages_accepted: receipts.filter((r) => isSent(r.status)).length, messages_not_sent: receipts.filter((r) => !isSent(r.status)).length },
        cases: cases.slice(0, 80),
        note: 'Señales calculadas al llegar cada evento. Un caso alto abierto pausa marketing e incentivos del jugador. Las restricciones oficiales (autoexclusión, límites) se deciden y registran en SS1.' });
    }
    if ((r = m(/^POST \/risk\/rg-cases\/([\w:.-]+)\/(take|close)$/))) {
      if (!can(actor, 'rg.act')) return forbid('rg.act');
      return ok(r[2] === 'take' ? app.risk.take(actor, r[1]) : app.risk.close(actor, r[1], String(req.body.outcome ?? ''), String(req.body.note ?? '')));
    }
    if (r0 === 'GET /risk/bonus-abuse') {
      if (!can(actor, 'abuse.read')) return forbid('abuse.read');
      const all = app.abuseAll(T);
      const flagged = all.filter((a) => a.tier !== 'ok' || a.review).sort((a, b) => b.score - a.score);
      const bySignal = new Map<string, { label: string; players: number }>();
      for (const a of all) for (const s of a.signals) { const g = bySignal.get(s.code) ?? { label: s.label, players: 0 }; g.players++; bySignal.set(s.code, g); }
      const held = app.rewards.grants(T).filter((g) => g.reason === 'abuse_review');
      const scaled = app.rewards.grants(T).filter((g) => g.multiplier !== undefined && g.status === 'confirmed');
      return ok({ as_of: app.clock.now().toISOString(), rules: ABUSE_RULES, players: all.length,
        tiers: { ok: all.filter((a) => a.tier === 'ok').length, watch: all.filter((a) => a.tier === 'watch').length, high: all.filter((a) => a.tier === 'high').length, valuable: all.filter((a) => a.valuable).length },
        signals: [...bySignal].map(([code, v]) => ({ code, ...v })).sort((a, b) => b.players - a.players),
        held_grants: held.length, scaled_grants: { down: scaled.filter((g) => g.multiplier! < 1).length, up: scaled.filter((g) => g.multiplier! > 1).length },
        flagged: flagged.slice(0, 50),
        note: 'Reglas explicables. «Alto» pausa incentivos (bonos, misiones y tienda) hasta que una persona revise; «Vigilar» reduce el bono a la mitad. Nunca bloquea depósitos, retiros ni el juego.' });
    }
    if ((r = m(/^POST \/risk\/bonus-abuse\/([\w-]+)\/review$/))) {
      if (!can(actor, 'abuse.review')) return forbid('abuse.review');
      if (!app.ingestor.get(T, r[1])) return { status: 404, body: { error: 'not_found', message: `No existe el jugador ${r[1]}` } };
      return ok({ review: app.abuseReviews.set(actor, r[1], String(req.body.status ?? ''), String(req.body.note ?? '')), assessment: app.abuse(T, r[1]) });
    }
    if (r0 === 'GET /segments/rfm') {
      if (!can(actor, 'segments.preview')) return forbid('segments.preview');
      return ok(distribution(app.ingestor.all(T), app.clock.now()));
    }
    if (r0 === 'POST /segments/preview') {
      if (!can(actor, 'segments.preview')) return forbid('segments.preview');
      const b = req.body;
      const errs = [...validateRules(b.rules as never), ...(b.exclusions ? validateRules(b.exclusions as never) : [])];
      if (errs.length) return { status: 422, body: { error: 'invalid_rules', message: errs.join(', '), errors: errs } };
      const ruleText = JSON.stringify([b.rules, b.exclusions ?? null]);
      const extra = {
        ...(ruleText.includes('"pred.') ? { predict: (id: string) => app.models(T).predictions.get(id) } : {}),
        ...(ruleText.includes('"persona"') ? { persona: (id: string) => app.personas(T).assignment.get(id) } : {}),
        ...(ruleText.includes('"nba.action"') ? { nba: (id: string) => app.nba(T, id)?.chosen.action } : {}),
        ...(ruleText.includes('"abuse.') ? { abuse: (id: string) => app.abuse(T, id) } : {}),
      };
      const out = runSegment({ id: 'preview', tenant_id: T, name: 'preview', version: 0, rules: b.rules as never, exclusions: b.exclusions as never }, app.ingestor.all(T), app.clock.now(), extra);
      return ok({ size: out.members.length, excluded: out.excluded.length, universe: out.universe, snapshot_hash: out.snapshot_hash, sample: out.members.slice(0, 10) });
    }
    // ——— Campaña por segmento: vista previa antes de activar (no envía ni guarda nada) ———
    if (r0 === 'POST /campaigns/preview') {
      if (!can(actor, 'segments.preview')) return forbid('segments.preview');
      const b = req.body as { segment?: { rules?: unknown; exclusions?: unknown }; channel?: string; template?: string; trigger?: string; starts_at?: string; ends_at?: string; incentive?: boolean };
      const fields: Record<string, string> = {};
      if (!b.segment?.rules) fields.audience = 'Elige un segmento (o crea uno en Segmentos).';
      if (!b.channel || !CHANNELS.includes(b.channel as never)) fields.channel = `Elige un canal: ${CHANNELS.join(', ')}.`;
      const tpl = b.template ? app.channels.templates(T).find((t) => t.key === b.template) : undefined;
      if (!b.template) fields.message = 'Elige una plantilla de mensaje.'; else if (!tpl) fields.message = 'La plantilla no existe en este tenant.';
      const st = b.starts_at ? Date.parse(b.starts_at) : NaN, en = b.ends_at ? Date.parse(b.ends_at) : NaN;
      if (b.starts_at && !Number.isFinite(st)) fields.schedule = 'Fecha de inicio no válida. Ejemplo: 2026-12-10.';
      if (b.ends_at && (!Number.isFinite(en) || (Number.isFinite(st) && en < st))) fields.schedule = 'La fecha de fin debe ser posterior al inicio.';
      if (!fields.audience) { const errs = [...validateRules(b.segment!.rules as never), ...(b.segment!.exclusions ? validateRules(b.segment!.exclusions as never) : [])]; if (errs.length) fields.audience = `Reglas no válidas: ${errs.join(', ')}`; }
      if (Object.keys(fields).length) return { status: 422, body: { error: 'validation', message: 'Revisa los campos marcados.', fields } };
      const seg = runSegment({ id: 'campaign-preview', tenant_id: T, name: 'preview', version: 0, rules: b.segment!.rules as never, exclusions: b.segment!.exclusions as never }, app.ingestor.all(T), app.clock.now());
      const channel = b.channel as (typeof CHANNELS)[number];
      const incentive = Boolean(b.incentive);
      const by: Record<string, number> = {}; let allow = 0, defer = 0, suppress = 0;
      const quiet = new Map<string, { start: number; end: number }>();
      for (const id of seg.members) {
        const p = app.ingestor.get(T, id); if (!p) continue;
        const pol = app.policy.policyFor(p); if (pol) quiet.set(`${p.brand_id}·${p.country?.value ?? '??'}`, pol.quiet_hours);
        const d = app.policy.decide({ profile: p, purpose: tpl!.purpose === 'service' ? 'service' : 'marketing', channel, incentive, dry_run: true });
        if (d.kind === 'allow') allow++; else if (d.kind === 'defer') defer++; else { suppress++; for (const r0r of d.reasons) { const k = r0r.split(':')[0]; by[k] = (by[k] ?? 0) + 1; } }
      }
      const trig = b.trigger ?? null;
      const live = app.registry.live(T).filter((j) => j.purpose === 'marketing');
      const conflicts = [
        ...live.filter((j) => trig && j.trigger.event_type === trig).map((j) => ({ kind: 'same_trigger', journey: j.name, text: `«${j.name}» también empieza con ${trig}: el jugador puede recibir los dos mensajes; usa el mismo grupo de solapamiento para que gane uno.` })),
        ...(tpl && tpl.purpose !== 'marketing' ? [{ kind: 'purpose', journey: null, text: 'La plantilla es de servicio: una campaña comercial debe usar una plantilla de marketing.' }] : []),
        ...(by.frequency_cap ? [{ kind: 'frequency', journey: null, text: `${by.frequency_cap} jugadores ya alcanzaron el tope diario de mensajes de marketing: no recibirán esta campaña hoy.` }] : []),
      ];
      return ok({
        audience: { segment_size: seg.members.length, excluded_by_rules: seg.excluded.length, universe: seg.universe, snapshot_hash: seg.snapshot_hash },
        delivery: { allow, defer_quiet_hours: defer, suppress, suppress_reasons: by },
        consent: { without_consent: (by.no_marketing_consent ?? 0) + (by.marketing_consent_revoked ?? 0), rg_restricted: (by.rg_restricted ?? 0) + (by.rg_risk_case_open ?? 0) },
        quiet_hours: [...quiet].map(([market, q]) => ({ market, start: q.start, end: q.end })),
        schedule: { starts_at: b.starts_at ?? null, ends_at: b.ends_at ?? null, note: 'El recorrido se activa al publicarse tras la aprobación; en la fecha de fin se cierra a mano o con «Cerrar…».' },
        conflicts,
        note: 'Estimación con los datos de hoy: al activarse, la política se vuelve a evaluar para cada jugador en cada envío.',
      });
    }
    if (r0 === 'GET /journeys/builder' || r0 === 'POST /journeys/review') { if (!can(actor, 'journeys.draft')) return forbid('journeys.draft'); }
    if (r0 === 'GET /journeys/builder') {
      return ok({
        events: EVENT_TYPES.filter((e) => !NON_PLAYER_EVENTS.includes(e)),
        channels: CHANNELS,
        templates: app.channels.templates(T).map((t) => ({ key: t.key, purpose: t.purpose, category: t.category, subject: t.content.es?.subject ?? t.key })),
        rewards: app.rewards.catalog(T).map((i) => ({ id: i.id, reward_type: i.reward_type, value: i.value, approved: Boolean(i.approved_by) })),
        fields: SEGMENT_FIELDS,
        node_types: [
          { type: 'wait', label: 'Esperar' }, { type: 'condition', label: 'Condición' }, { type: 'message', label: 'Mensaje' },
          { type: 'grant_reward', label: 'Recompensa' }, { type: 'split', label: 'A/B/n' }, { type: 'exit', label: 'Salida' }],
      });
    }
    if (r0 === 'POST /journeys/review') {
      const j = req.body as never as Parameters<typeof reviewJourney>[0];
      if (!Array.isArray(j?.nodes)) return { status: 422, body: { error: 'invalid_journey', message: 'Falta la lista de pasos.' } };
      const issues = reviewJourney(j, { template: (k) => app.channels.template(T, k), reward: (id) => { const it = app.rewards.item(T, id); return it && { approved: Boolean(it.approved_by) }; } });
      return ok({ issues, valid: !issues.some((i) => i.severity === 'error'), layout: autoLayout(j), as_list: journeyAsList(j as never, { reward: (id) => app.rewards.item(T, id)?.name, template: (k) => app.channels.template(T, k)?.content.es?.subject }) });
    }
    if (r0 === 'GET /experiments/splits') {
      if (!can(actor, 'analytics.read')) return forbid('analytics.read');
      const now = app.clock.now().getTime();
      const out = [];
      for (const j of app.registry.live(T)) for (const n of j.nodes) {
        if (n.type !== 'split') continue;
        const key = SplitTracker.key(T, j.id, n.id);
        const st = app.splits.stats(key, n, now);
        const { phase } = app.splits.allocation(key, n, now);
        const lead = [...st].sort((a, b) => (b.p_best ?? 0) - (a.p_best ?? 0))[0];
        const warm = n.warmup_per_variant ?? 30;
        const decision = st.some((x) => x.decided < warm) ? `Calentamiento: faltan resultados cerrados (mínimo ${warm} por variante).`
          : (lead.p_best ?? 0) >= 0.95 ? `«${lead.label}» es la mejor con ${Math.round(100 * lead.p_best!)} % de probabilidad: puedes fijarla como ganadora.`
          : `Sin ganadora clara todavía (la mejor tiene ${Math.round(100 * (lead.p_best ?? 0))} % de probabilidad; se pide 95 %).`;
        out.push({ journey_id: j.id, journey: j.name, version: j.version, node: n.id, mode: n.mode, phase, metric: n.metric, min_explore_pct: n.min_explore_pct ?? 10, variants: st, decision });
      }
      return ok({ splits: out, note: 'Conversión = primer evento de la métrica dentro de la ventana tras la asignación; solo cuentan casos cerrados (convirtieron o venció la ventana). Probabilidad de ser la mejor por muestreo Beta-Binomial reproducible. Cada jugador ve siempre la misma variante.' });
    }
    if (r0 === 'GET /journeys/overlap') {
      const live = app.registry.live(T).filter((j) => j.purpose === 'marketing');
      const inst = app.runtime.instances(T);
      const stats = (id: string) => { const xs = inst.filter((i) => i.journey_id === id); return { entered: xs.filter((i) => i.status !== 'blocked_overlap').length, blocked: xs.filter((i) => i.status === 'blocked_overlap').length, preempted: xs.filter((i) => i.status === 'preempted').length }; };
      const risks: { journeys: string[]; trigger: string; message: string }[] = [];
      for (let a = 0; a < live.length; a++) for (let b = a + 1; b < live.length; b++) {
        const x = live[a], y = live[b];
        if (x.trigger.event_type !== y.trigger.event_type) continue;
        if (x.overlap && y.overlap && x.overlap.group === y.overlap.group) continue;
        risks.push({ journeys: [x.id, y.id], trigger: x.trigger.event_type, message: `«${x.name}» y «${y.name}» se disparan con «${eventLabel(x.trigger.event_type)}» sin compartir grupo: un jugador puede recibir ambos.` });
      }
      const groups = [...new Set(live.filter((j) => j.overlap).map((j) => j.overlap!.group))].map((g) => ({ group: g, journeys: live.filter((j) => j.overlap?.group === g).sort((a, b) => b.overlap!.priority - a.overlap!.priority).map((j) => ({ id: j.id, name: j.name, priority: j.overlap!.priority, cooldown_hours: j.overlap!.cooldown_hours ?? 0, ...stats(j.id) })) }));
      return ok({ groups, ungrouped: live.filter((j) => !j.overlap).map((j) => ({ id: j.id, name: j.name, trigger: j.trigger.event_type })), risks,
        frequency: (() => { const p = app.policy.policyFor({ tenant_id: T, brand_id: 'rumbawin', country: { value: 'CO' } } as never); return p ? { per_day: p.max_marketing_per_day, per_week: p.max_marketing_per_week ?? null, per_channel_day: p.max_marketing_per_day_by_channel ?? {} } : null; })(),
        note: 'Mismo grupo ⇒ un solo recorrido de marketing activo por jugador. Gana la prioridad mayor; en empate se queda el que ya está en curso. Los recorridos de servicio nunca se bloquean.' });
    }
    if (r0 === 'GET /journeys') return ok(app.registry.list(T).filter((j) => !brand || j.brand_id === brand).map((j) => ({ ...j, as_list: journeyAsList(j, { reward: (id) => app.rewards.item(T, id)?.name, template: (k) => app.channels.template(T, k)?.content.es?.subject }), validation: validateJourney(j) })));
    if (r0 === 'POST /journeys') {
      if (!can(actor, 'journeys.draft')) return forbid('journeys.draft');
      return ok(app.registry.saveDraft(actor, req.body as never), 201);
    }
    if ((r = m(/^POST \/journeys\/([\w-]+)\/(submit|approve|publish|pause|resume|close)$/))) {
      const [, id, action] = r;
      const perm = `journeys.${action === 'resume' ? 'pause' : action}`;
      if (!can(actor, perm)) return forbid(perm);
      const out = action === 'submit' ? app.registry.submit(actor, id) : action === 'approve' ? app.registry.approve(actor, id) : action === 'publish' ? app.registry.publish(actor, id) : action === 'close' ? app.registry.close(actor, id, String(req.body.reason ?? '')) : app.registry.setPaused(actor, id, action === 'pause', String(req.body.reason ?? 'manual'));
      return ok(out);
    }

    // ───────── Retos (backoffice) ─────────
    if (r0 === 'GET /challenges') {
      if (!can(actor, 'gamification.read')) return forbid('gamification.read');
      const brand = req.query.get('brand'), status = req.query.get('status'), market = req.query.get('market');
      const eligible = (c: { brand_id: string; id: string; version: number }) => app.ingestor.all(T).filter((p) => !app.challenges.ineligibility({ ...app.challenges.get(T, c.id, c.version)!, status: 'active' }, p).length).length;
      const items = app.challenges.stats(T, eligible).filter((c) => (!brand || c.brand_id === brand) && (!status || c.status === status) && (!market || c.market === market));
      return ok({ as_of: app.clock.now().toISOString(), items, definitions: GAM_DEFINITIONS });
    }
    if (r0 === 'POST /challenges') {
      if (!can(actor, 'journeys.draft')) return forbid('journeys.draft');
      return ok(app.challenges.saveDraft(actor, req.body as never), 201);
    }
    if ((r = m(/^GET \/challenges\/([\w-]+)$/))) {
      if (!can(actor, 'gamification.read')) return forbid('gamification.read');
      const vs = app.challenges.versions(T, r[1]);
      return vs.length ? ok({ id: r[1], versions: vs }) : { status: 404, body: { error: 'not_found', message: 'Reto inexistente' } };
    }
    if ((r = m(/^POST \/challenges\/([\w-]+)\/(submit|approve|pause|resume|close)$/))) {
      const [, id, action] = r;
      const perm = action === 'submit' ? 'journeys.submit' : action === 'approve' ? 'journeys.approve' : action === 'close' ? 'journeys.close' : 'journeys.pause';
      if (!can(actor, perm)) return forbid(perm);
      if (!app.challenges.get(T, id)) return { status: 404, body: { error: 'not_found', message: 'Reto inexistente' } };
      const out = action === 'submit' ? app.challenges.submit(actor, id) : action === 'approve' ? app.challenges.approve(actor, id)
        : action === 'close' ? app.challenges.close(actor, id, String(req.body.reason ?? '')) : app.challenges.setPaused(actor, id, action === 'pause');
      return ok(out);
    }
    if ((r = m(/^GET \/challenges\/([\w-]+)\/impact$/))) {
      if (!can(actor, 'analytics.read')) return forbid('analytics.read');
      const c = app.challenges.get(T, r[1]);
      if (!c) return { status: 404, body: { error: 'not_found', message: 'Reto inexistente' } };
      const activity = (p: string) => (app.ingestor.get(T, p)?.timeline ?? []).filter((x) => ACTIVITY_EVENTS.has(x.event_type)).map((x) => Date.parse(x.occurred_at));
      return ok(challengeImpact({ challenge_id: c.id, control_group_pct: c.control_group_pct ?? 0, exposures: app.challenges.exposures(T, c.id), participants: app.challenges.enrollments(T, c.id).map((e) => ({ player_id: e.player_id, at: e.enrolled_at })), activity, now: app.clock.now().getTime() }));
    }
    if ((r = m(/^POST \/challenges\/([\w-]+)\/simulate$/))) {
      if (!can(actor, 'journeys.simulate')) return forbid('journeys.simulate');
      const p = app.ingestor.get(T, String(req.body.player_id ?? ''));
      if (!p || !app.challenges.get(T, r[1])) return { status: 404, body: { error: 'not_found', message: 'Reto o jugador inexistente' } };
      const evs = (Array.isArray(req.body.events) ? req.body.events : []).slice(0, 200).map((x: { event_type: string; payload: unknown }, i: number) => ev(T, p.player_id, x.event_type as never, (x.payload ?? {}) as never, app.clock.now().toISOString(), { event_id: `sim-${i}`, source: 'simulator' }));
      return ok(app.challenges.simulate(T, r[1], p, evs));
    }
    // ───────── Regalos instantáneos (backoffice) ─────────
    if (r0 === 'GET /gifts') {
      if (!can(actor, 'gamification.read')) return forbid('gamification.read');
      return ok({ as_of: app.clock.now().toISOString(), items: app.gifts.stats(T), definitions: GIFT_DEFINITIONS });
    }
    if (r0 === 'POST /gifts') {
      if (!can(actor, 'journeys.draft')) return forbid('journeys.draft');
      return ok(app.gifts.saveDraft(actor, req.body as never), 201);
    }
    if ((r = m(/^GET \/gifts\/([\w-]+)$/))) {
      if (!can(actor, 'gamification.read')) return forbid('gamification.read');
      const g = app.gifts.get(T, r[1]);
      return g ? ok({ gift: g, stats: app.gifts.stats(T).find((x) => x.id === r![1]), assignments: app.gifts.assignments(T, r[1]).slice(0, 500) }) : { status: 404, body: { error: 'not_found', message: 'Regalo inexistente' } };
    }
    if ((r = m(/^POST \/gifts\/([\w-]+)\/(submit|approve|close)$/))) {
      const [, id, action] = r;
      const perm = action === 'submit' ? 'journeys.submit' : action === 'approve' ? 'journeys.approve' : 'journeys.close';
      if (!can(actor, perm)) return forbid(perm);
      if (!app.gifts.get(T, id)) return { status: 404, body: { error: 'not_found', message: 'Regalo inexistente' } };
      return ok(action === 'submit' ? app.gifts.submit(actor, id) : action === 'approve' ? app.gifts.approve(actor, id) : app.gifts.close(actor, id, String(req.body.reason ?? '')));
    }
    // ───────── Concursos (backoffice) ─────────
    if (r0 === 'GET /contests') {
      if (!can(actor, 'gamification.read')) return forbid('gamification.read');
      return ok({ as_of: app.clock.now().toISOString(), provider: app.contests.provider, items: app.contests.stats(T), disqualify_codes: DISQUALIFY_CODES });
    }
    if (r0 === 'POST /contests') {
      if (!can(actor, 'journeys.draft')) return forbid('journeys.draft');
      return ok(app.contests.saveDraft(actor, req.body as never), 201);
    }
    if ((r = m(/^GET \/contests\/([\w-]+)$/))) {
      if (!can(actor, 'gamification.read')) return forbid('gamification.read');
      const c = app.contests.get(T, r[1]);
      if (!c) return { status: 404, body: { error: 'not_found', message: 'Concurso inexistente' } };
      // la semilla del sorteo no sale de la base hasta que se sortea
      return ok({ contest: c, entries: app.contests.entries(T, r[1]).slice(0, 1000), stats: app.contests.stats(T).find((x) => x.id === r![1]) });
    }
    if ((r = m(/^POST \/contests\/([\w-]+)\/(submit|approve|close|draw|approve-winners|cancel)$/))) {
      const [, id, action] = r;
      const perm = action === 'submit' ? 'journeys.submit' : action === 'approve' || action === 'approve-winners' ? 'journeys.approve' : action === 'cancel' ? 'journeys.close' : 'journeys.submit';
      if (!can(actor, perm)) return forbid(perm);
      if (!app.contests.get(T, id)) return { status: 404, body: { error: 'not_found', message: 'Concurso inexistente' } };
      return ok(action === 'submit' ? app.contests.submit(actor, id) : action === 'approve' ? app.contests.approve(actor, id) : action === 'close' ? app.contests.close(actor, id)
        : action === 'draw' ? app.contests.drawWinners(actor, id) : action === 'approve-winners' ? app.contests.approveWinners(actor, id) : app.contests.cancel(actor, id, String(req.body.reason ?? '')));
    }
    if ((r = m(/^POST \/contests\/([\w-]+)\/winners$/))) {
      if (!can(actor, 'journeys.submit')) return forbid('journeys.submit');
      if (!app.contests.get(T, r[1])) return { status: 404, body: { error: 'not_found', message: 'Concurso inexistente' } };
      return ok(app.contests.selectWinners(actor, r[1], (req.body.winners ?? []) as never));
    }
    if ((r = m(/^POST \/contests\/([\w-]+)\/entries\/([\w-]+)\/(disqualify|reinstate)$/))) {
      if (!can(actor, 'journeys.submit')) return forbid('journeys.submit');
      if (!app.contests.get(T, r[1])) return { status: 404, body: { error: 'not_found', message: 'Concurso inexistente' } };
      return ok(r[3] === 'disqualify' ? app.contests.disqualify(actor, r[1], r[2], String(req.body.code ?? ''), String(req.body.reason ?? '')) : app.contests.reinstate(actor, r[1], r[2], String(req.body.reason ?? '')));
    }
    if ((r = m(/^GET \/contests\/([\w-]+)\/draw-proof$/))) {
      if (!can(actor, 'gamification.read')) return forbid('gamification.read');
      if (!app.contests.get(T, r[1])) return { status: 404, body: { error: 'not_found', message: 'Concurso inexistente' } };
      return ok(app.contests.verifyDraw(T, r[1]));
    }
    if (r0 === 'GET /achievements/catalog') {
      if (!can(actor, 'gamification.read')) return forbid('gamification.read');
      return ok(ACHIEVEMENTS.map((a) => ({ id: a.id, icon: a.icon, metric: a.metric, name: a.name, description: a.description, levels: a.levels })));
    }
    if (r0 === 'GET /gamification/share-metrics') {
      if (!can(actor, 'analytics.read')) return forbid('analytics.read');
      return ok(app.achievements.shareMetrics(T));
    }
    // ───────── Jugador: retos, logros, alias, tarjetas y tiempo real ─────────
    // en producción lo llama el backend del sitio con una llave de servicio (players:write) y el id del jugador de su sesión
    const playerCtx = (player: string): { prof: NonNullable<ReturnType<typeof app.ingestor.get>>; locale: 'es' | 'en' | 'pt' } | ApiResponse => {
      if (!can(actor, 'gamification.player')) return forbid('gamification.player');
      const prof = app.ingestor.get(T, player);
      if (!prof) return { status: 404, body: { error: 'not_found', message: `No existe el jugador ${player} en ${T}` } };
      return { prof, locale: (['es', 'en', 'pt'].includes(prof.locale?.value ?? '') ? prof.locale!.value : 'es') as 'es' | 'en' | 'pt' };
    };
    const isResp = (x: unknown): x is ApiResponse => !!x && typeof x === 'object' && 'status' in x;
    if ((r = m(/^GET \/players\/([\w-]+)\/challenges$/))) {
      const c = playerCtx(r[1]); if (isResp(c)) return c;
      return ok(app.challenges.playerView(T, r[1]));
    }
    if ((r = m(/^POST \/players\/([\w-]+)\/challenges\/([\w-]+)\/(enroll|leave|preferences)$/))) {
      const c = playerCtx(r[1]); if (isResp(c)) return c;
      if (!app.challenges.get(T, r[2])) return { status: 404, body: { error: 'not_found', message: 'Reto inexistente' } };
      return ok(r[3] === 'enroll' ? app.challenges.enroll(T, r[1], r[2], req.body.notify === true) : r[3] === 'leave' ? app.challenges.leave(T, r[1], r[2]) : app.challenges.setNotify(T, r[1], r[2], req.body.notify === true));
    }
    if ((r = m(/^GET \/players\/([\w-]+)\/hub$/))) {
      const c = playerCtx(r[1]); if (isResp(c)) return c;
      const season = app.loyalty.program(T, c.prof.brand_id)?.season ?? 'sin-temporada';
      return ok({ season, pass: app.seasonPass.view(T, r[1], season), tickets: { balance: app.tickets.balance(T, r[1]), recent: app.tickets.ledger(T, r[1]).slice(-8).reverse(), blocked: app.tickets.blocked(T, r[1]) }, medals: app.medals.album(T, r[1]),
        level: app.loyalty.program(T, c.prof.brand_id) ? app.loyalty.progress(T, c.prof.brand_id, r[1]) : null,
        ticket_tournaments: app.games.tournaments(T).filter((t) => t.status === 'active' && t.entry_tickets && t.brand_id === c.prof.brand_id).map((t) => ({ id: t.id, name: t.name, entry_tickets: t.entry_tickets, ends_at: t.ends_at, enrolled: app.games.isEnrolled(T, r![1], t.id) })) });
    }
    if ((r = m(/^POST \/players\/([\w-]+)\/pass\/([\w-]+)\/claim$/))) {
      const c = playerCtx(r[1]); if (isResp(c)) return c;
      const season = app.loyalty.program(T, c.prof.brand_id)?.season ?? 'sin-temporada';
      return ok(app.seasonPass.claim(T, r[1], season, Number(r[2])));
    }
    if ((r = m(/^GET \/players\/([\w-]+)\/wheels$/))) {
      const c = playerCtx(r[1]); if (isResp(c)) return c;
      return ok(app.games.games(T).filter((g) => g.kind === 'wheel' && g.status === 'active' && g.brand_id === c.prof.brand_id).map((g) => app.games.playerWheel(T, g.id, r![1])));
    }
    if ((r = m(/^POST \/players\/([\w-]+)\/wheels\/([\w-]+)\/spin$/))) {
      const c = playerCtx(r[1]); if (isResp(c)) return c;
      if (!app.games.game(T, r[2])) return { status: 404, body: { error: 'not_found', message: 'Ruleta inexistente' } };
      if (!/^[\w-]{6,64}$/.test(String(req.body.request_id ?? ''))) return { status: 422, body: { error: 'invalid_request', message: 'request_id obligatorio (6 a 64 caracteres): evita girar dos veces por un reintento.' } };
      const s = app.games.spin(T, r[2], r[1], String(req.body.request_id), { useTickets: req.body.use_tickets === true });
      return ok({ spin: s, wheel: app.games.playerWheel(T, r[2], r[1]), tickets: app.tickets.balance(T, r[1]) });
    }
    if ((r = m(/^GET \/players\/([\w-]+)\/leaderboards$/))) {
      const c = playerCtx(r[1]); if (isResp(c)) return c;
      const open = app.games.tournaments(T).filter((t) => t.status === 'active' && t.enrollment === 'opt_in' && t.brand_id === c.prof.brand_id && !app.games.isEnrolled(T, r![1], t.id)).map((t) => ({ id: t.id, name: t.name, ends_at: t.ends_at }));
      return ok({ boards: app.leaderboards.forPlayer(T, r[1], app.loyalty.program(T, c.prof.brand_id)?.season), hidden: app.leaderboards.isHidden(T, r[1]), open_tournaments: open });
    }
    if ((r = m(/^GET \/players\/([\w-]+)\/leaderboards\/(tournament|challenge|season)\/([\w-]+)$/))) {
      const c = playerCtx(r[1]); if (isResp(c)) return c;
      return ok(app.leaderboards.board(T, r[2] as never, r[3], { viewer: r[1], page: Number(req.query.get('page')) || 1, size: Number(req.query.get('size')) || 10 }));
    }
    if ((r = m(/^POST \/players\/([\w-]+)\/leaderboard-visibility$/))) {
      const c = playerCtx(r[1]); if (isResp(c)) return c;
      return ok(app.leaderboards.setHidden(T, r[1], req.body.hidden === true));
    }
    if ((r = m(/^POST \/players\/([\w-]+)\/tournaments\/([\w-]+)\/enroll$/))) {
      const c = playerCtx(r[1]); if (isResp(c)) return c;
      if (!app.games.tournament(T, r[2])) return { status: 404, body: { error: 'not_found', message: 'Torneo inexistente' } };
      return ok(app.games.enrollTournament(T, r[1], r[2]));
    }
    if ((r = m(/^GET \/players\/([\w-]+)\/contests$/))) {
      const c = playerCtx(r[1]); if (isResp(c)) return c;
      return ok(app.contests.playerView(T, r[1], (p) => app.leaderboards.display(T, p).display));
    }
    if ((r = m(/^POST \/players\/([\w-]+)\/contests\/([\w-]+)\/enter$/))) {
      const c = playerCtx(r[1]); if (isResp(c)) return c;
      if (!app.contests.get(T, r[2])) return { status: 404, body: { error: 'not_found', message: 'Concurso inexistente' } };
      return ok(app.contests.enter(T, r[1], r[2], { answer: req.body.answer === undefined ? undefined : String(req.body.answer), accept_rules: req.body.accept_rules === true }));
    }
    if ((r = m(/^GET \/players\/([\w-]+)\/gifts$/))) {
      const c = playerCtx(r[1]); if (isResp(c)) return c;
      return ok(app.gifts.mine(T, r[1]));
    }
    if ((r = m(/^POST \/players\/([\w-]+)\/gifts\/([\w-]+)\/claim$/))) {
      const c = playerCtx(r[1]); if (isResp(c)) return c;
      if (!app.gifts.mine(T, r[1]).some((g) => g.gift_id === r![2])) return { status: 404, body: { error: 'not_found', message: 'No tienes ese regalo.' } };
      return ok(app.gifts.claim(T, r[1], r[2]));
    }
    if ((r = m(/^GET \/players\/([\w-]+)\/achievements$/))) {
      const c = playerCtx(r[1]); if (isResp(c)) return c;
      return ok({ achievements: app.achievements.mine(T, c.prof.brand_id, r[1], c.locale), alias: app.achievements.alias(T, r[1]), links: app.achievements.links(T, r[1]) });
    }
    if ((r = m(/^POST \/players\/([\w-]+)\/alias$/))) {
      const c = playerCtx(r[1]); if (isResp(c)) return c;
      return ok(app.achievements.setAlias(T, r[1], String(req.body.alias ?? ''), req.body.show_on_cards === true));
    }
    if ((r = m(/^POST \/players\/([\w-]+)\/achievements\/([\w-]+)\/card$/))) {
      const c = playerCtx(r[1]); if (isResp(c)) return c;
      return ok(app.achievements.card(T, c.prof.brand_id, r[1], r[2], c.locale));
    }
    if ((r = m(/^POST \/players\/([\w-]+)\/achievements\/([\w-]+)\/share-link$/))) {
      const c = playerCtx(r[1]); if (isResp(c)) return c;
      if (req.body.confirm !== true) return { status: 422, body: { error: 'confirmation_required', message: 'Compartir es una decisión del jugador: confirma que quieres crear un enlace público.' } };
      const l = app.achievements.createLink(T, c.prof.brand_id, r[1], r[2]);
      app.medals.award(T, r[1], 'compartir');
      return ok({ ...l, url: `/api/public/share/${l.id}` });
    }
    if ((r = m(/^POST \/players\/([\w-]+)\/share-links\/([A-Za-z0-9_-]+)\/revoke$/))) {
      const c = playerCtx(r[1]); if (isResp(c)) return c;
      return ok(app.achievements.revokeLink(T, r[1], r[2]));
    }
    if ((r = m(/^POST \/players\/([\w-]+)\/share-events$/))) {
      const c = playerCtx(r[1]); if (isResp(c)) return c;
      const type = String(req.body.type) as 'share_click' | 'download' | 'post_confirmed';
      if (!['share_click', 'download', 'post_confirmed'].includes(type)) return { status: 422, body: { error: 'invalid_type', message: 'Tipo de interacción inválido.' } };
      app.achievements.track(T, r[1], type, String(req.body.achievement_id ?? ''), req.body.evidence as never);
      return ok({ recorded: type });
    }
    if ((r = m(/^GET \/players\/([\w-]+)\/realtime$/))) {
      const c = playerCtx(r[1]); if (isResp(c)) return c;
      return ok(app.realtime.since(T, r[1], Number(req.query.get('after')) || 0));
    }
    if (r0 === 'GET /failures') {
      if (!can(actor, 'failures.read')) return forbid('failures.read');
      const q = (k: string) => req.query.get(k) || undefined;
      const items = app.failures.list(T, { brand: q('brand'), journey: q('journey'), channel: q('channel'), status: q('status'), reason: q('reason'), from: q('from'), to: q('to'), include_resolved: req.query.get('resolved') === '1' });
      const tally = (f: (x: (typeof items)[number]) => string) => items.reduce<Record<string, number>>((a, x) => ((a[f(x)] = (a[f(x)] ?? 0) + 1), a), {});
      return ok({ as_of: app.clock.now().toISOString(), total: items.length, by_class: tally((x) => x.class), by_channel: tally((x) => x.channel), items: items.slice(0, 500), can_reprocess: can(actor, 'failures.reprocess') });
    }
    if ((r = m(/^GET \/failures\/([^/]+)$/))) {
      if (!can(actor, 'failures.read')) return forbid('failures.read');
      const f = app.failures.get(T, decodeURIComponent(r[1]));
      return f ? ok({ ...f, can_reprocess: can(actor, 'failures.reprocess') }) : { status: 404, body: { error: 'not_found', message: 'No existe esa falla en este tenant.' } };
    }
    if ((r = m(/^POST \/failures\/([^/]+)\/reprocess$/))) {
      if (!can(actor, 'failures.reprocess')) return forbid('failures.reprocess');
      const key = decodeURIComponent(r[1]);
      const f = app.failures.get(T, key);
      if (!f) return { status: 404, body: { error: 'not_found', message: 'No existe esa falla en este tenant.' } };
      if (req.body.confirm !== true) return { status: 422, body: { error: 'confirmation_required', message: f.external_effect } };
      return ok(await app.failures.reprocess(actor, key, String(req.body.reason ?? '')));
    }
    if ((r = m(/^GET \/journeys\/([\w-]+)\/runs$/))) {
      // seguimiento: instancias por estado y versión, supresiones con su motivo y fallas de entrega
      if (!can(actor, 'analytics.read')) return forbid('analytics.read');
      const id = r[1];
      const versions = app.registry.list(T).filter((j) => j.id === id);
      if (!versions.length) return { status: 404, body: { error: 'not_found', message: 'Recorrido inexistente' } };
      const inst = app.runtime.instances(T, { journey_id: id });
      const tally = (xs: string[]) => xs.reduce<Record<string, number>>((a, k) => ((a[k] = (a[k] ?? 0) + 1), a), {});
      const steps = inst.flatMap((i) => i.trace);
      const suppressed = steps.filter((t) => t.outcome === 'suppressed').flatMap((t) => t.decision?.reasons ?? ['sin_motivo']);
      return ok({
        journey_id: id,
        versions: versions.map((v) => ({ version: v.version, status: v.status, updated_at: v.updated_at })),
        total: inst.length,
        by_status: tally(inst.map((i) => i.status)),
        by_version: tally(inst.map((i) => `v${i.version}`)),
        sends: tally(steps.filter((t) => t.type === 'message').map((t) => t.outcome)),
        suppression_reasons: tally(suppressed),
        failures: steps.filter((t) => t.outcome === 'failed').length,
        as_of: app.clock.now().toISOString(),
      });
    }
    // ——— Simular el borrador del lienzo (sin guardarlo): camino seguido, por qué de cada rama, esperas y fallos ———
    if (r0 === 'POST /journeys/simulate-draft') {
      if (!can(actor, 'journeys.simulate')) return forbid('journeys.simulate');
      const d = req.body.definition as Partial<JourneyDefinition> | undefined;
      if (!d || !Array.isArray(d.nodes) || !d.trigger?.event_type) return { status: 422, body: { error: 'invalid_journey', message: 'Falta el recorrido (pasos y disparador).' } };
      const p = app.ingestor.get(T, String(req.body.player_id ?? ''));
      if (!p) return { status: 404, body: { error: 'not_found', message: 'Jugador de prueba inexistente en este tenant' } };
      const issues = reviewJourney(d as never, { template: (k) => app.channels.template(T, k), reward: (id) => { const it = app.rewards.item(T, id); return it && { approved: Boolean(it.approved_by) }; } });
      const structural = validateJourney(d as never);
      const blocking = issues.filter((i) => i.severity === 'error');
      if (structural.length) return ok({ status: 'blocked', trace: [], path: [], issues, blocking: blocking.length ? blocking : structural.map((code) => ({ code, message: code, severity: 'error', node: code.split(':')[1]?.split('->')[0] })), publishable: false });
      const def = { ...d, tenant_id: T, brand_id: d.brand_id ?? p.brand_id, version: 0, status: 'draft', created_by: actor.id, updated_at: app.clock.now().toISOString(), id: String(d.id ?? 'borrador') } as JourneyDefinition;
      const sim = simulateJourney(def, p, ev(T, p.player_id, def.trigger.event_type, (req.body.payload ?? SAMPLE_PAYLOAD[def.trigger.event_type] ?? {}) as never, app.clock.now().toISOString(), { source: 'simulator' }), { policy: app.policy, audit: new AuditLog(app.clock), clock: app.clock });
      const byId = new Map(def.nodes.map((n) => [n.id, n]));
      const REASON: Record<string, string> = { eligible: 'cumple la política', quiet_hours: 'horario silencioso: se difiere', frequency_cap: 'tope diario de marketing', no_policy_for_market: 'sin política para su mercado' };
      const why = (st: { node: string; type: string; outcome: string; decision?: { kind: string; reasons: string[]; defer_until?: string } }) => {
        const n = byId.get(st.node);
        if (st.type === 'enter') return `Entra por el evento ${def.trigger.event_type}.`;
        if (!n) return st.outcome;
        if (n.type === 'condition') return `Regla «${ruleText(n.rule as never)}»: ${st.outcome === 'true' || st.outcome === 'sí' ? 'se cumple → rama «sí»' : 'no se cumple → rama «no»'}.`;
        if (n.type === 'wait') { const h = n.duration_ms / 3_600_000; return `Espera ${h >= 24 ? `${+(h / 24).toFixed(1)} ${h === 24 ? 'día' : 'días'}` : h >= 1 ? `${+h.toFixed(1)} h` : `${Math.round(n.duration_ms / 60_000)} min`} (en la simulación se salta; en producción la instancia queda en pausa hasta entonces).`; }
        if (n.type === 'message') { const r = st.decision?.reasons ?? []; return st.decision?.kind === 'allow' ? `Se enviaría por ${n.channel} con «${n.template}». Si el canal falla, se reintenta y, si no se puede, va a la Cola de fallas sin repetir el envío.` : `No se enviaría por ${n.channel}: ${r.map((x) => REASON[x.split(':')[0]] ?? x).join(', ')}${st.decision?.defer_until ? ` (hasta ${st.decision.defer_until})` : ''}.`; }
        if (n.type === 'grant_reward') return st.decision?.kind === 'allow' ? `Se pediría la recompensa ${n.reward_id} al servicio de bonos (con clave de idempotencia; un resultado incierto se concilia antes de reintentar).` : `No se otorgaría la recompensa: ${(st.decision?.reasons ?? []).join(', ')}.`;
        if (n.type === 'split') return `Variante asignada: ${st.outcome}.`;
        if (n.type === 'exit') return 'Sale del recorrido.';
        return st.outcome;
      };
      const trace = sim.trace.map((t) => ({ ...t, explain: why(t as never) }));
      if (sim.status === 'held_out') trace.push({ at: app.clock.now().toISOString(), node: def.entry, type: 'enter', outcome: 'held_out', explain: `Este jugador cae en el grupo de control (${def.control_group_pct ?? 0} %): no recibe nada, así se mide el incremento. Prueba con otro jugador para ver el camino.` } as never);
      return ok({ status: sim.status, incentive: sim.incentive, trace, path: [...new Set(trace.map((t) => t.node))], issues, blocking, publishable: !blocking.length, note: 'Simulación sin efectos: no se envía, no se otorga nada y no queda en la auditoría.' });
    }
    if ((r = m(/^POST \/journeys\/([\w-]+)\/simulate$/))) {
      if (!can(actor, 'journeys.simulate')) return forbid('journeys.simulate');
      const def = app.registry.list(T).filter((j) => j.id === r![1]).at(-1);
      const p = app.ingestor.get(T, String(req.body.player_id));
      if (!def || !p) return { status: 404, body: { error: 'not_found', message: 'Recorrido o jugador inexistente' } };
      return ok(simulateJourney(def, p, ev(T, p.player_id, def.trigger.event_type, (req.body.payload ?? SAMPLE_PAYLOAD[def.trigger.event_type] ?? {}) as never, app.clock.now().toISOString(), { source: 'simulator' }), { policy: app.policy, audit: app.audit, clock: app.clock }));
    }
    if (r0 === 'POST /runtime/tick') {
      if (!can(actor, 'runtime.tick')) return forbid('runtime.tick');
      const hours = Number(req.body.advance_hours ?? 0);
      if (hours > 0) (app.clock as { advance?: (ms: number) => void }).advance?.(Math.min(hours, 72) * HOUR);
      for (const t of app.tenants) app.policy.markRgFeedSynced(t); // demo: latido del feed JR tras adelantar el reloj
      return ok({ processed: app.runtime.runDue(), now: app.clock.now().toISOString() });
    }
    if (r0 === 'POST /runtime/pause') {
      if (!can(actor, 'runtime.global_pause')) return forbid('runtime.global_pause');
      app.runtime.setGlobalPause(T, Boolean(req.body.paused), actor.id, String(req.body.reason ?? 'manual'));
      return ok({ global_pause: app.runtime.isGloballyPaused(T) });
    }
    if (r0 === 'GET /rewards') return ok({ catalog: app.rewards.catalog(T).map((i) => ({ ...i, budget: app.rewards.budget(T, i.id) })), grants: app.rewards.grants(T).slice(-50) });
    if (r0 === 'POST /rewards/reconcile') {
      if (!can(actor, 'rewards.reconcile')) return forbid('rewards.reconcile');
      return ok(app.rewards.reconcile(T));
    }
    if (r0 === 'GET /analytics/campaigns') {
      if (!can(actor, 'analytics.read')) return forbid('analytics.read');
      return ok(app.registry.live(T).filter((j) => j.purpose === 'marketing').map((j) => {
        const inst = app.runtime.instances(T, { journey_id: j.id });
        // conversión = depósito DESPUÉS de entrar y dentro de 14 días (no «alguna vez depositó»)
        const entered = (i: (typeof inst)[number]) => Date.parse(i.trace[0]?.at ?? '');
        const conv = (arm: string) => inst.filter((i) => i.arm === arm && [...(app.performance.fact(T, i.player_id)?.deposits.values() ?? [])].some((d) => d.at > entered(i) && d.at <= entered(i) + 14 * 24 * HOUR)).length;
        const cost = app.rewards.grants(T).filter((g) => g.status === 'confirmed' && g.idempotency_key.includes(`:${j.id}:`)).reduce((s, g) => s + g.value.amount_minor, 0);
        return report({ campaign: j.id, window: { from: j.updated_at, to: app.clock.now().toISOString() }, primary_metric: 'deposito_14d_tras_entrar', treatment: { n: inst.filter((i) => i.arm === 'treatment').length, conversions: conv('treatment') }, control: { n: inst.filter((i) => i.arm === 'control').length, conversions: conv('control') }, cost_minor: cost, currency: 'COP' });
      }));
    }
    if (r0 === 'GET /analytics/journey-impact') {
      if (!can(actor, 'analytics.read')) return forbid('analytics.read');
      const windowDays = Math.min(60, Math.max(3, Number(req.query.get('window') ?? 14)));
      const live = app.registry.live(T).filter((j) => j.purpose === 'marketing');
      const names = new Map(live.map((j) => [j.id, j.name]));
      const entries = app.runtime.instances(T).filter((i) => names.has(i.journey_id) && (i.arm === 'control' || i.status !== 'blocked_overlap')).map((i) => ({ journey_id: i.journey_id, player_id: i.player_id, arm: i.arm, at: Date.parse(i.trace[0]?.at ?? '') }));
      const grants = app.rewards.grants(T).filter((g) => g.status === 'confirmed');
      const costBy = (id: string) => grants.filter((g) => g.idempotency_key.includes(`:${id}:`)).reduce((s, g) => s + g.value.amount_minor, 0);
      const rows = journeyImpact(entries, (p) => app.performance.fact(T, p), { now: app.clock.now().getTime(), windowDays, taxRate: app.performance.financeDefinition(T).gaming_tax_rate, costByJourney: costBy });
      const rewardOf = (id: string) => live.find((j) => j.id === id)?.nodes.filter((n) => n.type === 'grant_reward').map((n) => (n as { reward_id: string }).reward_id) ?? [];
      const out = rows.map((r) => ({ ...r, name: names.get(r.journey_id) ?? r.journey_id, rewards: rewardOf(r.journey_id) }));
      const rewards = [...new Set(out.flatMap((r) => r.rewards))].map((rid) => { const js = out.filter((r) => r.rewards.includes(rid) && r.lift.incremental_ngr_minor !== null); const cost = js.reduce((s, r) => s + r.cost_minor, 0); const inc = js.reduce((s, r) => s + (r.lift.incremental_ngr_minor ?? 0), 0);
        return { reward_id: rid, journeys: js.map((r) => r.journey_id), cost_minor: cost, incremental_ngr_minor: js.length ? inc : null, ngr_per_cost: js.length && cost ? inc / cost : null, reliable: js.length > 0 && js.every((r) => r.lift.reliable) }; });
      if (req.query.get('format') === 'csv') return { status: 200, contentType: 'text/csv; charset=utf-8', filename: 'impacto-recorridos.csv', body: toCsv(['recorrido', 'nombre', 'ventana_dias', 'tratados', 'control', 'deposito_trat', 'deposito_ctrl', 'ngr_jugador_trat', 'ngr_jugador_ctrl', 'incremento_ngr_jugador', 'ic95_bajo', 'ic95_alto', 'incremento_total', 'costo', 'roi', 'confiable'],
        out.map((r) => [r.journey_id, r.name, r.window_days, r.treatment.n, r.control.n, r.treatment.deposit_rate.toFixed(4), r.control.deposit_rate.toFixed(4), r.treatment.ngr_per_player_minor / 100, r.control.ngr_per_player_minor / 100, r.lift.ngr_per_player_minor === null ? null : r.lift.ngr_per_player_minor / 100, r.lift.ngr_ci95_minor ? r.lift.ngr_ci95_minor[0] / 100 : null, r.lift.ngr_ci95_minor ? r.lift.ngr_ci95_minor[1] / 100 : null, r.lift.incremental_ngr_minor === null ? null : r.lift.incremental_ngr_minor / 100, r.cost_minor / 100, r.roi === null ? null : r.roi.toFixed(3), r.lift.reliable])) };
      return ok({ window_days: windowDays, journeys: out, rewards, note: `Resultados medidos después de entrar al recorrido y durante ${windowDays} días, contra el grupo de control. NGR = apuestas − premios − impuesto − bonos de la ventana. Solo cuentan entradas con la ventana cumplida.` });
    }
    if (r0 === 'GET /analytics/sources') {
      if (!can(actor, 'performance.read')) return forbid('performance.read');
      const days = Math.min(90, Math.max(7, Number(req.query.get('days')) || 30));
      const now = app.clock.now().getTime();
      const preds = app.models(T).predictions;
      const abuse = new Set(app.abuseAll(T).filter((a) => a.tier !== 'ok').map((a) => a.player_id));
      const rg = new Set(app.risk.cases(T).map((c) => c.player_id));
      const from = new Date(now - days * 24 * HOUR).toISOString().slice(0, 10);
      const q = sourceQuality({ facts: app.performance.playerFacts(T), now, days, predictedValue: (p) => preds.get(p)?.value_30d_minor, abuseFlag: (p) => abuse.has(p), rgCase: (p) => rg.has(p), spend: (c) => app.performance.spendSince(T, c, from), name: (c) => app.performance.campaignMeta(T, c) });
      if (req.query.get('format') === 'csv') return { status: 200, contentType: 'text/csv; charset=utf-8', filename: 'calidad-fuentes.csv', body: toCsv(['fuente', 'canal', 'registros', 'ftd', 'tasa_ftd', 'valor_previsto_30d', 'activos_d7', 'abuso', 'riesgo_jr', 'inversion', 'costo_por_ftd', 'valor_sobre_cpa', 'veredicto', 'motivos'],
        q.sources.map((s) => [s.name, s.channel, s.registrations, s.ftd, s.ftd_rate.toFixed(4), s.predicted_value_30d_minor === null ? null : s.predicted_value_30d_minor / 100, s.d7_active_rate === null ? null : s.d7_active_rate.toFixed(4), s.abuse_share.toFixed(4), s.rg_share.toFixed(4), s.spend_minor / 100, s.cost_per_ftd_minor === null ? null : s.cost_per_ftd_minor / 100, s.value_to_cpa === null ? null : s.value_to_cpa.toFixed(2), s.verdict, s.reasons.join('; ')])) };
      return ok({ days, ...q, note: 'Calidad temprana de los jugadores que trae cada fuente, comparada con el promedio del período. El valor previsto viene del modelo de valor a 30 días; «valor sobre CPA» < 1 indica que la fuente no se paga con lo previsto.' });
    }
    if (r0 === 'GET /performance') {
      if (!can(actor, 'performance.read')) return forbid('performance.read');
      const days = Math.min(365, Math.max(1, Number(req.query.get('days')) || 30));
      return ok(app.performanceReport(T, days, brand));
    }
    if (r0 === 'GET /performance/payback') {
      if (!can(actor, 'performance.read')) return forbid('performance.read');
      const weeks = Math.min(26, Math.max(1, Number(req.query.get('weeks') ?? 12)));
      return ok(app.performance.payback(T, { to: app.clock.now(), weeks, ...(brand ? { brand } : {}) }));
    }
    if (r0 === 'GET /kpi-alerts') {
      if (!can(actor, 'alerts.read')) return forbid('alerts.read');
      return ok({ as_of: app.clock.now().toISOString(), config: app.alertCenter.config(T), alerts: app.kpiAlerts(T) });
    }
    if ((r = m(/^POST \/kpi-alerts\/([\w:.-]+)\/ack$/))) {
      if (!can(actor, 'alerts.ack')) return forbid('alerts.ack');
      const id = r[1];
      if (!app.kpiAlerts(T).some((a) => a.id === id)) return { status: 404, body: { error: 'not_found', message: 'La alerta ya no está activa' } };
      const at = app.clock.now().toISOString();
      app.alertCenter.acknowledge(T, id, actor.id, at, req.body.note ? String(req.body.note).slice(0, 280) : undefined);
      app.audit.record(T, actor.id, 'kpi_alert.acknowledged', id, { note: req.body.note ?? null });
      return ok({ id, acknowledged: { by: actor.id, at } });
    }
    // ——— Resumen ejecutivo, diccionario de KPIs, oportunidades y Centro de acciones ———
    if (r0 === 'GET /executive/summary' || r0 === 'GET /kpis/dictionary' || r0 === 'GET /opportunities') {
      if (!can(actor, 'executive.read')) return forbid('executive.read');
      const days = Math.min(180, Math.max(7, Number(req.query.get('days')) || 30));
      const ex = app.executive(T, days, brand);
      const focus = focusFor(actor.roles);
      // soporte no ve cifras financieras ni de marketing: solo operación y cumplimiento
      const finance = can(actor, 'performance.read');
      const kpis = finance ? ex.kpis : ex.kpis.filter((k) => focus.kpis.includes(k.id));
      if (r0 === 'GET /kpis/dictionary') {
        if (req.query.get('format') === 'csv') return { status: 200, contentType: 'text/csv; charset=utf-8', filename: 'diccionario-kpis.csv', body: toCsv(['id', 'kpi', 'definicion', 'formula', 'fuente', 'periodo', 'unidad', 'objetivo', 'actual', 'anterior', 'variacion', 'tendencia', 'confianza', 'estado', 'motivo_bloqueo', 'responsable'],
          kpis.map((k) => [k.id, k.name, k.definition, k.formula, k.source, k.period, k.unit, k.target, k.current, k.previous, k.variance, k.trend, k.confidence, k.status, k.blocked_reason ?? null, k.owner])) };
        return ok({ as_of: ex.inputs.now.toISOString(), currency: ex.inputs.current.currency, days, finance_definition: ex.inputs.current.finance_definition, kpis });
      }
      const opps = finance ? ex.opportunities : ex.opportunities.filter((o) => ['operational_efficiency', 'compliance', 'data_quality', 'customer_experience'].includes(o.category));
      if (r0 === 'GET /opportunities') return ok({ as_of: ex.inputs.now.toISOString(), days, items: opps });
      const byId = new Map(ex.kpis.map((k) => [k.id, k]));
      const order = new Map(focus.components.map((c, i) => [c, i]));
      const health = { ...ex.health, components: ex.health.components.filter((c) => order.has(c.id)).sort((a, b) => order.get(a.id)! - order.get(b.id)!) };
      const acts = app.actions.list(T, app.clock.now());
      return ok({
        as_of: ex.inputs.now.toISOString(), days, brand: brand ?? null, currency: ex.inputs.current.currency, window: ex.inputs.current.window,
        focus: { role: focus.role, label: focus.label }, health: finance ? health : { ...health, score: null, grade: 'Sin datos', note: 'El puntaje global incluye finanzas y marketing, que tu rol no ve.' },
        headline: focus.kpis.map((id) => byId.get(id)).filter((k) => k !== undefined),
        alerts: { open: ex.inputs.alerts.filter((a) => !a.acknowledged).length, critical: ex.inputs.alerts.filter((a) => a.severity === 'critical' && !a.acknowledged).length },
        opportunities: { total: opps.length, p1: opps.filter((o) => o.priority === 'P1').length, top: opps.slice(0, 3) },
        actions: { open: acts.filter((a) => a.status !== 'resolved').length, overdue: acts.filter((a) => a.overdue).length, resolved: acts.filter((a) => a.status === 'resolved').length },
        data_quality: { blocked_kpis: ex.kpis.filter((k) => k.status === 'blocked').map((k) => k.name), insufficient: ex.kpis.filter((k) => k.status === 'insufficient_sample').map((k) => k.name), ...ex.inputs.current.data_quality },
      });
    }
    // ——— Siguiente acción recomendada: se calcula con los datos que el usuario ya puede ver en ese reporte ———
    if (r0 === 'GET /recommendations' || r0 === 'POST /recommendations') {
      if (!can(actor, 'executive.read')) return forbid('executive.read');
      const report = String(req.query.get('report') ?? req.body?.report ?? '');
      const days = Math.min(180, Math.max(7, Number(req.query.get('days') ?? req.body?.days) || 30));
      let segment: unknown = req.body?.segment ?? null;
      if (!segment && req.query.get('segment')) { try { segment = JSON.parse(String(req.query.get('segment'))); } catch { return { status: 422, body: { error: 'invalid_segment', message: 'segment debe ser JSON' } }; } }
      const filters: Record<string, string> = {};
      for (const [k, v] of req.query.entries()) if (!['report', 'days', 'segment', 'brand'].includes(k)) filters[k] = String(v).slice(0, 200);
      const c: RecContext = { days, brand: brand ?? null, segment, filters };
      // los datos se piden por el mismo router: hereda permisos, tenant y marca
      const need = async (method: string, path: string, body: Record<string, unknown> = {}) => {
        const [pth, qs = ''] = path.split('?');
        const q = new URLSearchParams(qs); if (brand) q.set('brand', brand);
        const x = await route(app, { ...req, method, path: pth, query: q, body }, { actor: opts.actor ?? actor, ss1: opts.ss1 });
        if (x.status >= 400) throw Object.assign(new Error('sub'), { res: x });
        return x.body as any; // eslint-disable-line @typescript-eslint/no-explicit-any
      };
      const sub = (m0: string, p: string, b?: Record<string, unknown>) => need(m0, p, b);
      let recs: Recommendation[];
      try {
        if (report === 'tower') { const ex = await sub('GET', `/executive/summary?days=${days}`); recs = recTower(c, { opportunities: ex.opportunities.top, blocked_kpis: ex.data_quality.blocked_kpis }); } // el resumen ya trae las prioritarias
        else if (report === 'kpis') recs = recKpis(c, { kpis: (await sub('GET', `/kpis/dictionary?days=${days}`)).kpis });
        else if (report === 'gamification') recs = recMissions(c, { missions: (await sub('GET', '/gamification/missions')).missions });
        else if (report === 'failures') recs = recFailures(c, await sub('GET', '/failures' + (filters.channel ? `?channel=${encodeURIComponent(filters.channel)}` : '')));
        else if (report === 'analytics') { const ji = await sub('GET', '/analytics/journey-impact'); const ch = await sub('GET', '/channels/status'); recs = recAnalytics(c, { journeys: ji.journeys, channels: ch.channels }); }
        else if (report === 'segments') {
          if (!segment || typeof segment !== 'object') return { status: 422, body: { error: 'segment_required', message: 'Indica el segmento (reglas y exclusiones).' } };
          const sg = segment as { rules?: unknown; exclusions?: unknown };
          recs = recSegment(c, await sub('POST', '/segments/preview', { rules: sg.rules ?? segment, ...(sg.exclusions ? { exclusions: sg.exclusions } : {}) }));
        } else return { status: 422, body: { error: 'invalid_report', message: 'report debe ser tower, kpis, gamification, failures, analytics o segments' } };
      } catch (e) { const res = (e as { res?: { status: number; body: unknown } }).res; if (res) return res as never; throw e; }
      // el acceso directo solo se ofrece si el rol puede usarlo; si no, se dice quién puede
      const items = recs.map((x) => {
        const perm = CTA_PERMISSION[x.cta.kind]; const p = typeof perm === 'function' ? perm(x.cta.tab) : perm;
        const tabOk = !TAB_PERMISSION[x.action.where.tab] || can(actor, TAB_PERMISSION[x.action.where.tab]);
        return { ...x, action: { ...x.action, who_label: x.action.who.map(roleLabel), you_can: tabOk }, cta: { ...x.cta, allowed: can(actor, p), requires: p, who_can: (PERMISSIONS[p] ?? []).map(roleLabel) } };
      });
      return ok({ as_of: app.clock.now().toISOString(), report, context: c, items });
    }
    if (r0 === 'GET /actions') {
      if (!can(actor, 'actions.read')) return forbid('actions.read');
      const items = app.actions.list(T, app.clock.now(), { status: req.query.get('status') || undefined, owner: req.query.get('owner') || undefined, player: req.query.get('player') || undefined, source: req.query.get('source') || undefined });
      if (req.query.get('format') === 'csv') return { status: 200, contentType: 'text/csv; charset=utf-8', filename: 'acciones.csv', body: toCsv(['id', 'titulo', 'severidad', 'kpi', 'estado', 'responsable', 'creada', 'vence_sla', 'vencida', 'kpi_antes', 'kpi_despues', 'resultado', 'origen', 'jugador', 'vence', 'resultado_registrado'],
        items.map((a) => [a.id, a.title, a.severity, a.kpi, a.status, a.owner, a.created_at, a.sla_due, a.overdue ? 'si' : 'no', a.outcome.kpi_before, a.outcome.kpi_after, a.outcome.note, a.source.type, a.context?.player_id ?? null, a.due_at, a.outcome.result])) };
      return ok({ as_of: app.clock.now().toISOString(), items });
    }
    if (r0 === 'POST /actions') {
      if (!can(actor, 'actions.manage')) return forbid('actions.manage');
      // seguimiento de una persona: título, responsable y vencimiento los escribe quien lo crea; el servidor valida por campo
      if (req.body.kind === 'followup') {
        try {
          const idem = String(req.headers['idempotency-key'] ?? req.body.idempotency_key ?? '').slice(0, 120) || null;
          const { item, created } = app.actions.createFollowup(T, actor.id, app.clock.now(), req.body as FollowupInput, idem, (id) => !!app.ingestor.get(T, id));
          if (created) app.audit.record(T, actor.id, 'action.created', item.id, { source: item.source, owner: item.owner, due_at: item.due_at, context: item.context });
          return ok({ item, created }, created ? 201 : 200);
        } catch (e) {
          if (e instanceof FollowupValidation) return { status: 422, body: { error: 'validation', message: e.message, fields: e.fields } };
          throw e;
        }
      }
      // el contenido lo arma el servidor desde la alerta u oportunidad vigente: el cliente solo indica el origen
      const type = String(req.body.source ?? ''), ref = String(req.body.ref ?? '');
      const ex = app.executive(T, 30, brand);
      const kpiValue = (id: string) => ex.kpis.find((k) => k.id === id)?.current ?? null;
      const SEV: Record<string, ActionSeverity> = { critical: 'critical', serious: 'high', warning: 'medium' };
      let draft;
      if (type === 'kpi_alert') {
        const a = ex.inputs.alerts.find((x) => x.id === ref);
        if (!a) return { status: 404, body: { error: 'not_found', message: 'La alerta ya no está activa' } };
        const o = ex.opportunities.find((x) => x.source.type === 'kpi_alert' && x.source.ref === ref);
        draft = { source: { type: 'kpi_alert' as const, ref }, title: a.title, what: a.detail, severity: SEV[a.severity] ?? 'medium', kpi: o?.success_kpi ?? a.rule, hypothesis: o?.risk ?? 'Por investigar', evidence: [a.detail, `Ventana: ${a.window}`, `Umbral: ${a.threshold}`], recommended_action: a.action, owner: o?.owner ?? null, kpi_before: kpiValue(o?.success_kpi ?? '') };
      } else if (type === 'opportunity') {
        const o = ex.opportunities.find((x) => x.id === ref);
        if (!o) return { status: 404, body: { error: 'not_found', message: 'La oportunidad ya no está vigente' } };
        draft = { source: { type: 'opportunity' as const, ref }, title: o.problem, what: o.problem, severity: (o.priority === 'P1' ? 'high' : o.priority === 'P2' ? 'medium' : 'opportunity') as ActionSeverity, kpi: o.success_kpi, hypothesis: o.impact.assumption ?? o.impact.text, evidence: o.evidence, recommended_action: o.recommended_action, owner: o.owner, kpi_before: kpiValue(o.success_kpi) };
      } else return { status: 422, body: { error: 'invalid_source', message: 'source debe ser kpi_alert u opportunity' } };
      const ctx = req.body.context && typeof req.body.context === 'object' ? app.actions.context(req.body.context) : null;
      const { item, created } = app.actions.create(T, actor.id, app.clock.now(), { ...draft, context: ctx });
      if (created) app.audit.record(T, actor.id, 'action.created', item.id, { source: item.source, severity: item.severity });
      return ok({ item, created }, created ? 201 : 200);
    }
    if ((r = m(/^POST \/actions\/([\w-]+)\/(transition|assign)$/))) {
      if (!can(actor, 'actions.manage')) return forbid('actions.manage');
      try {
        const now = app.clock.now();
        if (r[2] === 'assign') {
          const item = app.actions.assign(T, r[1], actor.id, now, String(req.body.owner ?? ''));
          app.audit.record(T, actor.id, 'action.assigned', item.id, { owner: item.owner });
          return ok(item);
        }
        const cur = app.actions.get(T, r[1]);
        const kpiNow = cur ? app.executive(T, 30, brand).kpis.find((k) => k.id === cur.kpi)?.current ?? null : null;
        const item = app.actions.transition(T, r[1], actor.id, now, String(req.body.to ?? '') as ActionStatus, req.body.note === undefined ? undefined : String(req.body.note), kpiNow, req.body.result === undefined ? undefined : String(req.body.result));
        app.audit.record(T, actor.id, `action.${item.status}`, item.id, { note: req.body.note ?? null, result: item.outcome.result });
        return ok(item);
      } catch (e) {
        if (e instanceof ActionError) return { status: e.code === 'not_found' ? 404 : 422, body: { error: e.code, message: e.message } };
        throw e;
      }
    }
    if (r0 === 'PUT /kpi-alerts/config') {
      if (!can(actor, 'alerts.configure')) return forbid('alerts.configure');
      try {
        const next = app.alertCenter.setConfig(T, req.body as never);
        app.audit.record(T, actor.id, 'kpi_alert.config_changed', T, req.body);
        return ok(next);
      } catch (e) { return { status: 422, body: { error: 'invalid_config', message: (e as Error).message } }; }
    }
    if (r0 === 'GET /integration/ss1/theme') {
      if (!opts.ss1) return { status: 409, body: { error: 'not_integrated', message: 'Sin token del admin se usa el tema por defecto de SS1.' } };
      const hit = THEME_CACHE.get(T);
      if (hit && hit.until > Date.now()) return ok(hit.body);
      const client = new Ss1Client({ apiBase: opts.ss1.apiBase, token: opts.ss1.token, fetchImpl: opts.ss1.fetchImpl, retries: 1 });
      let parsed: { primary?: string; logo?: string } = {};
      try { parsed = parseThemeConfig(await client.get('/admin/theme-config')); } catch { /* sin tema del operador: valores de SS1 */ }
      const body = { ...deriveBrandTokens(parsed.primary), logo: parsed.logo ?? null };
      THEME_CACHE.set(T, { until: Date.now() + 5 * 60_000, body });
      return ok(body);
    }
    if (r0 === 'POST /integration/ss1/sync' || r0 === 'GET /integration/ss1/trigger-catalog') {
      const perm = r0.startsWith('POST') ? 'integration.sync' : 'integration.read';
      if (!can(actor, perm)) return forbid(perm);
      if (!opts.ss1) return { status: 409, body: { error: 'not_integrated', message: 'Disponible solo con el CRM integrado a admin.syssoft1.com (token del admin).' } };
      const client = new Ss1Client({ apiBase: opts.ss1.apiBase, token: opts.ss1.token, fetchImpl: opts.ss1.fetchImpl });
      if (r0.startsWith('GET')) return ok({ triggers: mapTriggerCatalog(await client.get(SS1_ENDPOINTS.triggerCatalog)) });
      const asked = Array.isArray(req.body.connectors) ? req.body.connectors : CONNECTORS;
      // siempre en el orden de CONNECTORS: jugadores primero, para resolver el username de los movimientos de juego
      const wanted = CONNECTORS.filter((c) => asked.includes(c));
      const since = typeof req.body.since === 'string' && !Number.isNaN(Date.parse(req.body.since)) ? req.body.since : undefined;
      const ctx = { tenant_id: T, brand_id: String(req.body.brand_id ?? 'rumbawin'), usernames: new Map<string, string>() };
      const reports = [];
      // backfill (por defecto): sin recorridos ni bonos para hechos históricos; live: eventos nuevos con efectos
      const mode = req.body.mode === 'live' ? 'live' : 'backfill';
      for (const c of wanted as ConnectorName[]) reports.push(await runConnector(c, client, app.ingestor, ctx, connectorQuery(c, since), { replay: mode === 'backfill' }));
      app.audit.record(T, actor.id, 'integration.ss1_sync', T, { connectors: wanted, mode, since: since ?? null, reports: reports.map((r) => ({ c: r.connector, fetched: r.fetched, ingested: r.ingested, error: r.error ?? null })) });
      return ok({ mode, requests: client.requests, reports });
    }
    if (r0 === 'GET /audit') {
      if (!can(actor, 'audit.read')) return forbid('audit.read');
      return ok({ chain_valid: app.audit.verifyChain(), entries: app.audit.list(T).slice(-200) });
    }
    if (r0 === 'GET /copilot/tools') return ok(app.copilot.definitionsFor(copilotSession(actor)));
    if ((r = m(/^POST \/copilot\/tools\/(\w+)$/))) return ok(app.copilot.call(copilotSession(actor), r[1], req.body));
    if (r0 === 'POST /copilot/ask') {
      if (!opts.ask) return ok({ answer: 'El copiloto en lenguaje natural no está disponible en esta versión. Usa las herramientas directas de abajo.', tool_calls: [], stop_reason: 'not_configured' });
      return ok(await opts.ask(app.copilot, copilotSession(actor), String(req.body.question ?? '')));
    }
    return { status: 404, body: { error: 'route_not_found', message: r0 } };
  } catch (e) {
    const err = e as DomainError;
    const status = ['forbidden', 'tenant_mismatch', 'segregation_of_duties', 'not_visible', 'not_participant'].includes(err.code) ? 403 : err.code === 'draw_not_authorized' ? 409 : ['reprocess_in_progress', 'not_reprocessable'].includes(err.code) ? 409 : err.code ? 422 : 500;
    return { status, body: { error: err.code ?? 'internal_error', message: err.message } };
  }
}

export function copilotSession(actor: Actor): CopilotSession {
  return { tenant_id: actor.tenant_id, operator_id: actor.id, roles: actor.roles.filter((x) => ['crm_analyst', 'approver', 'support', 'auditor'].includes(x)) as CopilotSession['roles'] };
}
