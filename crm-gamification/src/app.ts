import { AuditLog } from './audit/audit.ts';
import { PerformanceStore } from './analytics/performance.ts';
import { KpiAlertCenter, evaluateKpiAlerts } from './analytics/kpiAlerts.ts';
import { trainModels, type ModelBundle } from './analytics/models.ts';
import { trainPersonas, type PersonaModel } from './analytics/personas.ts';
import { nextBestAction } from './analytics/nba.ts';
import { lifecycleOf } from './analytics/rfm.ts';
import { AbuseReviews, assessPlayer, type AbuseAssessment } from './analytics/bonusAbuse.ts';
import { GamificationService } from './gamification/missions.ts';
import { GamesService } from './gamification/games.ts';
import { StoreService } from './gamification/store.ts';
import { GiftService } from './gamification/gifts.ts';
import { LeaderboardService } from './gamification/leaderboards.ts';
import { ContestService } from './gamification/contests.ts';
import { TicketService, TICKETS_PER_REWARD } from './gamification/tickets.ts';
import { MedalService } from './gamification/medals.ts';
import { SeasonPassService, XP_PER_TIER } from './gamification/seasonPass.ts';
import { RecognitionService, wagerDerived } from './gamification/recognition.ts';
import { PointsService } from './loyalty/points.ts';
import { FollowUpService } from './crm/followups.ts';
import { CampaignService } from './crm/campaigns.ts';
/** Fase 1b: estado del outbox del flujo canónico (solo con PostgreSQL) */
export type OutboxInfo = { publisher: string; relays: boolean; status: (tenant: string) => Promise<{ stored: number; pending: number; published: number; retrying: number; next_attempt_at: string | null; last_error: string | null }> };
import { ChannelHub, isSent, MemoryAdapter } from './channels/channels.ts';
import { FailureQueue } from './channels/failures.ts';
import { RealtimeHub } from './gamification/realtime.ts';
import { AchievementService } from './gamification/achievements.ts';
import { ChallengeService } from './gamification/challenges.ts';
import { InboxAdapter } from './channels/inbox.ts';
import { SmsAdapter, TelegramAdapter, WhatsAppAdapter, demoTransport } from './channels/providers.ts';
import { stableBucket } from './shared/util.ts';
import { CopilotTools } from './copilot/tools.ts';
import type { EventEnvelope } from './domain/events.ts';
import { Ingestor } from './ingestion/ingestor.ts';
import type { JourneyDefinition } from './journeys/model.ts';
import { JourneyRegistry, type Actor } from './journeys/registry.ts';
import { JourneyRuntime } from './journeys/runtime.ts';
import { LoyaltyService } from './loyalty/loyalty.ts';
import { DEFAULT_POLICY, PolicyEngine } from './policy/policyEngine.ts';
import { MockBonusService, RewardService } from './rewards/rewards.ts';
import { SplitTracker } from './experiments/bandit.ts';
import { RiskMonitor } from './risk/riskMonitor.ts';
import { OnsiteService } from './onsite/onsite.ts';
import { ContentStudio } from './content/studio.ts';
import { PolicyGovernance } from './policy/governance.ts';
import { OutboundWebhooks, type WebhookEvent } from './integration/outbound.ts';
import { InMemoryBus } from './integration/bus.ts';
import { CanonicalStream } from './events/canonical.ts';
import { ServiceKeys } from './integration/serviceKeys.ts';
import { DAY, systemClock, type Clock } from './shared/util.ts';

export type App = ReturnType<typeof createApp>;

/** Composición del módulo. En producción cada pieza se respalda en PostgreSQL/broker. */
/**
 * `demoProviders`: SMS/WhatsApp/Telegram responden con un transporte simulado y
 * contactos sintéticos (solo demo). Sin él, esos canales fallan como «no configurado».
 */
