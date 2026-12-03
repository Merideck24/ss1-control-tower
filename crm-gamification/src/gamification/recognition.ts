/**
 * C-1 · Escalera de reconocimiento (Explorer → Elite).
 *
 * Sube solo con actividad del CRM: el XP de la temporada que no viene de apuestas (retos, regalos, ruleta,
 * torneos, concursos, predicciones, pase) más 50 puntos por medalla del álbum. Nunca con depósitos, pérdidas,
 * monto apostado ni frecuencia de juego (§11 del prompt 360°). Convive con el nivel de fidelidad actual
 * (Bronce → Platino), que sigue igual.
 *
 * C-5 · El aviso «te falta poco para el siguiente nivel» (cruce del 50 %) sale de esta escalera cuando el
 * programa de fidelidad tiene `notice_source: 'recognition'`. Sin amenazas de pérdida: la escalera no baja
 * dentro de la temporada salvo por reversiones del XP, y una bajada nunca genera aviso.
 */
import type { EventEnvelope } from '../domain/events.ts';
import type { LoyaltyService } from '../loyalty/loyalty.ts';
import type { Clock } from '../shared/util.ts';
import type { MedalService } from './medals.ts';

export const RECOGNITION_LADDER = [
  { key: 'explorer', name: 'Explorer', threshold: 0 },
  { key: 'adventurer', name: 'Adventurer', threshold: 500 },
  { key: 'champion', name: 'Champion', threshold: 1500 },
  { key: 'legend', name: 'Legend', threshold: 3000 },
  { key: 'elite', name: 'Elite', threshold: 6000 },
] as const;
export const POINTS_PER_MEDAL = 50;
const WAGER = new Set(['bet.settled', 'bet.rollback']);
/** XP que viene de apostar: la apuesta misma o lo comprado con monedas de la tienda (las monedas se ganan apostando). */
export const wagerDerived = (reason: string) => WAGER.has(reason) || reason.startsWith('store:');

export type RecognitionView = {
  season: string; score: number; activity_xp: number; medals: number;
  level: string; level_key: string; next_level: string | null; percent_to_next: number; points_to_next: number;
  ladder: { key: string; name: string; threshold: number; reached: boolean }[];
  rule: string;
};

export class RecognitionService {
  #d: { clock: Clock; loyalty: LoyaltyService; medals: MedalService };
  #notified = new Set<string>();
  /** cruce del 50 % y subida de escalón (se ingieren como eventos para recorridos y avisos) */
  onNotice?: (e: EventEnvelope<'loyalty.threshold_crossed'> | EventEnvelope<'recognition.level_up'>) => void;
  constructor(d: { clock: Clock; loyalty: LoyaltyService; medals: MedalService }) { this.#d = d; }

  view(tenant: string, brand: string, player: string): RecognitionView | null {
    const prog = this.#d.loyalty.program(tenant, brand);
    if (!prog) return null;
    const activity = Math.max(0, this.#d.loyalty.movements(tenant, player).filter((m) => m.season === prog.season && !wagerDerived(m.reason)).reduce((s, m) => s + m.points, 0));
    const medals = this.#d.medals.album(tenant, player).owned;
    const score = activity + medals * POINTS_PER_MEDAL;
    let idx = 0; RECOGNITION_LADDER.forEach((l, i) => { if (score >= l.threshold) idx = i; });
    const cur = RECOGNITION_LADDER[idx]; const nxt = RECOGNITION_LADDER[idx + 1];
    return {
      season: prog.season, score, activity_xp: activity, medals, level: cur.name, level_key: cur.key, next_level: nxt?.name ?? null,
      percent_to_next: nxt ? Math.floor(((score - cur.threshold) / (nxt.threshold - cur.threshold)) * 100) : 100, points_to_next: nxt ? nxt.threshold - score : 0,
      ladder: RECOGNITION_LADDER.map((l) => ({ key: l.key, name: l.name, threshold: l.threshold, reached: score >= l.threshold })),
      rule: `Sube con el XP de actividad del CRM (retos, regalos, ruleta, torneos, concursos, predicciones y pase) y ${POINTS_PER_MEDAL} puntos por medalla. Lo apostado o depositado no cuenta.`,
    };
  }

  /** Revisa avisos tras un cambio de actividad o de medallas. Idempotente por temporada y escalón. */
  check(tenant: string, brand: string, player: string, ref: string) {
    const prog = this.#d.loyalty.program(tenant, brand);
    const v = this.view(tenant, brand, player);
    if (!prog || !v || this.#d.loyalty.isOptedOut(tenant, player)) return;
    const at = this.#d.clock.now().toISOString();
    const up = `${tenant}::${player}::${v.season}::up::${v.level_key}`;
    if (v.level_key !== 'explorer' && !this.#notified.has(up)) {
      this.#notified.add(up);
      this.onNotice?.({ event_id: `recog-up-${up}`, event_type: 'recognition.level_up', schema_version: 1, tenant_id: tenant, brand_id: brand, player_id: player, occurred_at: at, source: 'ss1.recognition', correlation_id: ref, payload: { level: v.level, season: v.season } });
    }
    if ((prog.notice_source ?? 'wager_level') !== 'recognition' || !prog.halfway_notice || !v.next_level || v.percent_to_next < 50) return;
    const hk = `${tenant}::${player}::${v.season}::half::${v.level_key}`;
    if (this.#notified.has(hk)) return;
    this.#notified.add(hk);
    this.onNotice?.({ event_id: `recog-50-${hk}`, event_type: 'loyalty.threshold_crossed', schema_version: 1, tenant_id: tenant, brand_id: brand, player_id: player, occurred_at: at, source: 'ss1.recognition', correlation_id: ref, payload: { level: v.next_level, season: v.season, percent: v.percent_to_next, ladder: 'recognition' } });
  }

  /** Arranque: marca como avisados los escalones ya alcanzados (no re-avisa tras reiniciar). */
  prime(tenant: string, brand: string, player: string) {
    const v = this.view(tenant, brand, player); if (!v) return;
    for (const l of v.ladder) if (l.reached && l.key !== 'explorer') this.#notified.add(`${tenant}::${player}::${v.season}::up::${l.key}`);
    if (v.percent_to_next >= 50) this.#notified.add(`${tenant}::${player}::${v.season}::half::${v.level_key}`);
  }

  distribution(tenant: string, players: { player_id: string; brand_id: string }[]) {
    const by: Record<string, number> = Object.fromEntries(RECOGNITION_LADDER.map((l) => [l.name, 0]));
    for (const p of players) { const v = this.view(tenant, p.brand_id, p.player_id); if (v) by[v.level]++; }
    return by;
  }
}
