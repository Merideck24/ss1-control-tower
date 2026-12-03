/**
 * Control Tower 360° · Player DNA: una vista unificada y explicable del cliente, armada con lo que ya existe
 * (perfil 360, políticas, ruta, gamificación, fidelidad, recompensas, soporte, auditoría, eventos canónicos).
 *
 * Acceso por secciones según el rol:
 * - Protección completa (riesgo, límites, caso abierto): solo oficial de juego responsable, admin de tenant y
 *   auditor. Los demás ven si hay una restricción vigente, sin detalle.
 * - Indicadores financieros: solo quien tiene `analytics.read`.
 * - Auditoría del jugador: solo quien tiene `audit.read`.
 * Cada sección dice de dónde sale el dato y para qué se puede usar. Los indicadores de protección y los
 * financieros se marcan «nunca para promociones»: ninguna automatización comercial los lee.
 */
import type { App } from '../app.ts';
import { CHANNELS } from '../domain/events.ts';
import { lifecycleOf, LIFECYCLE_LABELS } from '../analytics/rfm.ts';
import { playerRoute } from '../gamification/route.ts';
import type { PlayerProfile } from './projection.ts';

export type DnaAccess = { protection: boolean; financial: boolean; audit: boolean };
const PROTECT = 'Protección del jugador únicamente: nunca se usa para promociones ni para aumentar la actividad de juego.';