export function createApp(clock: Clock = systemClock, opts: { demoProviders?: boolean } = {}) {
  const audit = new AuditLog(clock);
  const ingestor = new Ingestor(clock);
  const policy = new PolicyEngine(clock);
  const channels = new ChannelHub(clock);
  const demo = opts.demoProviders === true;
  const adapters = { inapp: new InboxAdapter(clock), email: new MemoryAdapter('email'), webpush: new MemoryAdapter('webpush'),
    sms: new SmsAdapter({ account: 'AC-demo', sender: 'RUMBAWIN' }, demo ? demoTransport('sms') : undefined),
    whatsapp: new WhatsAppAdapter({ phone_number_id: 'demo' }, demo ? demoTransport('whatsapp') : undefined),
    telegram: new TelegramAdapter({ bot: 'TELEGRAM_BOT_TOKEN' }, demo ? demoTransport('telegram') : undefined) };
  if (demo) channels.contacts = (t, p, c) => { const u = stableBucket(`${t}:${p}:contact`); // contactos sintéticos
    return c === 'sms' ? (u < 0.7 ? `+5730${String(Math.floor(u * 1e8)).padStart(8, '0')}` : undefined) : c === 'whatsapp' ? (u < 0.45 ? `5730${String(Math.floor(u * 1e8)).padStart(8, '0')}` : undefined) : (u < 0.15 ? String(100000 + Math.floor(u * 1e6)) : undefined); };
  Object.values(adapters).forEach((a) => channels.register(a));
  const bonus = new MockBonusService(clock);
  const rewards = new RewardService(bonus, audit, clock);
  const loyalty = new LoyaltyService(clock);
  const registry = new JourneyRegistry(audit, clock);
  const risk = new RiskMonitor(audit, clock);
  policy.riskHold = (t, p) => risk.hasOpenHigh(t, p);
  const onsite = new OnsiteService({ audit, clock, policy });
  const splits = new SplitTracker();
  const runtime = new JourneyRuntime({
    splits, registry, policy, profiles: ingestor, audit, clock,
    effects: { send: (r) => channels.send(r), recordNonDelivery: (r) => channels.recordNonDelivery(r), grant: (r) => rewards.grant(r) },
  });
  const performance = new PerformanceStore();
  const alertCenter = new KpiAlertCenter();
  const copilot = new CopilotTools({ registry, policy, profiles: () => [...new Set(tenants)].flatMap((t) => ingestor.all(t)), audit, clock, performance: (t, days) => performanceReport(t, days) });
  const tenants: string[] = [];

  // bucle de eventos: proyección → fidelidad → recorridos
  // en reprocesamiento histórico solo se actualizan proyección y métricas: sin recorridos ni avisos
  const gamification = new GamificationService({ clock, audit, loyalty, rewards, policy, profile: (t, p) => ingestor.get(t, p) });
  const realtime = new RealtimeHub(() => clock.now());
  gamification.onProgress = (x) => realtime.publish(x.tenant, x.player, 'mission.progress', { mission_id: x.mission, value: x.value, target: x.target, completed: x.completed, reward_status: x.reward_status });
  const tickets = new TicketService({ clock, audit, loyalty, realtime, profile: (t, p) => ingestor.get(t, p), riskHold: (t, p) => policy.riskHold?.(t, p) ?? false });
  const medals = new MedalService({ clock, audit, realtime });
  const games = new GamesService({ clock, audit, loyalty, rewards, policy, profile: (t, p) => ingestor.get(t, p), realtime, riskHold: (t, p) => policy.riskHold?.(t, p) ?? false, tickets });
  // C-2: puntos de fidelidad canjeables, libro propio separado del XP
  const points = new PointsService({ clock, audit, loyalty, profile: (t, p) => ingestor.get(t, p), profiles: (t) => ingestor.all(t), riskHold: (t, p) => policy.riskHold?.(t, p) ?? false });
  loyalty.listeners.push((x) => { points.onXp(x); });
  const store = new StoreService({ clock, audit, loyalty, rewards, policy, profile: (t, p) => ingestor.get(t, p), points, riskHold: (t, p) => policy.riskHold?.(t, p) ?? false });
  // Retos, logros y tarjetas compartibles, con aviso en tiempo real al jugador
  const BRAND_NAMES: Record<string, string> = { rumbawin: 'RumbaWin', rumbabet: 'RumbaBet' };
  const achievements = new AchievementService({ clock, audit, loyalty, realtime, brandName: (_t, b) => BRAND_NAMES[b] ?? b });
  const challenges = new ChallengeService({ clock, audit, loyalty, rewards, store, policy, achievements, realtime, profile: (t, p) => ingestor.get(t, p), riskHold: (t, p) => policy.riskHold?.(t, p) ?? false });
  const gifts = new GiftService({ clock, audit, loyalty, rewards, store, policy, realtime, profile: (t, p) => ingestor.get(t, p), profiles: (t) => ingestor.all(t), riskHold: (t, p) => policy.riskHold?.(t, p) ?? false });
  // sorteo de demostración (no autorizado): en producción no se aprueban ganadores con él (CRM_ALLOW_DEMO_DRAW=1 lo permite fuera de producción)
  const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
  const contests = new ContestService({ clock, audit, loyalty, rewards, store, policy, realtime, achievements, profile: (t, p) => ingestor.get(t, p), riskHold: (t, p) => policy.riskHold?.(t, p) ?? false,
    allowUnauthorizedDraw: env.NODE_ENV !== 'production' || env.CRM_ALLOW_DEMO_DRAW === '1' });
  const recognition = new RecognitionService({ clock, loyalty, medals });
  const seasonPass = new SeasonPassService({ clock, audit, loyalty, store, tickets, medals, realtime, profile: (t, p) => ingestor.get(t, p), riskHold: (t, p) => policy.riskHold?.(t, p) ?? false });
  // cada recompensa confirmada entrega boletos de participación y cuenta para el álbum de medallas
  const rewarded = (x: { tenant: string; player: string; source: string; ref: string; rank?: number }) => {
    const e = tickets.earn(x.tenant, x.player, TICKETS_PER_REWARD, `recompensa: ${x.source}`, x.ref);
    if (e) medals.award(x.tenant, x.player, 'primer_boleto');
    if (x.source === 'challenge') medals.count(x.tenant, x.player, 'retos', [[1, 'primer_reto'], [5, 'retos_5'], [20, 'retos_20']]);
    if (x.source === 'gift') medals.award(x.tenant, x.player, 'primer_regalo');
    if (x.source === 'tournament' && x.rank && x.rank <= 3) medals.award(x.tenant, x.player, x.rank === 1 ? 'campeon' : 'podio');
    if (x.source === 'tournament' && x.rank === 1) medals.award(x.tenant, x.player, 'podio');
    if (x.source === 'contest') medals.award(x.tenant, x.player, 'ganador_concurso');
  };
  challenges.onRewarded = rewarded; gifts.onRewarded = rewarded; games.onRewarded = rewarded; contests.onRewarded = rewarded;
  games.onEnrolled = (t, p) => { medals.award(t, p, 'torneo_debut'); };
  // ruleta de premios: premios instantáneos que viven en otros servicios
  games.onSpun = (t, s) => { medals.award(t, s.player_id, 'primer_giro'); };
  games.onPrize = ({ tenant: t, player: p, brand, game, prize, ref }) => {
    const done: string[] = [];
    if (prize.coins) { store.adjust({ id: `minigame:${game}`, tenant_id: t }, p, prize.coins, `ruleta de premios`, ref); done.push('coins'); }
    if (prize.tickets) { if (tickets.earn(t, p, prize.tickets, 'ruleta de premios', ref)) done.push('tickets'); }
    if (prize.pass_tiers) { loyalty.award(t, brand, p, prize.pass_tiers * XP_PER_TIER, `minigame:${game}`, `${ref}:pass`); done.push('pass'); }
    if (prize.medal) { medals.award(t, p, prize.medal); done.push('medal'); }
    if (prize.challenge_id) {
      if (challenges.unlock(t, p, prize.challenge_id)) { medals.award(t, p, 'descubridor'); realtime.publish(t, p, 'challenge.progress', { challenge_id: prize.challenge_id, unlocked: true }); done.push('challenge'); }
      else done.push('challenge_already_unlocked');
    }
    return done.length ? `confirmed:${done.join('+')}` : 'sin_premio';
  };
  contests.onEntered = (t, p) => { medals.award(t, p, 'concursante'); };
  const leaderboards = new LeaderboardService({ games, challenges, loyalty, achievements, profile: (t, p) => ingestor.get(t, p), now: () => clock.now().toISOString(), riskHold: (t, p) => policy.riskHold?.(t, p) ?? false });
  ingestor.subscribe((e, prof, meta) => { performance.onEvent(e); splits.onEvent(e); if (meta.replay) return; loyalty.onEvent(e); gamification.onEvent(e, prof); games.onEvent(e, prof); store.onEvent(e, prof); risk.onEvent(e, prof); runtime.onEvent(e); challenges.onEvent(e, prof); if (e.event_type === 'loyalty.level_up') { achievements.evaluate(e.tenant_id, e.brand_id, e.player_id); challenges.refresh(e.tenant_id, e.player_id); } });
  risk.emit = (e) => ingestor.ingest(e);
  bonus.onGranted = (e) => ingestor.ingest(e);
  // preferencia «gamificación» del jugador: se reconstruye desde el evento persistido (también al reiniciar y en el worker)
  ingestor.subscribe((e) => {
    if (e.event_type !== 'player.preference.updated') return;
    const g = (e.payload as { preferences?: Record<string, unknown> }).preferences?.gamification;
    if (typeof g === 'boolean') loyalty.setOptOut(e.tenant_id, e.player_id, !g);
  });
  loyalty.onThreshold = (e) => ingestor.ingest(e);
  loyalty.onLevelUp = (e) => ingestor.ingest(e);
  // C-1/C-5: escalera de reconocimiento (sube con actividad del CRM y medallas; el aviso del 50 % sale de aquí)
  recognition.onNotice = (e) => ingestor.ingest(e);
  loyalty.listeners.push((x) => { if (x.points > 0 && !wagerDerived(x.reason)) recognition.check(x.tenant_id, x.brand_id, x.player_id, x.ref); });
  audit.listeners.push((e) => { if (e.action === 'medal.unlocked') { const b = ingestor.get(e.tenant_id, e.subject)?.brand_id; if (b) recognition.check(e.tenant_id, b, e.subject, `medal:${(e.details as { medal?: string }).medal}`); } });

  /** Rendimiento enriquecido con CRM (alcance) y Loyalty (nivel). */
  function performanceReport(tenant: string, days: number, brand?: string) {
    return performance.report(tenant, { to: clock.now(), days, ...(brand ? { brand } : {}) }, {
      crmReached: (t, p) => channels.receipts(t, p).some((r) => isSent(r.status)),
      loyaltyLevelRank: (t, p) => {
        const prof = ingestor.get(t, p);
        const prog = prof && loyalty.program(t, prof.brand_id);
        return prog ? prog.levels.findIndex((l) => l.name === loyalty.progress(t, prof!.brand_id, p).level) : 0;
      },
    });
  }

  function kpiAlerts(tenant: string) {
    const budgets = rewards.catalog(tenant).map((it) => ({ reward_id: it.id, name: it.name, ...rewards.budget(tenant, it.id)! }));
    return alertCenter.withAcks(tenant, evaluateKpiAlerts({ store: performance, tenant, now: clock.now(), config: alertCenter.config(tenant), budgets }));
  }

  /** Modelos predictivos por tenant; se reentrenan cuando cambian los datos o cambia el día. */
  const modelCache = new Map<string, { key: string; bundle: ModelBundle }>();
  function models(tenant: string): ModelBundle {
    const key = `${ingestor.version}:${clock.now().toISOString().slice(0, 10)}`;
    const hit = modelCache.get(tenant);
    if (hit && hit.key === key) return hit.bundle;
    const bundle = trainModels(performance.playerFacts(tenant), clock.now(), { taxRate: performance.financeDefinition(tenant).gaming_tax_rate });
    modelCache.set(tenant, { key, bundle });
    return bundle;
  }

  const personaCache = new Map<string, { key: string; model: PersonaModel }>();
  function personas(tenant: string): PersonaModel {
    const key = `${ingestor.version}:${clock.now().toISOString().slice(0, 10)}`;
    const hit = personaCache.get(tenant);
    if (hit && hit.key === key) return hit.model;
    const model = trainPersonas(performance.playerFacts(tenant), clock.now());
    personaCache.set(tenant, { key, model });
    return model;
  }
  /** Mejor acción siguiente de un jugador (recomendación; no ejecuta nada). */
  function nba(tenant: string, playerId: string) {
    const p = ingestor.get(tenant, playerId);
    if (!p) return undefined;
    const prog = loyalty.program(tenant, p.brand_id) ? loyalty.progress(tenant, p.brand_id, playerId) : undefined;
    return nextBestAction(p, models(tenant).predictions.get(playerId), { lifecycle: lifecycleOf(p, clock.now()), loyaltyPct: prog?.next_level ? prog.percent_to_next : undefined, policy });
  }

  /** G9: evaluación de abuso de bonos por jugador (reglas explicables + revisión humana). */
  const abuseReviews = new AbuseReviews(audit, clock);
  function abuse(tenant: string, playerId: string): AbuseAssessment | undefined {
    const f = performance.fact(tenant, playerId);
    if (!f) return undefined;
    return assessPlayer(f, clock.now(), performance.linkedAccounts(tenant, playerId), (id) => (performance.fact(tenant, id)?.bonuses.length ?? 0) > 0, abuseReviews.get(tenant, playerId));
  }
  function abuseAll(tenant: string): AbuseAssessment[] {
    return performance.playerFacts(tenant).map((f) => abuse(tenant, f.player_id)!).filter(Boolean);
  }
  rewards.setIncentiveCap((tenant, player) => { const p = ingestor.get(tenant, player); return p ? policy.policyFor(p)?.betting_incentives_per_month : undefined; }, (tenant, player) => ingestor.get(tenant, player)?.rewards ?? []);
  rewards.setGate((tenant, player) => {
    const a = abuse(tenant, player);
    return a && { multiplier: a.multiplier, reason: a.signals.map((s) => s.code).join(',') || (a.valuable ? 'valuable' : 'ok') };
  });

  const content = new ContentStudio({ audit, clock, channels });
  const governance = new PolicyGovernance({ policy, audit, clock });
  // J2/J3: webhooks salientes firmados y bus de eventos (en memoria hasta que exista el broker)
  const bus = new InMemoryBus();
  const webhooks = new OutboundWebhooks({ audit, clock, bus, ...(demo ? { transport: async (req) => ({ status: /falla|fail/.test(req.url) ? 503 : 200 }) } : {}) });
  const AUDIT_TO_EVENT: Record<string, WebhookEvent> = { 'reward.confirmed': 'reward.confirmed', 'reward.failed': 'reward.failed', 'delivery.suppressed': 'delivery.suppressed', 'rg.case_opened': 'rg.case_opened', 'rg.case_closed': 'rg.case_closed',
    'abuse.review_cleared': 'abuse.reviewed', 'abuse.review_confirmed': 'abuse.reviewed', 'policy.approved': 'policy.approved', 'content.approved': 'content.approved', 'onsite.approved': 'onsite.approved' };
  audit.listeners.push((e) => { const ev = AUDIT_TO_EVENT[e.action]; if (ev) webhooks.emit(e.tenant_id, ev, { subject: e.subject, actor: e.actor, at: e.at, audit_seq: e.seq, details: e.details }); });
  channels.onReceipt = (r) => { if (r.status === 'accepted') events.emit(r.tenant_id, 'campaign.delivered', { origin: `rcpt:${r.idempotency_key}`, customer_id: r.player_id, brand_id: brandOf(r.tenant_id, r.player_id), at: r.at, payload: { channel: r.channel, template: r.template } }); if (r.status === 'accepted' || r.status === 'failed') webhooks.emit(r.tenant_id, r.status === 'accepted' ? 'delivery.accepted' : 'delivery.failed', { player_id: r.player_id, channel: r.channel, template: r.template, status: r.status, reason: r.reason ?? null, at: r.at }); };
  // ── Control Tower 360°: flujo de eventos canónicos (solo escucha; no cambia ningún comportamiento) ──
  const events = new CanonicalStream({ clock, bus });
  const who = (t: string, actor: string, subject: string, d: Record<string, unknown>) => actor.startsWith('player:') ? actor.slice(7) : ingestor.get(t, subject) ? subject : typeof d?.player === 'string' ? d.player as string : null;
  const brandOf = (t: string, p: string | null) => (p ? ingestor.get(t, p)?.brand_id ?? null : null);
  const AUDIT_CANON: Record<string, string> = { 'mission.completed': 'mission.completed', 'challenge.completed': 'challenge.completed', 'achievement.unlocked': 'achievement.unlocked', 'medal.unlocked': 'achievement.unlocked',
    'gift.claimed': 'reward.issued', 'pass.tier_claimed': 'reward.issued', 'store.redeemed': 'reward.redeemed', 'tournament.enrolled': 'tournament.registered' };
  audit.listeners.push((e) => {
    const d = (e.details ?? {}) as Record<string, unknown>;
    const ev = AUDIT_CANON[e.action];
    if (ev) { const c = who(e.tenant_id, e.actor, e.subject, d); events.emit(e.tenant_id, ev, { origin: `audit:${e.seq}:${e.at}:${e.action}:${e.subject}`, customer_id: c, brand_id: brandOf(e.tenant_id, c), at: e.at, source: `ss1.crm.${e.action.split('.')[0]}`, payload: { action: e.action, subject: e.subject, ...d } }); }
    if (e.action === 'store.redeemed' && d.status === 'fulfilled' && store.redemptions(e.tenant_id).find((x) => x.request_id === d.request_id)?.currency !== 'points') { const c = who(e.tenant_id, e.actor, e.subject, d); const r = store.redemptions(e.tenant_id, c ?? undefined).find((x) => x.request_id === d.request_id); events.emit(e.tenant_id, 'loyalty.points.redeemed', { origin: `redeem:${d.request_id}`, customer_id: c, brand_id: brandOf(e.tenant_id, c), at: e.at, payload: { currency: 'coins', amount: r?.price ?? null, item_id: e.subject } }); }
    // premios de torneos y concursos: un reward.issued por ganador pagado
    type Pay = { player_id: string; status: string; rank?: number; place?: number };
    const pays: Pay[] = e.action === 'tournament.results_approved' ? (games.tournament(e.tenant_id, e.subject)?.final?.payouts ?? []) : e.action === 'contest.winners_approved' ? (Array.isArray(d.payouts) ? d.payouts as Pay[] : []) : [];
    if (e.action === 'tournament.results_approved' || e.action === 'contest.winners_approved') for (const p of pays) if (!String(p.status).startsWith('suppressed')) events.emit(e.tenant_id, 'reward.issued', { origin: `${e.action}:${e.subject}:${p.player_id}`, customer_id: p.player_id, brand_id: brandOf(e.tenant_id, p.player_id), at: e.at, payload: { source: e.action.split('.')[0], id: e.subject, position: p.rank ?? p.place ?? null, status: p.status } });
  });
  ingestor.subscribe((e, _p, meta) => {
    if (meta.replay) return;
    const map: Record<string, string> = { 'player.registered': 'player.registered', 'player.verified': 'player.verified', 'player.login': 'player.login', 'player.preference.updated': 'player.preference.updated', 'consent.changed': 'player.consent.updated',
      'player.limit.updated': 'player.limit.updated', 'rg.status_changed': 'player.protection.updated', 'rg.risk_signal': 'player.protection.updated', 'reward.granted': 'reward.issued', 'loyalty.level_up': 'vip.status.updated', 'recognition.level_up': 'vip.status.updated',
      'support.ticket.created': 'support.ticket.created', 'support.ticket.resolved': 'support.ticket.resolved', 'deposit.settled': 'transaction.completed', 'withdrawal.settled': 'transaction.completed', 'deposit.reversed': 'transaction.reversed' };
    const ev = map[e.event_type]; if (!ev) return;
    const pl = e.payload as Record<string, unknown>;
    // montos solo donde el evento de origen ya los trae; protección: solo el tipo de cambio, sin detalle de señales
    const payload = e.event_type === 'rg.risk_signal' ? { kind: 'risk_signal', level: pl.level } : e.event_type === 'deposit.settled' || e.event_type === 'withdrawal.settled' || e.event_type === 'deposit.reversed' ? { kind: e.event_type.split('.')[0], amount_minor: pl.amount_minor, currency: pl.currency } : { ...pl };
    events.emit(e.tenant_id, ev, { origin: `in:${e.event_id}`, customer_id: e.player_id, brand_id: e.brand_id, at: e.occurred_at, source: e.source, correlation_id: e.correlation_id, payload: { from: e.event_type, ...payload } });
    if (e.event_type === 'rg.status_changed' && pl.status === 'limited') events.emit(e.tenant_id, 'player.limit.updated', { origin: `in-limit:${e.event_id}`, customer_id: e.player_id, brand_id: e.brand_id, at: e.occurred_at, source: e.source, payload: { from: 'rg.status_changed', status: 'limited' } });
  });
  points.listeners.push((x) => { if (x.amount > 0) events.emit(x.tenant_id, 'loyalty.points.earned', { origin: `pts:${x.ref}`, customer_id: x.player_id, brand_id: brandOf(x.tenant_id, x.player_id), at: x.at, payload: { currency: 'loyalty_points', points: x.amount, reason: x.reason, kind: x.ref.startsWith('refund:') ? 'refund' : x.ref.startsWith('migration:') ? 'migration' : 'earn' } }); else events.emit(x.tenant_id, 'loyalty.points.redeemed', { origin: `pts:${x.ref}`, customer_id: x.player_id, brand_id: brandOf(x.tenant_id, x.player_id), at: x.at, payload: { currency: 'loyalty_points', amount: -x.amount, reason: x.reason } }); });
  loyalty.listeners.push((x) => { if (x.points > 0) events.emit(x.tenant_id, 'loyalty.points.earned', { origin: `xp:${x.ref}`, customer_id: x.player_id, brand_id: x.brand_id, at: x.at, payload: { currency: 'xp', points: x.points, reason: x.reason, season: x.season } }); });
  // C-6: torneos sin apuestas. XP de actividad (no apuestas, no premios de torneo para no realimentar), retos completados y aciertos
  loyalty.listeners.push((x) => { if (x.points > 0 && !wagerDerived(x.reason) && !x.reason.startsWith('tournament:')) games.onActivity(x.tenant_id, x.player_id, 'activity_xp', x.points, x.ref); });
  audit.listeners.push((e) => { if (e.action === 'challenge.completed') { const d = e.details as { challenge?: string; period?: string }; games.onActivity(e.tenant_id, e.subject, 'challenges_completed', 1, `${d.challenge}:${d.period}`); } });
  store.hitListeners.push((t, p, id) => games.onActivity(t, p, 'prediction_hits', 1, id));
  gamification.onStarted = (x) => events.emit(x.tenant, 'mission.started', { origin: `mission:${x.mission}:${x.player}`, customer_id: x.player, brand_id: brandOf(x.tenant, x.player), at: x.at, payload: { mission_id: x.mission } });
  gifts.onExpired = (a) => events.emit(a.tenant_id, 'reward.expired', { origin: `gift-exp:${a.gift_id}:${a.player_id}`, customer_id: a.player_id, brand_id: brandOf(a.tenant_id, a.player_id), payload: { gift_id: a.gift_id } });
  policy.onAlert = (a) => events.emit(a.tenant_id, 'system.alert.created', { origin: `policy-alert:${a.at}:${a.player_id}:${a.alert}`, customer_id: null, at: a.at, source: 'ss1.crm.policy', payload: { alert: a.alert, severity: 'serious' } });
  tickets.listeners.push((x) => {
    if (x.amount <= 0) return;
    const bal = tickets.balance(x.tenant_id, x.player_id);
    for (const t of games.tournaments(x.tenant_id)) if (t.status === 'active' && t.entry_tickets && bal >= t.entry_tickets && !games.isEnrolled(x.tenant_id, x.player_id, t.id))
      events.emit(x.tenant_id, 'tournament.qualified', { origin: `qual:${t.id}:${x.player_id}`, customer_id: x.player_id, brand_id: brandOf(x.tenant_id, x.player_id), at: x.at, payload: { tournament_id: t.id, entry_tickets: t.entry_tickets, tickets: bal } });
  });
  adapters.inapp.onRead = (i) => events.emit(i.tenant_id, 'campaign.interacted', { origin: `read:${i.id}`, customer_id: i.player_id, brand_id: brandOf(i.tenant_id, i.player_id), at: i.read_at, payload: { channel: 'inapp', template: i.template, category: i.category, interaction: 'read' } });
  const serviceKeys = new ServiceKeys({ audit, clock });
  const failures = new FailureQueue({ hub: channels, policy, registry, audit, clock, profile: (t, p) => ingestor.get(t, p) });
  const followups = new FollowUpService({ clock, audit });
  const campaigns = new CampaignService({ clock, audit });
  return { followups, campaigns, persistenceFailures: [] as { tenant: string; kind: string; ref: string; error: string; at: string }[], outbox: null as OutboxInfo | null, points, recognition, events, tickets, medals, seasonPass, contests, leaderboards, gifts, realtime, achievements, challenges, failures, serviceKeys, bus, webhooks, governance, content, onsite, demoProviders: demo, risk, splits, abuse, abuseAll, abuseReviews, clock, audit, ingestor, policy, channels, adapters, bonus, rewards, loyalty, registry, runtime, copilot, tenants, performance, performanceReport, alertCenter, kpiAlerts, models, personas, nba, gamification, games, store };
}

