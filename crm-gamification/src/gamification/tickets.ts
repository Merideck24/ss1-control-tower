/**
 * Boletos de participación.
 *
 * - Cada recompensa confirmada (reto completado, regalo reclamado, premio de torneo o de concurso, nivel del
 *   pase de temporada) entrega boletos. Sirven para inscribirse en torneos que piden boletos de entrada.
 * - No se compran, no se cambian por dinero ni por bonos y no se transfieren.
 * - Libro propio (append-only), idempotente por referencia, nunca negativo. Persistido en ticket_ledger
 *   (migración 008).
 * - Juego responsable: con restricción, caso abierto o señal reciente no se ganan ni se gastan boletos.
 */
import type { AuditLog } from '../audit/audit.ts';
import type { LoyaltyService } from '../loyalty/loyalty.ts';
import type { PlayerProfile } from '../profile/projection.ts';
import { DomainError, type Clock } from '../shared/util.ts';
import type { RealtimeHub } from './realtime.ts';
import { rgIneligibility } from './safeguards.ts';

export type TicketEntry = { id: string; tenant_id: string; player_id: string; amount: number; reason: string; ref: string; at: string };
type Deps = { clock: Clock; audit: AuditLog; loyalty: LoyaltyService; realtime: RealtimeHub; profile: (t: string, p: string) => PlayerProfile | undefined; riskHold?: (t: string, p: string) => boolean };
/** boletos por cada recompensa confirmada */
export const TICKETS_PER_REWARD = 1;

export class TicketService {
  #d: Deps;
  #entries = new Map<string, TicketEntry[]>(); // tenant::player
  #refs = new Set<string>();
  onAppend?: (e: TicketEntry) => void;
  /** oyentes adicionales (flujo canónico); no reemplazan a onAppend */
  listeners: ((e: TicketEntry) => void)[] = [];
  constructor(d: Deps) { this.#d = d; }

  balance(tenant: string, player: string) { return (this.#entries.get(`${tenant}::${player}`) ?? []).reduce((s, e) => s + e.amount, 0); }
  ledger(tenant: string, player: string) { return [...(this.#entries.get(`${tenant}::${player}`) ?? [])]; }
  /** Juego responsable: motivos por los que hoy no puede ganar ni gastar boletos. */
  blocked(tenant: string, player: string) {
    const p = this.#d.profile(tenant, player);
    return p ? rgIneligibility({ loyalty: this.#d.loyalty, riskHold: this.#d.riskHold }, p, this.#d.clock.now().toISOString()) : ['player_not_found'];
  }
  #post(tenant: string, player: string, amount: number, reason: string, ref: string): TicketEntry | undefined {
    const rk = `${tenant}::${ref}`;
    if (this.#refs.has(rk)) return undefined;
    this.#refs.add(rk);
    const e: TicketEntry = { id: `t_${ref}`, tenant_id: tenant, player_id: player, amount, reason, ref, at: this.#d.clock.now().toISOString() };
    const k = `${tenant}::${player}`;
    this.#entries.set(k, [...(this.#entries.get(k) ?? []), e]);
    this.onAppend?.(e);
    for (const l of this.listeners) l(e);
    return e;
  }
  /** Gana boletos por una recompensa (idempotente por ref). Devuelve undefined si ya se otorgó o si está en pausa. */
  earn(tenant: string, player: string, amount: number, reason: string, ref: string): TicketEntry | undefined {
    if (!Number.isInteger(amount) || amount <= 0 || amount > 50) throw new DomainError('invalid_amount', 'boletos: entre 1 y 50');
    if (this.blocked(tenant, player).length) return undefined;
    const e = this.#post(tenant, player, amount, reason, `earn:${ref}`);
    if (e) this.#d.realtime.publish(tenant, player, 'tickets.earned', { amount, reason, balance: this.balance(tenant, player) });
    return e;
  }
  /** Gasta boletos (inscripción a un torneo). Idempotente por ref: repetir no cobra dos veces. */
  spend(tenant: string, player: string, amount: number, reason: string, ref: string): TicketEntry | undefined {
    if (this.#refs.has(`${tenant}::spend:${ref}`)) return undefined;
    const why = this.blocked(tenant, player);
    if (why.length) throw new DomainError('not_eligible', `No puedes usar boletos ahora: ${why.join(', ')}.`);
    if (this.balance(tenant, player) < amount) throw new DomainError('insufficient_tickets', `Necesitas ${amount} boletos y tienes ${this.balance(tenant, player)}.`);
    const e = this.#post(tenant, player, -amount, reason, `spend:${ref}`);
    this.#d.audit.record(tenant, `player:${player}`, 'tickets.spent', ref, { amount });
    return e;
  }
  /** Devolución (p. ej. torneo cancelado): los boletos ya eran del jugador, así que no la frena el juego responsable. Idempotente por ref. */
  refund(tenant: string, player: string, amount: number, reason: string, ref: string): TicketEntry | undefined {
    if (!Number.isInteger(amount) || amount <= 0) return undefined;
    const e = this.#post(tenant, player, amount, reason, `refund:${ref}`);
    if (e) this.#d.audit.record(tenant, 'system', 'tickets.refunded', ref, { player, amount });
    return e;
  }
  restore(entries: TicketEntry[]): number {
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
    return { holders: new Set(all.filter((e) => e.amount > 0).map((e) => e.player_id)).size, earned: all.filter((e) => e.amount > 0).reduce((s, e) => s + e.amount, 0), spent: -all.filter((e) => e.amount < 0).reduce((s, e) => s + e.amount, 0) };
  }
}
