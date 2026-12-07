/**
 * C-2 · Puntos de fidelidad canjeables, en un libro propio separado del XP.
 *
 * - El XP (loyalty_ledger) queda solo para progresión: pase, nivel y escalera de reconocimiento.
 * - Los puntos se ganan con la actividad del CRM (1 punto por cada XP de actividad que no viene de apuestas)
 *   y se canjean en la tienda en los artículos que tienen precio en puntos. No se compran, no se cambian por
 *   dinero y no se transfieren.
 * - Libro append-only, idempotente por referencia, nunca negativo. Persistido en points_ledger (migración 010).
 * - Migración de saldos (decisión C-2 del 2 de diciembre de 2026): una sola vez por jugador, 1 punto por cada
 *   punto del saldo de fidelidad de la temporada vigente, con vista previa, aprobación de otra persona y
 *   registro en la auditoría. El XP no se toca.
 * - Juego responsable: con restricción, caso abierto o señal reciente no se ganan ni se canjean puntos
 *   (la migración sí acredita: es un saldo que el jugador ya tenía).
 */
import type { AuditLog } from '../audit/audit.ts';
import type { PlayerProfile } from '../profile/projection.ts';
import { rgIneligibility } from '../gamification/safeguards.ts';
import { DomainError, sha256, type Clock } from '../shared/util.ts';
import type { LoyaltyService } from './loyalty.ts';

export type PointsEntry = { id: string; tenant_id: string; player_id: string; amount: number; reason: string; ref: string; at: string };
type Deps = { clock: Clock; audit: AuditLog; loyalty: LoyaltyService; profile: (t: string, p: string) => PlayerProfile | undefined; profiles: (t: string) => PlayerProfile[]; riskHold?: (t: string, p: string) => boolean };
import { wagerDerived } from '../gamification/recognition.ts';
export const POINTS_PER_ACTIVITY_XP = 1;

export type Proposal = { hash: string; by: string; at: string; season: string; rows: { player_id: string; points: number }[] };
export type MigrationPlan = { held: { player_id: string; points: number; why: string[] }[]; held_points: number; credit_restricted: boolean;
 tenant_id: string; season: string; players: number; total_points: number; already_migrated: number; rows: { player_id: string; points: number }[]; hash: string };

