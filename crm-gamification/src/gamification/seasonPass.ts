/**
 * Pase de temporada (gratuito, sin versión de pago).
 *
 * - 20 niveles. Se avanza con el XP de actividades del CRM (retos, regalos, torneos, concursos, misiones,
 *   tienda, predicciones). El XP que viene de apuestas liquidadas NO cuenta: el pase no premia apostar más.
 * - Cada nivel alcanzado se reclama una vez: monedas y boletos de participación; los niveles 5, 10, 15 y 20
 *   dan además una medalla.
 * - Reclamar es idempotente por temporada, nivel y jugador. Con restricción de juego responsable, caso
 *   abierto o señal reciente no se reclama (se puede reclamar después, dentro de la temporada).
 */
import type { AuditLog } from '../audit/audit.ts';
import type { LoyaltyService } from '../loyalty/loyalty.ts';
import type { PlayerProfile } from '../profile/projection.ts';
import { DomainError, type Clock } from '../shared/util.ts';
import type { MedalService } from './medals.ts';
import type { RealtimeHub } from './realtime.ts';
import { rgIneligibility } from './safeguards.ts';
import type { StoreService } from './store.ts';
import type { TicketService } from './tickets.ts';

export const PASS_TIERS = 20;
export const XP_PER_TIER = 150;
/** XP de apuestas: no avanza el pase */
const WAGER_REASONS = new Set(['bet.settled', 'bet.rollback']);
export type TierReward = { tier: number; coins: number; tickets: number; medal?: string };
export const tierReward = (tier: number): TierReward => ({
  tier, coins: 10 + 5 * Math.floor((tier - 1) / 5), tickets: tier % 5 === 0 ? 3 : 1,
  ...(tier % 5 === 0 ? { medal: `pase_${tier}` } : {}),
});

export type PassClaims = { tenant_id: string; player_id: string; season: string; tiers: number[] };
type Deps = { clock: Clock; audit: AuditLog; loyalty: LoyaltyService; store: StoreService; tickets: TicketService; medals: MedalService; realtime: RealtimeHub; profile: (t: string, p: string) => PlayerProfile | undefined; riskHold?: (t: string, p: string) => boolean };

export class SeasonPassService {
  #d: Deps;
  #claims = new Map<string, PassClaims>(); // tenant::season::player
  onChange?: (c: PassClaims) => void;
  constructor(d: Deps) { this.#d = d; }

  /** XP del pase: movimientos de la temporada que no vienen de apuestas. */
  xp(tenant: string, player: string, season: string) {
    return Math.max(0, this.#d.loyalty.movements(tenant, player).filter((m) => m.season === season && !WAGER_REASONS.has(m.reason)).reduce((s, m) => s + m.points, 0));
  }
  view(tenant: string, player: string, season: string) {
    const xp = this.xp(tenant, player, season);
    const reached = Math.min(PASS_TIERS, Math.floor(xp / XP_PER_TIER));
    const claimed = new Set(this.#claims.get(`${tenant}::${season}::${player}`)?.tiers ?? []);
    const p = this.#d.profile(tenant, player);
    const blocked = p ? rgIneligibility({ loyalty: this.#d.loyalty, riskHold: this.#d.riskHold }, p, this.#d.clock.now().toISOString()) : ['player_not_found'];
    return {
      season, xp, tier: reached, tiers_total: PASS_TIERS, xp_per_tier: XP_PER_TIER,
      xp_in_tier: reached >= PASS_TIERS ? XP_PER_TIER : xp - reached * XP_PER_TIER, next_tier: reached >= PASS_TIERS ? null : reached + 1,
      claimable: [...Array(reached)].map((_, i) => i + 1).filter((t) => !claimed.has(t)).length, blocked,
      tiers: [...Array(PASS_TIERS)].map((_, i) => { const t = i + 1; return { ...tierReward(t), xp_required: t * XP_PER_TIER, state: claimed.has(t) ? 'claimed' : t <= reached ? 'claimable' : 'locked' }; }),
    };
  }
  claim(tenant: string, player: string, season: string, tier: number) {
    if (!Number.isInteger(tier) || tier < 1 || tier > PASS_TIERS) throw new DomainError('invalid_tier', `Nivel entre 1 y ${PASS_TIERS}.`);
    const k = `${tenant}::${season}::${player}`;
    const c = this.#claims.get(k) ?? { tenant_id: tenant, player_id: player, season, tiers: [] };
    if (c.tiers.includes(tier)) return { tier, already: true, reward: tierReward(tier) };
    if (this.xp(tenant, player, season) < tier * XP_PER_TIER) throw new DomainError('tier_locked', `Te faltan ${tier * XP_PER_TIER - this.xp(tenant, player, season)} XP para el nivel ${tier}.`);
    const p = this.#d.profile(tenant, player);
    const why = p ? rgIneligibility({ loyalty: this.#d.loyalty, riskHold: this.#d.riskHold }, p, this.#d.clock.now().toISOString()) : ['player_not_found'];
    if (why.length) throw new DomainError('not_eligible', `Por ahora no puedes reclamar: ${why.join(', ')}.`);
    const r = tierReward(tier); const ref = `pass:${season}:${tier}:${player}`;
    this.#d.store.adjust({ id: `pass:${season}`, tenant_id: tenant }, player, r.coins, `pase de temporada: nivel ${tier}`, ref);
    this.#d.tickets.earn(tenant, player, r.tickets, `pase de temporada: nivel ${tier}`, ref);
    if (r.medal) this.#d.medals.award(tenant, player, r.medal);
    c.tiers = [...c.tiers, tier].sort((a, b) => a - b); this.#claims.set(k, c);
    this.#d.audit.record(tenant, `player:${player}`, 'pass.tier_claimed', `${season}:${tier}`, { coins: r.coins, tickets: r.tickets, medal: r.medal ?? null });
    this.#d.realtime.publish(tenant, player, 'reward.status', { pass_tier: tier, status: 'confirmed', detail: `nivel ${tier} del pase` });
    this.onChange?.(c);
    return { tier, already: false, reward: r };
  }
  stats(tenant: string, season: string) {
    const cs = [...this.#claims.values()].filter((c) => c.tenant_id === tenant && c.season === season);
    return { players_claiming: cs.length, claims: cs.reduce((s, c) => s + c.tiers.length, 0), by_tier: [...Array(PASS_TIERS)].map((_, i) => cs.filter((c) => c.tiers.includes(i + 1)).length) };
  }
  restore(xs: PassClaims[]) { for (const c of xs) this.#claims.set(`${c.tenant_id}::${c.season}::${c.player_id}`, { ...c, tiers: [...c.tiers] }); }
}
