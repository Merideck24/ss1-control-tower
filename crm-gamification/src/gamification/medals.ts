/**
 * Álbum de medallas: una colección con rarezas y sets. Cada medalla se gana una vez, por algo que el jugador
 * hizo en las mecánicas (retos, regalos, torneos, concursos, pase de temporada, compartir). Ninguna se gana
 * por depositar ni por el monto apostado. Las bloqueadas se muestran como silueta con la pista para ganarla.
 */
import type { AuditLog } from '../audit/audit.ts';
import { type Clock } from '../shared/util.ts';
import type { RealtimeHub } from './realtime.ts';

export type Rarity = 'comun' | 'rara' | 'epica' | 'legendaria';
export type MedalDef = { id: string; set: string; name: string; hint: string; rarity: Rarity; icon: string };
export const RARITY_LABEL: Record<Rarity, string> = { comun: 'Común', rara: 'Rara', epica: 'Épica', legendaria: 'Legendaria' };

export const MEDAL_SETS = ['Bienvenida', 'Constancia', 'Competición', 'Temporada', 'Comunidad', 'Suerte'] as const;
export const MEDALS: MedalDef[] = [
  { id: 'primer_reto', set: 'Bienvenida', name: 'Primer reto', hint: 'Completa tu primer reto', rarity: 'comun', icon: 'flag' },
  { id: 'primer_regalo', set: 'Bienvenida', name: 'Primer regalo', hint: 'Reclama tu primer regalo', rarity: 'comun', icon: 'gift' },
  { id: 'primer_boleto', set: 'Bienvenida', name: 'Primer boleto', hint: 'Gana tu primer boleto de participación', rarity: 'comun', icon: 'ticket' },
  { id: 'retos_5', set: 'Constancia', name: 'Cinco retos', hint: 'Completa 5 retos', rarity: 'rara', icon: 'flame' },
  { id: 'retos_20', set: 'Constancia', name: 'Veinte retos', hint: 'Completa 20 retos', rarity: 'epica', icon: 'flame' },
  { id: 'torneo_debut', set: 'Competición', name: 'Debut en torneo', hint: 'Inscríbete en un torneo', rarity: 'comun', icon: 'shield' },
  { id: 'podio', set: 'Competición', name: 'Podio', hint: 'Termina un torneo entre los 3 primeros', rarity: 'epica', icon: 'podium' },
  { id: 'campeon', set: 'Competición', name: 'Campeón', hint: 'Gana un torneo', rarity: 'legendaria', icon: 'crown' },
  { id: 'pase_5', set: 'Temporada', name: 'Nivel 5 del pase', hint: 'Llega al nivel 5 del pase de temporada', rarity: 'comun', icon: 'star' },
  { id: 'pase_10', set: 'Temporada', name: 'Nivel 10 del pase', hint: 'Llega al nivel 10 del pase', rarity: 'rara', icon: 'star' },
  { id: 'pase_15', set: 'Temporada', name: 'Nivel 15 del pase', hint: 'Llega al nivel 15 del pase', rarity: 'epica', icon: 'star' },
  { id: 'pase_20', set: 'Temporada', name: 'Pase completo', hint: 'Completa los 20 niveles del pase', rarity: 'legendaria', icon: 'star' },
  { id: 'concursante', set: 'Comunidad', name: 'Concursante', hint: 'Participa en un concurso', rarity: 'comun', icon: 'spark' },
  { id: 'compartir', set: 'Comunidad', name: 'Orgullo', hint: 'Comparte un logro', rarity: 'rara', icon: 'share' },
  { id: 'primer_giro', set: 'Suerte', name: 'Primer giro', hint: 'Gira la ruleta de premios', rarity: 'comun', icon: 'spark' },
  { id: 'trebol', set: 'Suerte', name: 'Trébol', hint: 'Sale en la ruleta de premios', rarity: 'rara', icon: 'clover' },
  { id: 'descubridor', set: 'Suerte', name: 'Descubridor', hint: 'Desbloquea un reto secreto', rarity: 'epica', icon: 'key' },
  { id: 'gran_premio', set: 'Suerte', name: 'Gran premio', hint: 'Consigue el premio mayor de la ruleta', rarity: 'legendaria', icon: 'crown' },
  { id: 'ganador_concurso', set: 'Comunidad', name: 'Ganador de concurso', hint: 'Gana un concurso', rarity: 'legendaria', icon: 'trophy' },
];

export type MedalState = { tenant_id: string; player_id: string; owned: Record<string, string>; counters: Record<string, number> };

export class MedalService {
  #d: { clock: Clock; audit: AuditLog; realtime: RealtimeHub };
  #state = new Map<string, MedalState>(); // tenant::player
  onChange?: (s: MedalState) => void;
  constructor(d: { clock: Clock; audit: AuditLog; realtime: RealtimeHub }) { this.#d = d; }
  #st(t: string, p: string) { const k = `${t}::${p}`; let s = this.#state.get(k); if (!s) this.#state.set(k, (s = { tenant_id: t, player_id: p, owned: {}, counters: {} })); return s; }

  /** Otorga una medalla una sola vez. Devuelve true si es nueva. */
  award(tenant: string, player: string, id: string): boolean {
    const def = MEDALS.find((m) => m.id === id); if (!def) return false;
    const s = this.#st(tenant, player);
    if (s.owned[id]) return false;
    s.owned[id] = this.#d.clock.now().toISOString();
    this.#d.audit.record(tenant, 'system', 'medal.unlocked', player, { medal: id, rarity: def.rarity });
    this.#d.realtime.publish(tenant, player, 'medal.unlocked', { medal: id, name: def.name, rarity: def.rarity, rarity_label: RARITY_LABEL[def.rarity] });
    this.onChange?.(s);
    return true;
  }
  /** Contador con umbrales (p. ej. retos completados → 1, 5, 20). */
  count(tenant: string, player: string, key: string, thresholds: [number, string][]) {
    const s = this.#st(tenant, player);
    s.counters[key] = (s.counters[key] ?? 0) + 1;
    this.onChange?.(s);
    for (const [n, id] of thresholds) if (s.counters[key] >= n) this.award(tenant, player, id);
  }

  album(tenant: string, player: string) {
    const s = this.#state.get(`${tenant}::${player}`);
    const items = MEDALS.map((m) => ({ ...m, rarity_label: RARITY_LABEL[m.rarity], owned: !!s?.owned[m.id], at: s?.owned[m.id] ?? null }));
    const sets = MEDAL_SETS.map((name) => { const ms = items.filter((i) => i.set === name); return { name, owned: ms.filter((i) => i.owned).length, total: ms.length, complete: ms.every((i) => i.owned) }; });
    return { owned: items.filter((i) => i.owned).length, total: items.length, sets, items, latest: items.filter((i) => i.owned).sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''))[0] ?? null };
  }
  holders(tenant: string) {
    const all = [...this.#state.values()].filter((s) => s.tenant_id === tenant);
    return MEDALS.map((m) => ({ id: m.id, name: m.name, set: m.set, rarity: m.rarity, holders: all.filter((s) => s.owned[m.id]).length }));
  }
  restore(xs: MedalState[]) { for (const x of xs) this.#state.set(`${x.tenant_id}::${x.player_id}`, structuredClone(x)); }
}