export class PointsService {
  #d: Deps;
  #entries = new Map<string, PointsEntry[]>(); // tenant::player
  #refs = new Set<string>();
  /** Regla pendiente de Cumplimiento: acreditar la migración también a jugadores con restricción (por omisión, no). */
  creditRestricted = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.CRM_MIGRATION_CREDIT_RESTRICTED === '1';
  #proposals = new Map<string, Proposal>(); // tenant → migración propuesta (foto)
  onAppend?: (e: PointsEntry) => void;
  listeners: ((e: PointsEntry) => void)[] = [];
  constructor(d: Deps) { this.#d = d; }

  balance(tenant: string, player: string) { return (this.#entries.get(`${tenant}::${player}`) ?? []).reduce((s, e) => s + e.amount, 0); }
  ledger(tenant: string, player: string) { return [...(this.#entries.get(`${tenant}::${player}`) ?? [])]; }
  blocked(tenant: string, player: string) {
    const p = this.#d.profile(tenant, player);
    return p ? rgIneligibility({ loyalty: this.#d.loyalty, riskHold: this.#d.riskHold }, p, this.#d.clock.now().toISOString()) : ['player_not_found'];
  }
  #post(tenant: string, player: string, amount: number, reason: string, ref: string): PointsEntry | undefined {
    const rk = `${tenant}::${ref}`;
    if (this.#refs.has(rk)) return undefined;
    this.#refs.add(rk);
    const e: PointsEntry = { id: `pt_${ref}`, tenant_id: tenant, player_id: player, amount, reason, ref, at: this.#d.clock.now().toISOString() };
    const k = `${tenant}::${player}`;
    this.#entries.set(k, [...(this.#entries.get(k) ?? []), e]);
    this.onAppend?.(e);
    for (const l of this.listeners) l(e);
    return e;
  }
  /** Acumula por un asiento de XP (solo actividad del CRM). Idempotente por la ref del asiento. */
  onXp(x: { tenant_id: string; player_id: string; points: number; reason: string; ref: string }) {
    if (x.points <= 0 || wagerDerived(x.reason) || this.blocked(x.tenant_id, x.player_id).length) return undefined;
    return this.#post(x.tenant_id, x.player_id, Math.floor(x.points * POINTS_PER_ACTIVITY_XP), `actividad: ${x.reason}`, `earn:${x.ref}`);
  }
  /** Canje (tienda). Idempotente por ref; nunca deja el saldo negativo. */
  spend(tenant: string, player: string, amount: number, reason: string, ref: string) {
    if (!Number.isInteger(amount) || amount <= 0) throw new DomainError('invalid_amount', 'puntos: entero positivo');
    if (this.#refs.has(`${tenant}::spend:${ref}`)) return undefined;
    const why = this.blocked(tenant, player);
    if (why.length) throw new DomainError('not_eligible', `No puedes usar puntos ahora: ${why.join(', ')}.`);
    if (this.balance(tenant, player) < amount) throw new DomainError('insufficient_points', `Necesitas ${amount} puntos y tienes ${this.balance(tenant, player)}.`);
    return this.#post(tenant, player, -amount, reason, `spend:${ref}`);
  }
  /** Débito ya reservado en la base (canje con PostgreSQL): se refleja sin volver a validar el saldo local, que puede estar atrasado. */
  debitReserved(tenant: string, player: string, amount: number, reason: string, ref: string) { return this.#post(tenant, player, -amount, reason, `spend:${ref}`); }
  /** Devolución de un canje que no se pudo entregar (asiento compensatorio). */
  refund(tenant: string, player: string, amount: number, reason: string, ref: string) { return this.#post(tenant, player, amount, reason, `refund:${ref}`); }

  // ---- migración de saldos (C-2) ----
  /** Puntos que ya se ganaron por XP de actividad (no se vuelven a migrar). */
  #earnedFromXp(tenant: string, player: string) { return this.ledger(tenant, player).filter((e) => e.ref.startsWith('earn:')).reduce((s, e) => s + e.amount, 0); }
  /**
   * Vista previa: saldo de fidelidad de la temporada (decisión C-2: se unen 1:1) menos lo que ya se convirtió en
   * puntos por actividad, para no acreditar dos veces el mismo XP.
   */
  plan(tenant: string): MigrationPlan {
    const players = this.#d.profiles(tenant);
    const rows: { player_id: string; points: number }[] = []; const held: MigrationPlan['held'] = []; let already = 0; let season = '';
    for (const p of players) {
      const prog = this.#d.loyalty.program(tenant, p.brand_id); if (!prog) continue;
      season ||= prog.season;
      if (this.#refs.has(`${tenant}::migration:c2:${p.player_id}`)) { already++; continue; }
      const bal = Math.floor(this.#d.loyalty.balance(tenant, p.player_id, prog.season)) - this.#earnedFromXp(tenant, p.player_id);
      if (bal <= 0) continue;
      // saldo histórico reconocido, pero con restricción de juego responsable no se acredita hasta que Cumplimiento
      // confirme la regla (creditRestricted). Queda retenido y visible; sale en una migración posterior.
      const why = this.blocked(tenant, p.player_id).filter((w) => w !== 'gamification_opt_out'); // desactivar la gamificación no es una restricción
      if (why.length && !this.creditRestricted) held.push({ player_id: p.player_id, points: bal, why });
      else rows.push({ player_id: p.player_id, points: bal });
    }
    rows.sort((a, b) => a.player_id.localeCompare(b.player_id));
    return { tenant_id: tenant, season, players: rows.length, total_points: rows.reduce((s, r) => s + r.points, 0), already_migrated: already, rows, hash: sha256(JSON.stringify(rows)).slice(0, 16),
      held, held_points: held.reduce((s, r) => s + r.points, 0), credit_restricted: this.creditRestricted };
  }
  /** Persistencia de la propuesta (foto de la vista previa); null al retirarla o ejecutarla. */
  onProposal?: (tenant: string, p: Proposal | null) => void;
  /**
   * Propone la migración: guarda una FOTO de la vista previa (jugadores y montos) con su hash. Lo que se aprueba es
   * esa foto, así que las apuestas que llegan entre la propuesta y la aprobación no la invalidan.
   */
  propose(actor: { id: string; tenant_id: string }) {
    const pl = this.plan(actor.tenant_id);
    if (!pl.players) throw new DomainError('nothing_to_migrate', 'No hay saldos pendientes de migrar.');
    const pr: Proposal = { hash: pl.hash, by: actor.id, at: this.#d.clock.now().toISOString(), season: pl.season, rows: pl.rows };
    this.#proposals.set(actor.tenant_id, pr);
    this.onProposal?.(actor.tenant_id, pr);
    this.#d.audit.record(actor.tenant_id, actor.id, 'points.migration_proposed', pl.season, { players: pl.players, total_points: pl.total_points, hash: pl.hash, held_players: pl.held.length, held_points: pl.held_points });
    return { ...pl, rows: pl.rows.slice(0, 50), held: pl.held.slice(0, 50), proposed_by: actor.id };
  }
  proposal(tenant: string) { const p = this.#proposals.get(tenant); return p ? { hash: p.hash, by: p.by, at: p.at, season: p.season, players: p.rows.length, total_points: p.rows.reduce((s, r) => s + r.points, 0) } : null; }
  /** `replace`: sincronización entre réplicas (una propuesta retirada o ejecutada en otra réplica también se retira aquí). */
  restoreProposal(tenant: string, p: Proposal | null, replace = false) { if (p && Array.isArray(p.rows)) this.#proposals.set(tenant, p); else if (replace) this.#proposals.delete(tenant); }
  /** Retira la propuesta; se puede volver a proponer. */
  cancel(actor: { id: string; tenant_id: string }, reason = '') {
    const pr = this.#proposals.get(actor.tenant_id);
    if (!pr) throw new DomainError('no_proposal', 'No hay una migración propuesta.');
    this.#proposals.delete(actor.tenant_id);
    this.onProposal?.(actor.tenant_id, null);
    this.#d.audit.record(actor.tenant_id, actor.id, 'points.migration_cancelled', pr.hash, { proposed_by: pr.by, reason });
    return { cancelled: true, hash: pr.hash };
  }
  /** Aprueba y ejecuta la foto propuesta (otra persona, con el hash de esa foto). Idempotente por jugador. */
  approve(actor: { id: string; tenant_id: string }, hash: string) {
    const pr = this.#proposals.get(actor.tenant_id);
    if (!pr) throw new DomainError('no_proposal', 'Primero propón la migración.');
    if (pr.by === actor.id) throw new DomainError('segregation_of_duties', 'Quien propone la migración no la aprueba.');
    if (pr.hash !== hash) throw new DomainError('plan_changed', 'El hash no corresponde a la migración propuesta.');
    let n = 0, total = 0;
    for (const r of pr.rows) if (this.#post(actor.tenant_id, r.player_id, r.points, `migración C-2 desde el saldo de fidelidad ${pr.season}`, `migration:c2:${r.player_id}`)) { n++; total += r.points; }
    this.#proposals.delete(actor.tenant_id);
    this.onProposal?.(actor.tenant_id, null);
    this.#d.audit.record(actor.tenant_id, actor.id, 'points.migrated', pr.season, { players: n, total_points: total, hash, proposed_by: pr.by });
    return { migrated: n, total_points: total, hash, season: pr.season };
  }

  restore(entries: PointsEntry[]): number {
    let n = 0;
    for (const e of entries) {
      const rk = `${e.tenant_id}::${e.ref}`;
      if (this.#refs.has(rk)) continue;
      this.#refs.add(rk); n++;
      const k = `${e.tenant_id}::${e.player_id}`;
      this.#entries.set(k, [...(this.#entries.get(k) ?? []), { ...e }]);
    }
    return n;
  }
  stats(tenant: string) {
    const all = [...this.#entries.values()].flat().filter((e) => e.tenant_id === tenant);
    return { holders: new Set(all.filter((e) => e.amount > 0).map((e) => e.player_id)).size, earned: all.filter((e) => e.amount > 0 && !e.ref.startsWith('migration:') && !e.ref.startsWith('refund:')).reduce((s, e) => s + e.amount, 0),
      migrated: all.filter((e) => e.ref.startsWith('migration:')).reduce((s, e) => s + e.amount, 0), redeemed: -all.filter((e) => e.amount < 0).reduce((s, e) => s + e.amount, 0) };
  }
}
