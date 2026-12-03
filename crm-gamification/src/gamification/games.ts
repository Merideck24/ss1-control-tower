/**
 * Torneos (G4) y mini-juegos (G5).
 * Torneos: reglas fijadas al iniciar (hash), inscripción opcional, eventos tardíos con margen, ranking
 * reproducible desde los eventos (desempate: quien alcanzó su puntaje antes, luego id), cierre con
 * conciliación y aprobación de resultados por otra persona antes de pagar; premios idempotentes. Mini-juegos: tiradas gratuitas, tabla de premios explícita y
 * azar auditable por compromiso-revelación (sha256 de la semilla publicado; la semilla se revela al rotar).
 * Exclusiones: gamificación desactivada y restricción de juego responsable.
 */
import type { AuditLog } from '../audit/audit.ts';
import type { EventEnvelope } from '../domain/events.ts';
import type { LoyaltyService } from '../loyalty/loyalty.ts';
import type { PolicyEngine } from '../policy/policyEngine.ts';
import type { PlayerProfile } from '../profile/projection.ts';
import type { RewardService } from '../rewards/rewards.ts';
import { canonical } from '../journeys/registry.ts';
import { DomainError, sha256, uuid, type Clock } from '../shared/util.ts';
import type { RealtimeHub } from './realtime.ts';
import { rgIneligibility } from './safeguards.ts';

type Deps = { clock: Clock; audit: AuditLog; loyalty: LoyaltyService; rewards: RewardService; policy: PolicyEngine; profile: (t: string, p: string) => PlayerProfile | undefined; realtime?: RealtimeHub; riskHold?: (t: string, p: string) => boolean; tickets?: import('./tickets.ts').TicketService };
export type TournamentEntry = { tenant_id: string; tournament_id: string; player_id: string; enrolled_at?: string; events: ScoreEvent[] };
/** Premio instantáneo: XP, bono del catálogo (giros gratis, apuesta gratis, compra de bonificación), monedas, boletos,
 * un reto secreto, una medalla o niveles del pase (XP de actividad, que sí avanza el pase). */
export type Prize = { xp?: number; reward_id?: string; coins?: number; tickets?: number; challenge_id?: string; medal?: string; pass_tiers?: number };
const excluded = (d: Deps, p: PlayerProfile | undefined) => !p || d.loyalty.isOptedOut(p.tenant_id, p.player_id) || (!!p.rg && p.rg.value !== 'none');
/** Ruleta: además, sin caso abierto ni señal de riesgo reciente (mismas salvaguardas que retos y regalos). */
const spinBlocked = (d: Deps, p: PlayerProfile | undefined) => !p || rgIneligibility({ loyalty: d.loyalty, riskHold: d.riskHold }, p, d.clock.now().toISOString()).length > 0;

// ---------------- Torneos ----------------
export type Tournament = {
  id: string; tenant_id: string; brand_id: string; name: string;
  /** C-6: además de las métricas por apuestas, métricas sin apuestas: XP de actividad del CRM, retos completados y aciertos en predicciones */
  metric: 'bet_count' | 'stake_capped' | ActivityMetric; stake_cap_minor?: number; product?: 'casino' | 'sports';
  starts_at: string; ends_at: string; min_score: number;
  prizes: { from: number; to: number; prize: Prize }[];
  /** 'auto': cuenta cualquier jugador elegible; 'opt_in': solo quien se inscribe */
  enrollment?: 'auto' | 'opt_in';
  /** minutos tras el fin en que todavía se aceptan eventos ocurridos dentro de la ventana (llegan tarde) */
  late_grace_minutes?: number;
  /** boletos de participación que cuesta inscribirse (0 = gratis); exige inscripción voluntaria */
  entry_tickets?: number;
  /** quién ve la clasificación desde el sitio: todos, solo participantes, o nadie (solo backoffice) */
  leaderboard_visibility?: 'public' | 'participants' | 'hidden';
  status: 'draft' | 'pending_approval' | 'active' | 'results_pending' | 'finished' | 'cancelled'; created_by: string; approved_by?: string;
  /** cancelación (sin premios; los boletos de entrada se devuelven) */
  cancelled?: { by: string; at: string; reason: string; refunded_tickets: number };
  version?: number; rules_hash?: string; activated_at?: string;
  late?: { accepted: number; rejected_after_grace: number; ignored_after_close: number };
  /** cierre: resultado conciliado desde los eventos, a la espera de aprobación (sin premios todavía) */
  results?: { closed_by: string; at: string; hash: string; standings: Standing[]; excluded: number; planned: { player_id: string; rank: number; prize: Prize }[] };
  final?: { at: string; hash: string; standings: Standing[]; excluded: number; payouts: { player_id: string; rank: number; status: string }[]; approved_by?: string };
};
export const ACTIVITY_METRICS = ['activity_xp', 'challenges_completed', 'prediction_hits'] as const;
export type ActivityMetric = typeof ACTIVITY_METRICS[number];
export const isActivityMetric = (m: string): m is ActivityMetric => (ACTIVITY_METRICS as readonly string[]).includes(m);
export type ScoreEvent = { player_id: string; event_id: string; at: string; points: number };
export type Standing = { rank: number; player_id: string; score: number; reached_at: string };
/** Reglas que se fijan al iniciar (su hash se verifica al aprobar resultados). */
export const tournamentRules = (t: Tournament) => ({ id: t.id, brand_id: t.brand_id, metric: t.metric, stake_cap_minor: t.stake_cap_minor ?? null, product: t.product ?? null, starts_at: t.starts_at, ends_at: t.ends_at, min_score: t.min_score, prizes: t.prizes, enrollment: t.enrollment ?? 'auto', late_grace_minutes: t.late_grace_minutes ?? 60, ...(t.entry_tickets ? { entry_tickets: t.entry_tickets } : {}) });