export function playerDna(app: App, tenant: string, p: PlayerProfile, access: DnaAccess) {
  const now = app.clock.now();
  const route = playerRoute(app, tenant, p);
  const decisions = Object.fromEntries(CHANNELS.map((c) => [c, app.policy.decide({ profile: p, purpose: 'marketing', channel: c })]));
  const incentive = app.policy.decide({ profile: p, purpose: 'marketing', incentive: true });
  const prog = app.loyalty.program(tenant, p.brand_id);
  const lv = prog ? app.loyalty.progress(tenant, p.brand_id, p.player_id) : null;
  const season = prog?.season ?? 'sin-temporada';
  const pass = app.seasonPass.view(tenant, p.player_id, season);
  const album = app.medals.album(tenant, p.player_id);
  const receipts = app.channels.receipts(tenant, p.player_id);
  const grants = app.rewards.grants(tenant).filter((g) => g.player_id === p.player_id);
  const products = p.timeline.filter((t) => t.event_type === 'bet.settled').length;
  // «con restricción» también si hay caso abierto o señal reciente (sin decir cuál, salvo con permiso de juego responsable)
  const restricted = !p.rg || p.rg.value !== 'none' || route.stage === 'pausa_jr';
  const openCase = app.risk.cases(tenant).find((c) => c.player_id === p.player_id && c.status !== 'closed');
  const life = lifecycleOf(p, now);
  const persona = (() => { const id = app.personas(tenant).assignment.get(p.player_id); return id ? app.personas(tenant).personas.find((x) => x.id === id)?.name ?? null : null; })();

  // rasgos explicables: cada uno con el dato que lo sostiene
  // sin permiso de juego responsable, los motivos de protección se resumen (no se dice si es restricción, caso o señal)
  const RG_CODE = /^(rg_|vulnerability_signal|rg_risk_case_open|risk)/;
  const mask = (xs: string[]) => access.protection ? xs : [...new Set(xs.map((x) => (RG_CODE.test(x) ? 'protección del jugador' : x)))];
  const traits = [
    { label: `Etapa: ${access.protection || route.stage !== 'pausa_jr' ? route.label : 'Pausa por protección'}`, why: mask(route.reasons).join('; ') },
    { label: `Ciclo de vida: ${LIFECYCLE_LABELS[life]}`, why: 'Calculado desde la actividad propia (apuestas y depósitos) en las ventanas de 14 y 30 días.' },
    ...(route.mechanics_used.length ? [{ label: `Usa: ${route.mechanics_used.join(', ')}`, why: 'Participación registrada en las mecánicas de gamificación.' }] : []),
    { label: `Canales de marketing permitidos: ${Object.entries(decisions).filter(([, d]) => d.kind === 'allow').map(([c]) => c).join(', ') || 'ninguno'}`, why: 'Decisión del servicio de políticas: consentimiento, topes, horario y juego responsable.' },
    ...(persona ? [{ label: `Perfil de comportamiento: ${persona}`, why: 'Agrupación estadística de la base (no usa indicadores de protección).' }] : []),
    { label: `Pase de temporada: nivel ${pass.tier} de ${pass.tiers_total}`, why: 'XP de actividades del CRM; el XP de apuestas no cuenta.' },
  ];

  const dna = {
    player_id: p.player_id, as_of: now.toISOString(),
    data_use: 'Vista operativa. Los datos de protección y financieros no alimentan automatizaciones comerciales. Todo es seudonimizado.',
    traits,
    identity: { brand_id: p.brand_id, market: p.country?.value ?? null, locale: p.locale?.value ?? null, timezone: p.timezone?.value ?? null, registered_at: p.registered_at ?? null,
      kyc: p.kyc ? { status: p.kyc.value, source: p.kyc.source, as_of: p.kyc.occurred_at } : { status: 'pending', source: null, as_of: null },
      account_status: p.rg?.value === 'self_excluded' ? 'autoexcluida' : restricted ? 'con restricción' : 'activa', last_login: p.last_login ?? null, email_masked: p.email_masked?.value ?? null },
    consent: { consents: Object.fromEntries(Object.entries(p.consents).map(([k, v]) => [k, { granted: v!.value, source: v!.source, as_of: v!.occurred_at }])),
      marketing_channels: Object.fromEntries(Object.entries(decisions).map(([c, d]) => [c, { decision: d.kind, reasons: mask(d.reasons), policy_version: d.policy_version }])),
      incentives: { decision: incentive.kind, reasons: mask(incentive.reasons) }, preferences: p.preferences?.value ?? {} },
    journey: { stage: route.stage, label: route.label, lifecycle: life, reasons: mask(route.reasons), definition: route.definition, next_actions: route.actions.map((a) => (a.blocked_by ? { ...a, blocked_by: mask(a.blocked_by), why: access.protection ? a.why : a.why.replace(/Protección: .*/, 'Protección del jugador') } : access.protection ? a : { ...a, why: a.why.replace(/Protección: .*/, 'Protección del jugador') })) },
    gamification: {
      xp: lv ? { level: lv.level, points: lv.points, next_level: lv.next_level, percent_to_next: lv.percent_to_next, season } : null,
      pass: { tier: pass.tier, xp: pass.xp, claimable: pass.claimable },
      recognition: (() => { const r = app.recognition.view(tenant, p.brand_id, p.player_id); return r ? { level: r.level, score: r.score, next_level: r.next_level, percent_to_next: r.percent_to_next } : null; })(),
      medals: { owned: album.owned, total: album.total, sets_complete: album.sets.filter((s) => s.complete).map((s) => s.name), latest: album.latest ? { name: album.latest.name, rarity: album.latest.rarity_label, at: album.latest.at } : null },
      achievements: app.achievements.mine(tenant, p.brand_id, p.player_id).filter((a) => a.level).map((a) => ({ id: a.id, name: a.name, level: a.level!.label, at: a.level!.at })),
      challenges: app.challenges.enrollments(tenant).filter((e) => e.player_id === p.player_id).map((e) => ({ id: e.challenge_id, status: e.status, completed_periods: Object.values(e.periods).filter((x) => x.completed_at).length })),
      missions: app.gamification.playerView(tenant, p.player_id).missions.filter((m) => m.value > 0 || m.completed_at).map((m) => ({ id: m.id, name: m.name, value: m.value, target: m.target, completed: !!m.completed_at })),
      tournaments: app.games.tournaments(tenant).filter((t) => app.games.isEnrolled(tenant, p.player_id, t.id) || app.games.standings(tenant, t.id).some((s) => s.player_id === p.player_id)).map((t) => ({ id: t.id, name: t.name, status: t.status, rank: app.games.standings(tenant, t.id).find((s) => s.player_id === p.player_id)?.rank ?? null })),
      contests: app.contests.playerView(tenant, p.player_id, (x) => x).filter((c) => c.entered).map((c) => ({ id: c.id, name: c.name, status: c.status, entry: c.entry_status, won: c.result?.won ?? null })),
    },
    // saldos separados: no hay conversión entre ellos sin una regla autorizada
    wallets: { xp: lv?.points ?? 0, coins: app.store.balance(tenant, p.player_id), tournament_tickets: app.tickets.balance(tenant, p.player_id), achievement_score: album.owned, real_money: 'no se muestra: vive en el PAM' },
    rewards: { received: grants.map((g) => ({ reward_id: g.reward_id, status: g.status, at: g.created_at })), redeemed: app.store.redemptions(tenant, p.player_id).map((r) => ({ item_id: r.item_id, status: r.status, at: r.at })),
      gifts: app.gifts.mine(tenant, p.player_id).map((g) => ({ id: g.gift_id, status: g.status })) },
    campaigns: receipts.slice(-20).reverse().map((r) => ({ at: r.at, channel: r.channel, template: r.template, status: r.status, reason: r.reason ?? null, journey: r.origin?.journey_id ?? null })),
    support: p.support ? { open: p.support.open.length, created: p.support.created, resolved: p.support.resolved, last_at: p.support.last_at ?? null, avg_satisfaction: p.support.satisfaction.length ? +(p.support.satisfaction.reduce((a, b) => a + b, 0) / p.support.satisfaction.length).toFixed(2) : null } : { open: 0, created: 0, resolved: 0, last_at: null, avg_satisfaction: null, note: 'Sin fuente de soporte conectada (support.ticket.*).' },
    protection: access.protection
      ? { use: PROTECT, rg_status: p.rg ? { status: p.rg.value, source: p.rg.source, as_of: p.rg.occurred_at } : null, risk_level: p.risk ? { level: p.risk.value, as_of: p.risk.occurred_at } : null, open_case: openCase ? { id: openCase.case_id, level: openCase.level, status: openCase.status, opened_at: openCase.opened_at } : null, limits: p.limits ?? {} }
      : { use: PROTECT, restricted, detail: 'Sin acceso al detalle de protección con tu rol.' },
    financial: access.financial
      ? { use: 'Observación y conciliación únicamente: no alimenta promociones.', currency: p.stats.currency ?? null, deposits_minor: p.stats.deposits_minor, deposit_count: p.stats.deposit_count, withdrawals_minor: p.stats.withdrawals_minor, bets: products, first_deposit_at: p.stats.first_deposit_at ?? null }
      : { detail: 'Sin acceso a indicadores financieros con tu rol.' },
    // historial de decisiones automáticas: qué pasó, cuándo, qué regla y versión, qué resultado
    decisions: [
      ...receipts.map((r) => ({ at: r.at, kind: 'envío', what: `${r.template} por ${r.channel}`, rule: r.origin ? `recorrido ${r.origin.journey_id} v${r.origin.version} · nodo ${r.origin.node_id}` : 'manual', result: r.status, reason: r.reason ?? null })),
      ...app.runtime.instances(tenant, { player_id: p.player_id }).map((i) => ({ at: i.trace[0]?.at ?? iso(now), kind: 'recorrido', what: `${i.journey_id} v${i.version}`, rule: i.arm ? `grupo ${i.arm}` : 'sin grupo de control', result: i.status, reason: null })),
      ...grants.map((g) => ({ at: g.created_at, kind: 'recompensa', what: g.reward_id, rule: 'presupuesto y política de incentivos', result: g.status, reason: g.reason ?? null })),
    ].sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 60),
    events: app.events.list(tenant, { customer: p.player_id, limit: 40 }).map((e) => ({ at: e.timestamp, type: e.event_type, source: e.source })),
    audit: access.audit ? app.audit.list(tenant).filter((a) => a.subject === p.player_id || a.actor === `player:${p.player_id}`).slice(-40).reverse().map((a) => ({ at: a.at, action: a.action, actor: a.actor, seq: a.seq })) : null,
  };
  return dna;
}
const iso = (d: Date) => d.toISOString();
