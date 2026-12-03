import type { EventEnvelope } from '../domain/events.ts';
import { DomainError, type Clock } from '../shared/util.ts';

export type Level = { name: string; threshold: number };
/** notice_source (C-5): de qué escalera sale el aviso del 50 %: 'recognition' (escalera de reconocimiento) o 'wager_level' (nivel por apuestas, comportamiento anterior y valor por omisión). */
export type LoyaltyProgram = { tenant_id: string; brand_id: string; season: string; levels: Level[]; points_per_major_unit: number; halfway_notice: boolean; notice_source?: 'recognition' | 'wager_level' };
export type LedgerEntry = { entry_id: string; tenant_id: string; player_id: string; season: string; points: number; reason: string; ref: string; compensates?: string; at: string };

export type Progress = { season: string; points: number; level: string; next_level: string | null; percent_to_next: number; points_to_next: number };

/**
 * Libro de movimientos propio de fidelidad (append-only). Idempotente por ref.
 * Reversos = asiento compensatorio, nunca edición (CRM-10).
 */
export class LoyaltyService {
  #programs = new Map<string, LoyaltyProgram>();
  #ledger: LedgerEntry[] = [];
  #byPlayer = new Map<string, LedgerEntry[]>(); // tenant::player → asientos (consulta por jugador sin recorrer todo el libro)
  #index(e: LedgerEntry) { const k = `${e.tenant_id}::${e.player_id}`; const a = this.#byPlayer.get(k); if (a) a.push(e); else this.#byPlayer.set(k, [e]); }
  #balances = new Map<string, number>(); // tenant::player::season → saldo acumulado
  #refs = new Set<string>();
  #notified = new Set<string>(); // tenant::player::season::level
  #optOut = new Set<string>();
  #clock: Clock;
  onThreshold?: (e: EventEnvelope<'loyalty.threshold_crossed'>) => void;
  /** subida de nivel (nunca bajadas: una reversión que baja de nivel no genera aviso) */
  onLevelUp?: (e: EventEnvelope<'loyalty.level_up'>) => void;
  /** cada asiento nuevo (persistencia: libro durable en PostgreSQL) */
  onAppend?: (e: LedgerEntry & { brand_id: string }) => void;
  /** oyentes adicionales de asientos nuevos (flujo de eventos canónicos); no reemplazan a onAppend */
  listeners: ((e: LedgerEntry & { brand_id: string }) => void)[] = [];
  constructor(clock: Clock) { this.#clock = clock; }

  setProgram(p: LoyaltyProgram): void {
    const sorted = [...p.levels].sort((a, b) => a.threshold - b.threshold);
    if (sorted[0]?.threshold !== 0) throw new DomainError('invalid_program', 'first level must start at 0');
    this.#programs.set(`${p.tenant_id}::${p.brand_id}`, { ...p, levels: sorted });
  }
  program(tenant: string, brand: string) { return this.#programs.get(`${tenant}::${brand}`); }
  setOptOut(tenant: string, player: string, optOut: boolean) { const k = `${tenant}::${player}`; optOut ? this.#optOut.add(k) : this.#optOut.delete(k); }
  isOptedOut(tenant: string, player: string) { return this.#optOut.has(`${tenant}::${player}`); }

  balance(tenant: string, player: string, season: string): number {
    return this.#balances.get(`${tenant}::${player}::${season}`) ?? 0;
  }

  /** Cálculo del 50 %: entre el umbral del nivel actual y el siguiente. */
  progress(tenant: string, brand: string, player: string): Progress {
    const p = this.program(tenant, brand);
    if (!p) throw new DomainError('no_program', `${tenant}/${brand}`);
    const pts = Math.max(0, this.balance(tenant, player, p.season));
    let idx = 0;
    p.levels.forEach((l, i) => { if (pts >= l.threshold) idx = i; });
    const cur = p.levels[idx];
    const nxt = p.levels[idx + 1];
    const pct = nxt ? Math.floor(((pts - cur.threshold) / (nxt.threshold - cur.threshold)) * 100) : 100;
    return { season: p.season, points: pts, level: cur.name, next_level: nxt?.name ?? null, percent_to_next: pct, points_to_next: nxt ? nxt.threshold - pts : 0 };
  }

  #append(e: Omit<LedgerEntry, 'at'>, brand: string): LedgerEntry | undefined {
    if (this.#refs.has(`${e.tenant_id}::${e.ref}`)) return undefined;
    this.#refs.add(`${e.tenant_id}::${e.ref}`);
    const before = this.progress(e.tenant_id, brand, e.player_id);
    const entry = { ...e, at: this.#clock.now().toISOString() };
    this.#ledger.push(entry); this.#index(entry);
    const bk = `${e.tenant_id}::${e.player_id}::${e.season}`;
    this.#balances.set(bk, (this.#balances.get(bk) ?? 0) + e.points);
    this.onAppend?.({ ...entry, brand_id: brand });
    for (const l of this.listeners) l({ ...entry, brand_id: brand });
    const after = this.progress(e.tenant_id, brand, e.player_id);
    const prog = this.program(e.tenant_id, brand)!;
    const rank = (lv: string) => prog.levels.findIndex((l) => l.name === lv);
    if (rank(after.level) > rank(before.level)) {
      const uk = `${e.tenant_id}::${e.player_id}::${after.season}::up::${after.level}`;
      if (!this.#notified.has(uk) && !this.isOptedOut(e.tenant_id, e.player_id)) {
        this.#notified.add(uk);
        this.onLevelUp?.({
          event_id: `loyalty-up-${uk}`, event_type: 'loyalty.level_up', schema_version: 1, tenant_id: e.tenant_id, brand_id: brand, player_id: e.player_id,
          occurred_at: entry.at, source: 'ss1.loyalty', correlation_id: e.ref, payload: { level: after.level, previous_level: before.level, season: after.season },
        });
      }
    }
    const crossedHalf = after.next_level && after.percent_to_next >= 50 && (before.level !== after.level || before.percent_to_next < 50);
    const nk = `${e.tenant_id}::${e.player_id}::${after.season}::${after.level}`;
    if (crossedHalf && this.program(e.tenant_id, brand)!.halfway_notice && (this.program(e.tenant_id, brand)!.notice_source ?? 'wager_level') === 'wager_level' && !this.#notified.has(nk) && !this.isOptedOut(e.tenant_id, e.player_id)) {
      this.#notified.add(nk);
      this.onThreshold?.({
        event_id: `loyalty-50-${nk}`, event_type: 'loyalty.threshold_crossed', schema_version: 1, tenant_id: e.tenant_id, brand_id: brand, player_id: e.player_id,
        occurred_at: entry.at, source: 'ss1.loyalty', correlation_id: e.ref, payload: { level: after.next_level!, season: after.season, percent: after.percent_to_next, ladder: 'wager_level' },
      });
    }
    return entry;
  }

  /** Acumula desde eventos liquidados. Idempotente por event_id. */
  onEvent(e: EventEnvelope): LedgerEntry | undefined {
    const p = this.program(e.tenant_id, e.brand_id);
    if (!p || e.event_type !== 'bet.settled') return undefined;
    const stake = (e as EventEnvelope<'bet.settled'>).payload.stake.amount_minor;
    // simétrico: una reversión (stake negativo) descuenta exactamente lo que sumó su apuesta
    const points = Math.sign(stake) * Math.floor((Math.abs(stake) / 100) * p.points_per_major_unit);
    if (points === 0) return undefined;
    return this.#append({ entry_id: `le_${e.event_id}`, tenant_id: e.tenant_id, player_id: e.player_id, season: p.season, points, reason: points > 0 ? 'bet.settled' : 'bet.rollback', ref: e.event_id }, e.brand_id);
  }

  /** XP por misiones u otras mecánicas: asiento idempotente por `ref`. */
  award(tenant: string, brand: string, player: string, points: number, reason: string, ref: string): LedgerEntry | undefined {
    const p = this.program(tenant, brand);
    if (!p || points <= 0) return undefined;
    return this.#append({ entry_id: `le_${ref}`, tenant_id: tenant, player_id: player, season: p.season, points, reason, ref }, brand);
  }

  /** Asiento compensatorio de un movimiento previo. */
  reverse(tenant: string, brand: string, ref: string, reason: string): LedgerEntry | undefined {
    const orig = this.#ledger.find((x) => x.tenant_id === tenant && x.ref === ref && !x.compensates);
    if (!orig) throw new DomainError('entry_not_found', ref);
    return this.#append({ entry_id: `le_rev_${ref}`, tenant_id: tenant, player_id: orig.player_id, season: orig.season, points: -orig.points, reason, ref: `reverse:${ref}`, compensates: orig.entry_id }, brand);
  }

  /**
   * Carga asientos persistidos (arranque o asientos de otra réplica). Sin efectos: no avisa niveles
   * ni cruces del 50 %, y un asiento que ya está (misma ref) se ignora. Devuelve cuántos agregó.
   */
  restore(entries: LedgerEntry[]): number {
    let n = 0;
    for (const e of entries) {
      const rk = `${e.tenant_id}::${e.ref}`;
      if (this.#refs.has(rk)) continue;
      this.#refs.add(rk); const c = { ...e }; this.#ledger.push(c); this.#index(c); n++;
      const bk = `${e.tenant_id}::${e.player_id}::${e.season}`;
      this.#balances.set(bk, (this.#balances.get(bk) ?? 0) + e.points);
    }
    return n;
  }

  /** Saldo por jugador en una temporada y cuándo llegó a ese saldo (para clasificaciones). */
  seasonTotals(tenant: string, season: string) {
    const acc = new Map<string, { points: number; at: string }>();
    for (const e of this.#ledger) {
      if (e.tenant_id !== tenant || e.season !== season) continue;
      const a = acc.get(e.player_id) ?? { points: 0, at: e.at }; a.points += e.points; a.at = e.at; acc.set(e.player_id, a);
    }
    return [...acc].map(([player_id, a]) => ({ player_id, points: a.points, at: a.at }));
  }

  movements(tenant: string, player: string) { return [...(this.#byPlayer.get(`${tenant}::${player}`) ?? [])]; }
}