/** Ranking puro y determinista: mismo conjunto de eventos ⇒ mismo resultado, en cualquier orden. */
export function rankTournament(events: readonly ScoreEvent[], minScore = 0): Standing[] {
  const seen = new Set<string>();
  const sorted = [...events].sort((a, b) => a.at.localeCompare(b.at) || a.event_id.localeCompare(b.event_id));
  const acc = new Map<string, { score: number; reached_at: string }>();
  for (const e of sorted) {
    if (seen.has(e.event_id)) continue; seen.add(e.event_id);
    const a = acc.get(e.player_id) ?? { score: 0, reached_at: e.at };
    a.score += e.points; a.reached_at = e.at; acc.set(e.player_id, a);
  }
  return [...acc].filter(([, a]) => a.score >= minScore && a.score > 0)
    .sort((x, y) => y[1].score - x[1].score || x[1].reached_at.localeCompare(y[1].reached_at) || x[0].localeCompare(y[0]))
    .map(([player_id, a], i) => ({ rank: i + 1, player_id, score: a.score, reached_at: a.reached_at }));
}
export const standingsHash = (s: readonly Standing[]) => sha256(JSON.stringify(s.map((x) => [x.rank, x.player_id, x.score, x.reached_at])));

// ---------------- Mini-juegos ----------------
export type MiniGame = {
  id: string; tenant_id: string; brand_id: string; name: string; kind: 'wheel' | 'box';
  spins_per_day: number; prizes: { id: string; label: string; weight: number; prize: Prize; /** premio y etiqueta donde la compra de bonificación no está permitida */ alt?: { label: string; prize: Prize } }[];
  /** giros extra con boletos de participación (nunca con dinero): costo por giro y máximo por día */
  ticket_spin_cost?: number; extra_spins_per_day?: number;
  status: 'active' | 'paused' | 'pending_approval'; created_by: string; approved_by?: string;
};
export type Seed = { seed: string; commit: string; from: string; revealed_at?: string };
export type Spin = { request_id: string; player_id: string; game_id: string; nonce: number; commit: string; outcome: string; label: string; at: string; reward_status: string; paid_tickets?: number };

/** Resultado verificable: u = primeros 52 bits de sha256(seed:player:nonce) / 2^52 → premio por pesos acumulados. */
export function outcomeFor(seed: string, player: string, nonce: number, prizes: MiniGame['prizes']): MiniGame['prizes'][number] {
  const h = sha256(`${seed}:${player}:${nonce}`);
  const u = parseInt(h.slice(0, 13), 16) / 2 ** 52;
  const total = prizes.reduce((s, p) => s + p.weight, 0);
  let acc = 0;
  for (const p of prizes) { acc += p.weight / total; if (u < acc) return p; }
  return prizes[prizes.length - 1];
}

const DAYF = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota', year: 'numeric', month: '2-digit', day: '2-digit' });