/** Plantillas, política, catálogo, programa y los 5 primeros recorridos del piloto. */
export function seedTenant(app: App, tenant_id: string, brand_id = 'rumbawin', opts: { journeys?: boolean } = {}) {
  app.tenants.push(tenant_id);
  app.policy.setPolicy(tenant_id, { ...DEFAULT_POLICY, brand_id });
  app.policy.markRgFeedSynced(tenant_id);
  // variantes por canal (F2): SMS corto y plantilla de WhatsApp aprobada (nombre registrado en Meta)
  const CH: Record<string, NonNullable<import('./channels/channels.ts').Template['channels']>> = {
    reward_granted: { sms: { es: 'RumbaWin: tienes {{reward_type}} por {{amount}} hasta el {{expires_at}}. Juega con responsabilidad.' }, whatsapp: { name: 'reward_granted_v1', lang: 'es', params: ['reward_type', 'amount', 'currency', 'expires_at'] } },
    loyalty_level_up: { sms: { es: 'RumbaWin: subiste a nivel {{level}}. Mira tus beneficios en la app.' } },
    loyalty_halfway: { sms: { es: 'RumbaWin: vas al {{percent}}% del nivel {{level}}.' }, whatsapp: { name: 'loyalty_progress_v1', lang: 'es', params: ['percent', 'level'] } },
    deposit_progress: { sms: { es: 'RumbaWin: recibimos tu deposito de {{amount}}. Revisa tus misiones en la app. Juega con responsabilidad.' } },
    vip_followup: { sms: { es: 'RumbaWin VIP: tu gestor te contactara para contarte los beneficios de tu nivel. Juega con responsabilidad.' } },
    welcome_message: { sms: { es: 'RumbaWin: tu cuenta ya esta verificada. Bienvenido.' }, whatsapp: { name: 'welcome_v1', lang: 'es', params: [] } },
    rg_limits_reminder: { sms: { es: 'RumbaWin: puedes fijar limites o tomar una pausa desde tu perfil. Ayuda: soporte JR.' } },
  };
  const t = (key: string, category: 'transactional' | 'promotional', purpose: 'service' | 'marketing', es: [string, string], en: [string, string], pt: [string, string]) =>
    app.channels.addTemplate(tenant_id, { key, category, purpose, content: { es: { subject: es[0], body: es[1] }, en: { subject: en[0], body: en[1] }, pt: { subject: pt[0], body: pt[1] } }, ...(CH[key] ? { channels: CH[key] } : {}) });
  t('verify_reminder', 'transactional', 'service', ['Completa tu verificación', 'Tu cuenta está casi lista: completa la verificación desde tu perfil.'], ['Complete your verification', 'Your account is almost ready: finish verification from your profile.'], ['Conclua sua verificação', 'Sua conta está quase pronta: conclua a verificação no seu perfil.']);
  t('security_confirmation', 'transactional', 'service', ['Tu cuenta fue recuperada', 'Confirmamos el cambio de acceso. Si no fuiste tú, contacta a soporte.'], ['Your account was recovered', 'We confirm the access change. If this was not you, contact support.'], ['Sua conta foi recuperada', 'Confirmamos a alteração de acesso. Se não foi você, fale com o suporte.']);
  t('reward_granted', 'promotional', 'marketing', ['Tienes una recompensa', 'Recibiste {{reward_type}} por {{amount}}. Puedes usarlos hasta el {{expires_at}}.'], ['You have a reward', 'You received {{reward_type}} worth {{amount}}. Use them by {{expires_at}}.'], ['Você tem uma recompensa', 'Você recebeu {{reward_type}} de {{amount}}. Use até {{expires_at}}.']);
  t('rg_check_in', 'transactional', 'service', ['¿Cómo vas con tu juego?', 'Queremos que jugar siga siendo diversión. Revisa tu actividad y, si lo necesitas, fija límites de depósito o tiempo desde tu perfil.'], ['How is your play going?', 'We want play to stay fun. Review your activity and, if needed, set deposit or time limits from your profile.'], ['Como está seu jogo?', 'Queremos que jogar continue sendo diversão. Revise sua atividade e, se precisar, defina limites no seu perfil.']);
  t('rg_limits_reminder', 'transactional', 'service', ['Herramientas para jugar con control', 'Notamos mucha actividad en poco tiempo. Puedes fijar límites, tomar una pausa o hablar con nuestro equipo de juego responsable.'], ['Tools to stay in control', 'We noticed a lot of activity in a short time. You can set limits, take a break or talk to our responsible gaming team.'], ['Ferramentas para jogar com controle', 'Notamos muita atividade em pouco tempo. Você pode definir limites, fazer uma pausa ou falar com nossa equipe.']);
  t('deposit_progress', 'promotional', 'marketing', ['Tu depósito ya está acreditado', 'Recibimos tu depósito de {{amount}}. Revisa tus misiones: quizá ya estés más cerca del próximo premio.'], ['Your deposit is in', 'We received your deposit of {{amount}}. Check your missions: you may be closer to the next prize.'], ['Seu depósito foi creditado', 'Recebemos seu depósito de {{amount}}. Confira suas missões: talvez você já esteja mais perto do próximo prêmio.']);
  t('vip_followup', 'promotional', 'marketing', ['Gracias por tu confianza', 'Tu gestor VIP te contactará para contarte los beneficios de tu nivel. Juega con responsabilidad.'], ['Thanks for your trust', 'Your VIP manager will contact you about the benefits of your level. Play responsibly.'], ['Obrigado pela confiança', 'Seu gerente VIP vai entrar em contato para contar os benefícios do seu nível. Jogue com responsabilidade.']);
  t('welcome_message', 'promotional', 'marketing', ['¡Bienvenido a RumbaWin!', 'Tu cuenta ya está verificada. Explora el lobby, revisa tus misiones y fija tus límites cuando quieras.'], ['Welcome to RumbaWin!', 'Your account is verified. Explore the lobby, check your missions and set your limits whenever you like.'], ['Bem-vindo à RumbaWin!', 'Sua conta está verificada. Explore o lobby, confira suas missões e defina seus limites quando quiser.']);
  t('loyalty_level_up', 'promotional', 'marketing', ['¡Subiste a {{level}}!', 'Pasaste de {{previous_level}} a {{level}}. Mira los beneficios de tu nuevo nivel en tu perfil.'], ['You reached {{level}}!', 'You moved up from {{previous_level}} to {{level}}. See your new benefits in your profile.'], ['Você chegou a {{level}}!', 'Você passou de {{previous_level}} para {{level}}. Veja os benefícios do seu novo nível no perfil.']);
  t('loyalty_halfway', 'promotional', 'marketing', ['¡Vas a mitad de camino!', 'Llevas el {{percent}} % del camino al nivel {{level}}.'], ['Halfway there!', 'You are {{percent}}% of the way to {{level}}.'], ['Metade do caminho!', 'Você está a {{percent}}% do nível {{level}}.']);

  app.rewards.addItem({ id: 'welcome_fs_10', name: 'Giros gratis de bienvenida', tenant_id, brand_id, reward_type: 'free_spins', value: { amount_minor: 1000_00, currency: 'COP' }, validity_days: 7, budget_minor: 50 * 1000_00, approved_by: 'compliance@ss1' });
  app.loyalty.setProgram({ tenant_id, brand_id, season: '2026-Q4', points_per_major_unit: 0.001, halfway_notice: true, notice_source: 'recognition', levels: [{ name: 'Bronce', threshold: 0 }, { name: 'Plata', threshold: 1000 }, { name: 'Oro', threshold: 5000 }, { name: 'Platino', threshold: 20000 }] });

  const author: Actor = { id: 'analyst@ss1', tenant_id, roles: ['crm_analyst'] };
  const approver: Actor = { id: 'approver@ss1', tenant_id, roles: ['approver'] };
  const base = { brand_id, name: '' };
  const journeys: Omit<JourneyDefinition, 'version' | 'status' | 'created_by' | 'updated_at' | 'tenant_id'>[] = [
    { ...base, id: 'j1_verification', name: 'Registro → verificación pendiente', purpose: 'service', trigger: { event_type: 'player.registered' }, exit_on: ['player.verified'], entry: 'wait24', nodes: [
      { id: 'wait24', type: 'wait', duration_ms: DAY, next: 'still_pending' },
      { id: 'still_pending', type: 'condition', rule: { field: 'kyc', op: 'eq', value: 'pending' }, on_true: 'remind', on_false: 'end' },
      { id: 'remind', type: 'message', channel: 'email', template: 'verify_reminder', next: 'end' },
      { id: 'end', type: 'exit' }] },
    { ...base, id: 'j3_reward_notice', name: 'Recompensa confirmada → aviso', purpose: 'marketing', control_group_pct: 10, trigger: { event_type: 'reward.granted' }, entry: 'notify', nodes: [
      { id: 'notify', type: 'message', channel: 'inapp', template: 'reward_granted', next: 'email' },
      { id: 'email', type: 'message', channel: 'email', template: 'reward_granted', next: 'end' },
      { id: 'end', type: 'exit' }] },
    { ...base, id: 'j4_loyalty_halfway', name: 'Nivel → cruce del 50 %', purpose: 'marketing', trigger: { event_type: 'loyalty.threshold_crossed' }, entry: 'notify', nodes: [
      { id: 'notify', type: 'message', channel: 'inapp', template: 'loyalty_halfway', next: 'end' },
      { id: 'end', type: 'exit' }] },
    // Decisión de producto (2026-11-26): la felicitación es marketing y respeta los topes del mercado
    // (2 al día y 5 a la semana por defecto). Si el tope ya se alcanzó, queda suprimida con su motivo y no se reenvía.
    { ...base, id: 'j5_level_up', name: 'Subida de nivel → felicitación', purpose: 'marketing', control_group_pct: 10, trigger: { event_type: 'loyalty.level_up' }, entry: 'notify', nodes: [
      { id: 'notify', type: 'message', channel: 'inapp', template: 'loyalty_level_up', next: 'end' },
      { id: 'end', type: 'exit' }] },
    { ...base, id: 'jx_welcome_bonus', name: 'Verificado → free spins de bienvenida', purpose: 'marketing', control_group_pct: 10, trigger: { event_type: 'player.verified' }, entry: 'grant', nodes: [
      { id: 'grant', type: 'grant_reward', reward_id: 'welcome_fs_10', next: 'end' },
      { id: 'end', type: 'exit' }] },
    // D6: intervención de juego responsable (servicio): nunca promociona ni otorga incentivos
    { ...base, id: 'jrg_intervention', name: 'Señal de riesgo → intervención de juego responsable', purpose: 'service', trigger: { event_type: 'rg.risk_signal' }, entry: 'level', nodes: [
      { id: 'level', type: 'condition', rule: { field: 'risk.level', op: 'eq', value: 'high' }, on_true: 'limits_inapp', on_false: 'check_in' },
      { id: 'limits_inapp', type: 'message', channel: 'inapp', template: 'rg_limits_reminder', next: 'limits_email' },
      { id: 'limits_email', type: 'message', channel: 'email', template: 'rg_limits_reminder', next: 'end' },
      { id: 'check_in', type: 'message', channel: 'inapp', template: 'rg_check_in', next: 'end' },
      { id: 'end', type: 'exit' }] },
  ];
  for (const j of journeys) {
    if (opts.journeys === false) break;
    // idempotente: con PostgreSQL el recorrido ya puede venir de la base (no se crea otra versión al reiniciar)
    if (app.registry.versionsOf(tenant_id, j.id).length) continue;
    app.registry.saveDraft(author, j);
    app.registry.submit(author, j.id);
    app.registry.approve(approver, j.id);
    app.registry.publish(author, j.id);
  }
  // Recorrido 2 (recuperación) vive en identidad/PAM: CRM solo recibe estados.
  // Recorrido 5 (cambio JR) es comportamiento del runtime: cancela pendientes y suprime al revalidar.
}

let seq = 0;
/**
 * Demo reproducible: la siembra de cada tenant numera sus eventos desde una base fija (y luego el
 * contador sigue por encima de todo lo usado, así ningún id se repite).
 */
export function withEventSeq<T>(base: number, fn: () => T): T {
  const prev = seq; seq = base;
  try { return fn(); } finally { seq = Math.max(prev, seq); }
}
/** Helper para crear eventos sintéticos. */
export function ev<T extends EventEnvelope['event_type']>(tenant_id: string, player_id: string, event_type: T, payload: EventEnvelope<T>['payload'], occurred_at: string, opts: Partial<EventEnvelope> = {}): EventEnvelope<T> {
  return { event_id: `evt-${++seq}-${event_type}`, event_type, schema_version: 1, tenant_id, brand_id: 'rumbawin', player_id, occurred_at, source: event_type.startsWith('player') ? 'ss1.pam' : event_type.startsWith('rg') ? 'ss1.rg' : event_type.startsWith('consent') ? 'ss1.pam' : 'ss1.wallet', correlation_id: `corr-${seq}`, payload, ...opts } as EventEnvelope<T>;
}