export class GamesService {
  #d: Deps;
  #tournaments = new Map<string, Tournament>();
  #games = new Map<string, MiniGame>();
  #seeds = new Map<string, Seed[]>(); // tenant::game → historial (último = vigente)
  #spins = new Map<string, Spin>(); // request_id
  #nonces = new Map<string, number>(); // tenant::game::player
  constructor(d: Deps) { this.#d = d; }

  // ---- torneos ----
  /** Persistencia: torneos y puntajes que cambiaron. */
  onChange?: (x: { tournaments?: Tournament[]; entries?: TournamentEntry[] }) => void;
  onRewarded?: (x: import('./challenges.ts').Rewarded) => void;
  /** inscripción en un torneo (medalla de debut) */
  onEnrolled?: (tenant: string, player: string, id: string) => void;
  #entries = new Map<string, TournamentEntry>(); // tenant::tournament::player (inscripción y eventos de puntaje)
  #entry(t: string, id: string, p: string) { const k = `${t}::${id}::${p}`; let e = this.#entries.get(k); if (!e) this.#entries.set(k, (e = { tenant_id: t, tournament_id: id, player_id: p, events: [] })); return e; }

  saveTournament(actor: { id: string; tenant_id: string }, t: Omit<Tournament, 'tenant_id' | 'status' | 'created_by' | 'approved_by' | 'final'>): Tournament {
    if (!/^[\w-]{3,48}$/.test(t.id)) throw new DomainError('invalid_tournament', 'id inválido');
    if (!Array.isArray(t.prizes) || !t.prizes.length || t.prizes.some((p) => !p || typeof p !== 'object' || !p.prize) || t.prizes.some((p) => p.from < 1 || p.to < p.from || (!p.prize.xp && !p.prize.reward_id))) throw new DomainError('invalid_tournament', 'premios inválidos');
    if (!['bet_count', 'stake_capped', ...ACTIVITY_METRICS].includes(t.metric)) throw new DomainError('invalid_tournament', 'métrica inválida');
    if (isActivityMetric(t.metric) && t.product) throw new DomainError('invalid_tournament', 'las métricas sin apuestas no se filtran por producto');
    if (t.metric === 'stake_capped' && !(t.stake_cap_minor! > 0)) throw new DomainError('invalid_tournament', 'stake_capped requiere stake_cap_minor');
    if (Date.parse(t.ends_at) <= Date.parse(t.starts_at)) throw new DomainError('invalid_tournament', 'ventana inválida');
    if (t.late_grace_minutes !== undefined && !(Number.isInteger(t.late_grace_minutes) && t.late_grace_minutes >= 0 && t.late_grace_minutes <= 1440)) throw new DomainError('invalid_tournament', 'margen de eventos tardíos: 0 a 1.440 minutos');
    if (t.enrollment && !['auto', 'opt_in'].includes(t.enrollment)) throw new DomainError('invalid_tournament', 'inscripción inválida');
    if (t.entry_tickets !== undefined && !(Number.isInteger(t.entry_tickets) && t.entry_tickets >= 0 && t.entry_tickets <= 20)) throw new DomainError('invalid_tournament', 'boletos de entrada: 0 a 20');
    if (t.entry_tickets && t.enrollment !== 'opt_in') throw new DomainError('invalid_tournament', 'un torneo con boletos de entrada necesita inscripción voluntaria');
    if (t.leaderboard_visibility && !['public', 'participants', 'hidden'].includes(t.leaderboard_visibility)) throw new DomainError('invalid_tournament', 'visibilidad inválida');
    const k = `${actor.tenant_id}::${t.id}`;
    const prev = this.#tournaments.get(k);
    if (prev && prev.status !== 'draft') throw new DomainError('invalid_state', `Las reglas se fijaron al iniciar (versión ${prev.version ?? 1}, hash ${prev.rules_hash?.slice(0, 12) ?? '—'}): crea un torneo nuevo para cambiarlas.`);
    const out: Tournament = { ...structuredClone(t), tenant_id: actor.tenant_id, status: 'draft', created_by: actor.id, version: (prev?.version ?? 0) + 1 };
    this.#tournaments.set(k, out);
    this.#d.audit.record(actor.tenant_id, actor.id, 'tournament.draft_saved', t.id, { metric: t.metric, version: out.version });
    this.onChange?.({ tournaments: [out] });
    return out;
  }
  activateTournament(actor: { id: string; tenant_id: string; canApprove: boolean }, id: string): Tournament {
    const t = this.tournament(actor.tenant_id, id);
    if (!t) throw new DomainError('not_found', id);
    const costly = t.prizes.some((p) => p.prize.reward_id);
    if (costly && t.status === 'draft') { t.status = 'pending_approval'; this.onChange?.({ tournaments: [t] }); return t; }
    if (costly) {
      if (t.status !== 'pending_approval') throw new DomainError('invalid_state', t.status);
      if (!actor.canApprove) throw new DomainError('forbidden', 'requiere aprobador');
      if (t.created_by === actor.id) throw new DomainError('segregation_of_duties', 'el autor no puede aprobar su torneo');
      t.approved_by = actor.id;
    } else if (t.status !== 'draft') throw new DomainError('invalid_state', t.status);
    t.status = 'active'; t.activated_at = this.#d.clock.now().toISOString();
    // reglas fijadas: cualquier cambio posterior es un torneo nuevo; el hash se vuelve a verificar al aprobar resultados
    t.rules_hash = sha256(canonical(tournamentRules(t)));
    t.late = { accepted: 0, rejected_after_grace: 0, ignored_after_close: 0 };
    this.#d.audit.record(t.tenant_id, actor.id, 'tournament.activated', id, { version: t.version ?? 1, rules_hash: t.rules_hash });
    this.onChange?.({ tournaments: [t] });
    return t;
  }
  tournament(tenant: string, id: string) { return this.#tournaments.get(`${tenant}::${id}`); }
  tournaments(tenant: string) { return [...this.#tournaments.values()].filter((t) => t.tenant_id === tenant); }
  #scoresOf(tenant: string, id: string) { return [...this.#entries.values()].filter((e) => e.tenant_id === tenant && e.tournament_id === id).flatMap((e) => e.events); }
  /** Clasificación en vivo (o la aprobada). */
  standings(tenant: string, id: string) { const t = this.tournament(tenant, id); return t?.final?.standings ?? t?.results?.standings ?? (t ? rankTournament(this.#scoresOf(tenant, id), t.min_score) : []); }
  /** Reconstrucción desde los eventos de puntaje: misma entrada ⇒ mismo resultado y mismo hash. */
  rebuild(tenant: string, id: string) {
    const t = this.tournament(tenant, id);
    if (!t) throw new DomainError('not_found', id);
    const raw = rankTournament(this.#scoresOf(tenant, id), t.min_score);
    return { raw, hash: standingsHash(raw), events: this.#scoresOf(tenant, id).length };
  }

  /** Inscripción voluntaria (torneos «opt_in»). Juego responsable: no se inscribe quien tiene restricción o señal. */
  enrollTournament(tenant: string, player: string, id: string) {
    const t = this.tournament(tenant, id);
    if (!t || t.status !== 'active') throw new DomainError('not_found', 'Torneo inexistente o no activo.');
    const p = this.#d.profile(tenant, player);
    if (!p || p.brand_id !== t.brand_id) throw new DomainError('not_eligible', 'Es de otra marca.');
    const why = rgIneligibility({ loyalty: this.#d.loyalty, riskHold: this.#d.riskHold }, p, this.#d.clock.now().toISOString());
    if (why.length) throw new DomainError('not_eligible', `No puedes inscribirte: ${why.join(', ')}.`);
    const e = this.#entry(tenant, id, player);
    if (!e.enrolled_at) {
      // boletos de entrada: se cobran una sola vez por torneo y jugador
      if (t.entry_tickets) { if (!this.#d.tickets) throw new DomainError('no_tickets', 'Boletos no disponibles.'); this.#d.tickets.spend(tenant, player, t.entry_tickets, `torneo: ${t.name}`, `tournament:${id}:${player}`); }
      e.enrolled_at = this.#d.clock.now().toISOString(); this.#d.audit.record(tenant, player, 'tournament.enrolled', id, { tickets: t.entry_tickets ?? 0 }); this.onChange?.({ entries: [e] });
      this.onEnrolled?.(tenant, player, id);
    }
    return e;
  }
  isEnrolled(tenant: string, player: string, id: string) { return !!this.#entries.get(`${tenant}::${id}::${player}`)?.enrolled_at; }
  participants(tenant: string, id: string) { return [...this.#entries.values()].filter((e) => e.tenant_id === tenant && e.tournament_id === id && (e.enrolled_at || e.events.length)).map((e) => e.player_id); }

  onEvent(e: EventEnvelope, p: PlayerProfile | undefined) {
    if (e.event_type !== 'bet.settled' || excluded(this.#d, p)) return;
    this.#score('bet', e.tenant_id, e.brand_id, e.player_id, e.event_id, e.occurred_at, (t) => {
      const pl = (e as EventEnvelope<'bet.settled'>).payload;
      if (t.product && pl.product !== t.product) return 0;
      const stake = pl.stake.amount_minor;
      if (stake === 0) return 0; // un premio no es una apuesta
      // una reversión (stake negativo) descuenta lo que había sumado la apuesta
      return (stake > 0 ? 1 : -1) * (t.metric === 'bet_count' ? 1 : Math.min(Math.abs(stake), t.stake_cap_minor!));
    });
  }

  /** C-6: puntaje sin apuestas (XP de actividad, reto completado, acierto en predicción). Idempotente por ref. */
  onActivity(tenant: string, player: string, metric: ActivityMetric, points: number, ref: string) {
    const p = this.#d.profile(tenant, player);
    if (!p || excluded(this.#d, p) || points <= 0) return;
    const at = this.#d.clock.now().toISOString();
    this.#score('activity', tenant, p.brand_id, player, `${metric}:${ref}`, at, (t) => (t.metric === metric ? points : 0));
  }

  #score(kind: 'bet' | 'activity', tenant: string, brand: string, player: string, eventId: string, occurredAt: string, pointsFor: (t: Tournament) => number) {
    const now = this.#d.clock.now().getTime();
    for (const t of this.tournaments(tenant)) {
      if ((kind === 'activity') !== isActivityMetric(t.metric)) continue;
      if (t.brand_id !== brand || occurredAt < t.starts_at || occurredAt > t.ends_at) continue;
      if (t.status === 'results_pending' || t.status === 'finished') { if (t.late) { t.late.ignored_after_close++; this.onChange?.({ tournaments: [t] }); } continue; }
      if (t.status !== 'active') continue;
      const points = pointsFor(t);
      if (points === 0) continue;
      if (t.enrollment === 'opt_in' && !this.isEnrolled(tenant, player, t.id)) continue;
      // evento que llega después del fin: cuenta dentro del margen; fuera del margen se registra y no cuenta
      const lateBy = now - Date.parse(t.ends_at);
      if (lateBy > 0) {
        t.late ??= { accepted: 0, rejected_after_grace: 0, ignored_after_close: 0 };
        if (lateBy > (t.late_grace_minutes ?? 60) * 60_000) { t.late.rejected_after_grace++; this.onChange?.({ tournaments: [t] }); continue; }
        t.late.accepted++;
      }
      const en = this.#entry(tenant, t.id, player);
      if (en.events.some((x) => x.event_id === eventId)) continue;
      en.events.push({ player_id: player, event_id: eventId, at: occurredAt, points });
      this.onChange?.({ tournaments: lateBy > 0 ? [t] : [], entries: [en] });
      const me = this.standings(tenant, t.id).find((s) => s.player_id === player);
      this.#d.realtime?.publish(tenant, player, 'leaderboard.updated', { board: 'tournament', id: t.id, rank: me?.rank ?? null, score: me?.score ?? 0 });
    }
  }

  /** Cancelar un torneo que no tiene resultados: sin premios, con motivo, y devolviendo los boletos de entrada. */
  cancelTournament(actor: { id: string; tenant_id: string }, id: string, reason: string) {
    const t = this.tournament(actor.tenant_id, id);
    if (!t) throw new DomainError('not_found', id);
    if (t.status === 'cancelled') return t; // idempotente
    if (!['draft', 'pending_approval', 'active'].includes(t.status)) throw new DomainError('invalid_state', 'Un torneo cerrado o con resultados no se cancela.');
    if (typeof reason !== 'string' || reason.trim().length < 10) throw new DomainError('reason_required', 'Motivo de la cancelación: al menos 10 caracteres (queda en la auditoría).');
    let refunded = 0;
    if (t.entry_tickets && this.#d.tickets) for (const e of this.#entries.values()) {
      if (e.tenant_id !== t.tenant_id || e.tournament_id !== id || !e.enrolled_at) continue;
      if (this.#d.tickets.refund(t.tenant_id, e.player_id, t.entry_tickets, `torneo cancelado: ${t.name}`, `tournament:${id}:${e.player_id}`)) refunded += t.entry_tickets;
    }
    t.status = 'cancelled'; t.cancelled = { by: actor.id, at: this.#d.clock.now().toISOString(), reason: reason.trim(), refunded_tickets: refunded };
    this.#d.audit.record(t.tenant_id, actor.id, 'tournament.cancelled', id, { reason: reason.trim(), refunded_tickets: refunded });
    this.onChange?.({ tournaments: [t] });
    return t;
  }

  /**
   * Cierre: reconstruye la clasificación desde los eventos, aplica exclusiones de juego responsable al
   * momento del cierre y propone los premios. No paga: los resultados esperan aprobación de otra persona.
   */
  finalizeTournament(actor: { id: string; tenant_id: string }, id: string): Tournament {
    const t = this.tournament(actor.tenant_id, id);
    if (!t) throw new DomainError('not_found', id);
    if (t.status === 'finished' || t.status === 'results_pending') return t; // idempotente
    if (t.status !== 'active') throw new DomainError('invalid_state', t.status);
    if (this.#d.clock.now().toISOString() < t.ends_at) throw new DomainError('not_ended', 'el torneo aún no termina');
    const { raw } = this.rebuild(t.tenant_id, id);
    const eligible = raw.filter((s) => !excluded(this.#d, this.#d.profile(t.tenant_id, s.player_id))).map((s, i) => ({ ...s, rank: i + 1 }));
    const planned = eligible.flatMap((s) => { const tier = t.prizes.find((p) => s.rank >= p.from && s.rank <= p.to); return tier ? [{ player_id: s.player_id, rank: s.rank, prize: tier.prize }] : []; });
    t.results = { closed_by: actor.id, at: this.#d.clock.now().toISOString(), hash: standingsHash(eligible), standings: eligible, excluded: raw.length - eligible.length, planned };
    t.status = 'results_pending';
    this.#d.audit.record(t.tenant_id, actor.id, 'tournament.closed', id, { hash: t.results.hash, planned: planned.length, excluded: t.results.excluded, late: t.late ?? null });
    this.onChange?.({ tournaments: [t] });
    return t;
  }

  /** Aprobación de resultados (otra persona): verifica reglas y hash, revalida política y paga con clave idempotente. */
  approveResults(actor: { id: string; tenant_id: string }, id: string): Tournament {
    const t = this.tournament(actor.tenant_id, id);
    if (!t) throw new DomainError('not_found', id);
    if (t.status === 'finished') return t; // idempotente
    if (t.status !== 'results_pending' || !t.results) throw new DomainError('invalid_state', 'Primero cierra el torneo.');
    if (actor.id === t.results.closed_by || actor.id === t.created_by) throw new DomainError('segregation_of_duties', 'Quien crea o cierra el torneo no aprueba sus resultados.');
    if (t.rules_hash && sha256(canonical(tournamentRules(t))) !== t.rules_hash) throw new DomainError('rules_changed', 'Las reglas no coinciden con las fijadas al iniciar.');
    if (standingsHash(t.results.standings) !== t.results.hash) throw new DomainError('results_changed', 'La clasificación no coincide con la del cierre.');
    const payouts: { player_id: string; rank: number; status: string }[] = [];
    for (const pl of t.results.planned) {
      const p = this.#d.profile(t.tenant_id, pl.player_id)!;
      const ref = `tournament:${id}:${pl.player_id}`;
      let status = 'xp_awarded';
      if (excluded(this.#d, p)) { payouts.push({ player_id: pl.player_id, rank: pl.rank, status: 'suppressed:rg_at_approval' }); continue; }
      if (pl.prize.xp) this.#d.loyalty.award(t.tenant_id, p.brand_id, pl.player_id, pl.prize.xp, `tournament:${id}`, ref);
      if (pl.prize.reward_id) {
        const dec = this.#d.policy.decide({ profile: p, purpose: 'marketing', incentive: true });
        status = dec.kind === 'allow' ? this.#d.rewards.grant({ tenant_id: t.tenant_id, player_id: pl.player_id, reward_id: pl.prize.reward_id, idempotency_key: ref, actor: `tournament:${id}` }).status : `suppressed:${dec.reasons.join(',')}`;
      }
      payouts.push({ player_id: pl.player_id, rank: pl.rank, status });
      if (status === 'xp_awarded' || status === 'confirmed') this.onRewarded?.({ tenant: t.tenant_id, player: pl.player_id, source: 'tournament', ref, rank: pl.rank });
      this.#d.realtime?.publish(t.tenant_id, pl.player_id, 'tournament.result', { tournament_id: id, name: t.name, rank: pl.rank, status });
    }
    t.final = { at: this.#d.clock.now().toISOString(), hash: t.results.hash, standings: t.results.standings, excluded: t.results.excluded, payouts, approved_by: actor.id };
    t.status = 'finished';
    this.#d.audit.record(t.tenant_id, actor.id, 'tournament.results_approved', id, { hash: t.final.hash, payouts: payouts.length });
    this.onChange?.({ tournaments: [t] });
    return t;
  }
  entries(tenant: string) { return [...this.#entries.values()].filter((e) => e.tenant_id === tenant); }
  restore(x: { tournaments?: Tournament[]; entries?: TournamentEntry[] }) {
    for (const t of x.tournaments ?? []) this.#tournaments.set(`${t.tenant_id}::${t.id}`, t);
    for (const e of x.entries ?? []) {
      const cur = this.#entries.get(`${e.tenant_id}::${e.tournament_id}::${e.player_id}`);
      // une eventos: un puntaje registrado aquí no se pierde por una copia más vieja
      const events = [...(cur?.events ?? [])]; for (const ev of e.events) if (!events.some((x) => x.event_id === ev.event_id)) events.push(ev);
      this.#entries.set(`${e.tenant_id}::${e.tournament_id}::${e.player_id}`, { ...e, enrolled_at: cur?.enrolled_at ?? e.enrolled_at, events });
    }
  }

  // ---- mini-juegos ----
  saveGame(actor: { id: string; tenant_id: string }, g: Omit<MiniGame, 'tenant_id' | 'created_by' | 'status'>, o: { requireApproval?: boolean } = {}): MiniGame {
    if (!g || typeof g !== 'object' || !/^[\w-]{3,48}$/.test(String(g.id ?? ''))) throw new DomainError('invalid_game', 'id: 3 a 48 letras, números o guiones');
    if (typeof g.name !== 'string' || !g.name.trim() || !['wheel', 'box'].includes(g.kind) || typeof g.brand_id !== 'string') throw new DomainError('invalid_game', 'nombre, tipo (ruleta o caja) y marca obligatorios');
    if (!(Number.isInteger(g.spins_per_day) && g.spins_per_day >= 0 && g.spins_per_day <= 5)) throw new DomainError('invalid_game', 'giros gratis por día: 0 a 5');
    if (!Array.isArray(g.prizes) || g.prizes.length < 1 || g.prizes.length > 16 || g.prizes.some((p) => !p || typeof p !== 'object' || typeof p.id !== 'string' || typeof p.label !== 'string' || !p.label || typeof p.prize !== 'object' || p.prize === null)) throw new DomainError('invalid_game', 'premios: hasta 16, cada uno con id, etiqueta y premio');
    if (new Set(g.prizes.map((p) => p.id)).size !== g.prizes.length) throw new DomainError('invalid_game', 'ids de premio repetidos');
    if (!g.prizes.length || g.prizes.some((p) => !(p.weight > 0))) throw new DomainError('invalid_game', 'pesos inválidos');
    const empty = (p: Prize) => !p.xp && !p.reward_id && !p.coins && !p.tickets && !p.challenge_id && !p.medal && !p.pass_tiers;
    if (!g.prizes.some((p) => empty(p.prize))) throw new DomainError('invalid_game', 'incluye una opción sin premio para controlar el costo');
    const totalW = g.prizes.reduce((s, p) => s + p.weight, 0);
    // reglas para ruletas creadas desde la API (las configura una persona y las aprueba otra)
    if (o.requireApproval && g.prizes.filter((p) => empty(p.prize)).reduce((s, p) => s + p.weight, 0) / totalW < 0.05) throw new DomainError('invalid_game', 'la opción sin premio debe tener al menos 5 % de probabilidad');
    if (o.requireApproval) for (const p of g.prizes) for (const [k, max] of [['xp', 1000], ['coins', 1000], ['tickets', 10]] as const) {
      const v = (p.prize as Record<string, unknown>)[k];
      if (v !== undefined && !(Number.isInteger(v) && (v as number) > 0 && (v as number) <= max)) throw new DomainError('invalid_game', `${k}: entero entre 1 y ${max} por premio`);
    }
    if (g.ticket_spin_cost !== undefined && !(Number.isInteger(g.ticket_spin_cost) && g.ticket_spin_cost >= 1 && g.ticket_spin_cost <= 10)) throw new DomainError('invalid_game', 'costo en boletos: 1 a 10');
    if (g.extra_spins_per_day !== undefined && !(Number.isInteger(g.extra_spins_per_day) && g.extra_spins_per_day >= 0 && g.extra_spins_per_day <= 5)) throw new DomainError('invalid_game', 'giros extra por día: 0 a 5');
    for (const p of g.prizes) if (p.prize.pass_tiers !== undefined && !(Number.isInteger(p.prize.pass_tiers) && p.prize.pass_tiers >= 1 && p.prize.pass_tiers <= 2)) throw new DomainError('invalid_game', 'niveles del pase: 1 o 2');
    for (const p of g.prizes) if (p.prize.reward_id && !this.#d.rewards.item(actor.tenant_id, p.prize.reward_id)) throw new DomainError('invalid_game', `bono ${p.prize.reward_id} no existe`);
    // desde la API una ruleta nueva espera la aprobación de otra persona (premios y probabilidades son un incentivo)
    const out: MiniGame = { ...structuredClone(g), tenant_id: actor.tenant_id, status: o.requireApproval ? 'pending_approval' : 'active', created_by: actor.id };
    this.#games.set(`${actor.tenant_id}::${g.id}`, out);
    this.#rotate(actor.tenant_id, g.id);
    this.#d.audit.record(actor.tenant_id, actor.id, 'minigame.saved', g.id, { prizes: g.prizes.map((p) => [p.id, p.weight]) });
    this.#emitGame(actor.tenant_id, g.id);
    return out;
  }
  /** Persistencia: definición y semillas (la semilla vigente es secreta: nunca sale por la API). */
  onGame?: (tenant: string, g: MiniGame, seeds: Seed[]) => void;
  #emitGame(tenant: string, id: string) { const g = this.game(tenant, id); if (g) this.onGame?.(tenant, structuredClone(g), structuredClone(this.#seeds.get(`${tenant}::${id}`) ?? [])); }
  /** Aprobar una ruleta pendiente (otra persona). */
  approveGame(actor: { id: string; tenant_id: string }, id: string) {
    const g = this.game(actor.tenant_id, id);
    if (!g) throw new DomainError('not_found', id);
    if (g.status !== 'pending_approval') throw new DomainError('invalid_state', 'La ruleta no está pendiente de aprobación.');
    if (g.created_by === actor.id) throw new DomainError('segregation_of_duties', 'Quien crea la ruleta no la aprueba.');
    g.status = 'active'; g.approved_by = actor.id;
    this.#d.audit.record(actor.tenant_id, actor.id, 'minigame.approved', id, {});
    this.#emitGame(actor.tenant_id, id);
    return g;
  }
  /** Pausar o reanudar una ruleta: en pausa no se gira (ni gratis ni con boletos) y no aparece al jugador. */
  setGameStatus(actor: { id: string; tenant_id: string }, id: string, status: 'active' | 'paused') {
    const g = this.game(actor.tenant_id, id);
    if (!g) throw new DomainError('not_found', id);
    if (g.status === 'pending_approval') throw new DomainError('invalid_state', 'Primero se aprueba la ruleta.');
    if (g.status === status) return g;
    g.status = status;
    this.#d.audit.record(actor.tenant_id, actor.id, status === 'paused' ? 'minigame.paused' : 'minigame.resumed', id, {});
    this.#emitGame(actor.tenant_id, id);
    return g;
  }
  restoreGames(tenant: string, games: MiniGame[], seeds: Record<string, Seed[]>) {
    for (const g of games) { this.#games.set(`${tenant}::${g.id}`, structuredClone(g)); if (seeds[g.id]?.length) this.#seeds.set(`${tenant}::${g.id}`, structuredClone(seeds[g.id])); else this.#rotate(tenant, g.id); }
  }
  #rotate(tenant: string, id: string) {
    const k = `${tenant}::${id}`;
    const list = this.#seeds.get(k) ?? [];
    const now = this.#d.clock.now().toISOString();
    const cur = list.at(-1); if (cur) cur.revealed_at = now;
    const seed = sha256(uuid() + uuid());
    list.push({ seed, commit: sha256(seed), from: now });
    this.#seeds.set(k, list);
  }
  /** Rota la semilla: revela la anterior para verificación pública y publica el compromiso de la nueva. */
  rotateSeed(actor: { id: string; tenant_id: string }, id: string) {
    if (!this.game(actor.tenant_id, id)) throw new DomainError('not_found', id);
    this.#rotate(actor.tenant_id, id);
    this.#d.audit.record(actor.tenant_id, actor.id, 'minigame.seed_rotated', id, {});
    this.#emitGame(actor.tenant_id, id);
    return this.seeds(actor.tenant_id, id);
  }
  seeds(tenant: string, id: string) { return (this.#seeds.get(`${tenant}::${id}`) ?? []).map((s) => ({ commit: s.commit, from: s.from, revealed_at: s.revealed_at ?? null, seed: s.revealed_at ? s.seed : null })); }
  game(tenant: string, id: string) { return this.#games.get(`${tenant}::${id}`); }
  games(tenant: string) { return [...this.#games.values()].filter((g) => g.tenant_id === tenant); }

  spinsLeft(tenant: string, id: string, player: string): number {
    const g = this.game(tenant, id); if (!g) return 0;
    const today = DAYF.format(this.#d.clock.now());
    const used = [...this.#spins.values()].filter((s) => s.game_id === id && s.player_id === player && DAYF.format(new Date(s.at)) === today && this.#spinTenant(s) === tenant && !s.paid_tickets).length;
    return Math.max(0, g.spins_per_day - used);
  }
  /** Giros extra con boletos que quedan hoy. */
  extraLeft(tenant: string, id: string, player: string): number {
    const g = this.game(tenant, id); if (!g?.ticket_spin_cost) return 0;
    const today = DAYF.format(this.#d.clock.now());
    const used = [...this.#spins.values()].filter((s) => s.game_id === id && s.player_id === player && DAYF.format(new Date(s.at)) === today && this.#spinTenant(s) === tenant && s.paid_tickets).length;
    return Math.max(0, (g.extra_spins_per_day ?? 0) - used);
  }
  /** ¿Este premio es una compra de bonificación en un mercado que no la permite? */
  bonusBuyBlocked(tenant: string, p: PlayerProfile, prize: Prize) {
    return !!prize.reward_id && this.#d.rewards.item(tenant, prize.reward_id)?.reward_type === 'bonus_buy' && !this.#d.policy.policyFor(p)?.bonus_buy_allowed;
  }
  /** Ruleta vista por el jugador: espacios (con la alternativa donde aplique), probabilidades, giros y compromiso de la semilla. */
  playerWheel(tenant: string, id: string, player: string) {
    const g = this.game(tenant, id); const p = this.#d.profile(tenant, player);
    if (!g || !p) throw new DomainError('not_found', id);
    const total = g.prizes.reduce((s, x) => s + x.weight, 0);
    const segs = g.prizes.map((x) => { const alt = this.bonusBuyBlocked(tenant, p, x.prize) && x.alt; const pr = alt ? x.alt!.prize : x.prize; const item = pr.reward_id ? this.#d.rewards.item(tenant, pr.reward_id) : undefined;
      const kind = pr.reward_id ? (item?.reward_type ?? 'bonus') : pr.challenge_id ? 'challenge' : pr.medal ? 'medal' : pr.pass_tiers ? 'pass' : pr.tickets ? 'tickets' : pr.coins ? 'coins' : pr.xp ? 'xp' : 'none';
      return { id: x.id, label: alt ? x.alt!.label : x.label, kind, p: x.weight / total }; });
    const mine = this.spinsOf(tenant, id).filter((s) => s.player_id === player).slice(-5).reverse();
    return { id: g.id, name: g.name, status: g.status, segments: segs, spins_left: this.spinsLeft(tenant, id, player), extra_left: this.extraLeft(tenant, id, player), ticket_spin_cost: g.ticket_spin_cost ?? null,
      commit: this.seeds(tenant, id).at(-1)?.commit ?? null, recent: mine.map((s) => ({ outcome: s.outcome, label: s.label, at: s.at, reward_status: s.reward_status, paid_tickets: s.paid_tickets ?? 0 })) };
  }
  /** Premios instantáneos que no maneja este servicio (monedas, boletos, reto secreto, medalla, niveles del pase). Devuelve el estado. */
  onPrize?: (x: { tenant: string; player: string; brand: string; game: string; prize: Prize; ref: string }) => string;
  #spinTenant(s: Spin) { return s.request_id.split('|')[0]; }

  spin(tenant: string, id: string, player: string, requestId: string, o: { useTickets?: boolean } = {}): Spin {
    const key = `${tenant}|${requestId}`;
    const prev = this.#spins.get(key); if (prev) return prev; // idempotente por solicitud
    const g = this.game(tenant, id); const p = this.#d.profile(tenant, player);
    if (!g || g.status !== 'active') throw new DomainError('not_found', id);
    if (!p || p.brand_id !== g.brand_id) throw new DomainError('not_found', player);
    if (spinBlocked(this.#d, p)) throw new DomainError('not_eligible', 'jugador con gamificación desactivada, restricción de juego responsable o señal de riesgo reciente');
    let paid = 0;
    if (o.useTickets) {
      if (!g.ticket_spin_cost || !this.#d.tickets) throw new DomainError('no_ticket_spins', 'Esta ruleta no tiene giros con boletos.');
      if (this.extraLeft(tenant, id, player) <= 0) throw new DomainError('no_spins', 'Ya usaste los giros extra de hoy.');
      this.#d.tickets.spend(tenant, player, g.ticket_spin_cost, `giro extra: ${g.name}`, `spin:${key}`);
      paid = g.ticket_spin_cost;
    } else if (this.spinsLeft(tenant, id, player) <= 0) throw new DomainError('no_spins', 'sin tiradas disponibles hoy');
    const seed = this.#seeds.get(`${tenant}::${id}`)!.at(-1)!;
    const nk = `${tenant}::${id}::${player}`; const nonce = (this.#nonces.get(nk) ?? 0) + 1; this.#nonces.set(nk, nonce);
    const drawn = outcomeFor(seed.seed, player, nonce, g.prizes);
    // donde la compra de bonificación no está permitida, ese espacio entrega su alternativa (y así se muestra)
    const prize = this.bonusBuyBlocked(tenant, p, drawn.prize) && drawn.alt ? { ...drawn, label: drawn.alt.label, prize: drawn.alt.prize } : drawn;
    const ref = `minigame:${id}:${player}:${nonce}:${seed.commit.slice(0, 12)}`;
    let reward_status = 'sin_premio';
    if (prize.prize.xp) { this.#d.loyalty.award(tenant, p.brand_id, player, prize.prize.xp, `minigame:${id}`, ref); reward_status = 'xp_awarded'; }
    if (prize.prize.reward_id) {
      const item = this.#d.rewards.item(tenant, prize.prize.reward_id);
      const dec = this.#d.policy.decide({ profile: p, purpose: 'marketing', incentive: true });
      // compra de bonificación: solo si el mercado la permite (apagada por defecto)
      if (item?.reward_type === 'bonus_buy' && !this.#d.policy.policyFor(p)?.bonus_buy_allowed) reward_status = 'suppressed:bonus_buy_not_allowed_in_market';
      else reward_status = dec.kind === 'allow' ? this.#d.rewards.grant({ tenant_id: tenant, player_id: player, reward_id: prize.prize.reward_id, idempotency_key: ref, actor: `minigame:${id}` }).status : `suppressed:${dec.reasons.join(',')}`;
    }
    const extra = prize.prize.coins || prize.prize.tickets || prize.prize.challenge_id || prize.prize.medal || prize.prize.pass_tiers;
    if (extra && this.onPrize) { const st = this.onPrize({ tenant, player, brand: p.brand_id, game: id, prize: prize.prize, ref }); if (reward_status === 'sin_premio' || reward_status === 'xp_awarded') reward_status = st; }
    const s: Spin = { request_id: key, player_id: player, game_id: id, nonce, commit: seed.commit, outcome: prize.id, label: prize.label, at: this.#d.clock.now().toISOString(), reward_status, ...(paid ? { paid_tickets: paid } : {}) };
    this.#spins.set(key, s);
    this.onSpin?.(tenant, s);
    this.onSpun?.(tenant, s);
    this.#d.audit.record(tenant, `player:${player}`, 'minigame.spin', id, { nonce, outcome: prize.id, commit: seed.commit, reward_status });
    return s;
  }
  /** Persistencia de giros: los topes diarios sobreviven al reinicio. */
  onSpin?: (tenant: string, s: Spin) => void;
  /** cada giro (medalla «Primer giro») */
  onSpun?: (tenant: string, s: Spin) => void;
  restoreSpins(tenant: string, xs: Spin[]) { for (const s of xs) { this.#spins.set(s.request_id, s); const nk = `${tenant}::${s.game_id}::${s.player_id}`; this.#nonces.set(nk, Math.max(this.#nonces.get(nk) ?? 0, s.nonce)); } }
  spinsOf(tenant: string, id: string) { return [...this.#spins.values()].filter((s) => s.game_id === id && this.#spinTenant(s) === tenant); }
  /** Costo esperado por tirada (unidades mínimas) y XP esperado. */
  expected(tenant: string, g: MiniGame) {
    const total = g.prizes.reduce((s, p) => s + p.weight, 0);
    return {
      cost_per_spin_minor: Math.round(g.prizes.reduce((s, p) => s + (p.weight / total) * (p.prize.reward_id ? this.#d.rewards.item(tenant, p.prize.reward_id)?.value.amount_minor ?? 0 : 0), 0)),
      xp_per_spin: +g.prizes.reduce((s, p) => s + (p.weight / total) * (p.prize.xp ?? 0), 0).toFixed(2),
      probabilities: g.prizes.map((p) => ({ id: p.id, label: p.label, p: p.weight / total })),
    };
  }
}
