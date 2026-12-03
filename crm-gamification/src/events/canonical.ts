/**
 * Control Tower 360° · Catálogo de eventos canónicos y flujo interno (Listen → … → Measure → Audit).
 *
 * El CRM ya recibe eventos de entrada normalizados (src/domain/events.ts) y registra cada acción en la
 * auditoría con cadena de hashes. Este módulo NO los reemplaza: publica, a partir de ellos, un flujo único
 * con nombres canónicos y un mismo sobre para todo el ecosistema (perfil, gamificación, fidelidad,
 * campañas, protección), en el bus `crm.events.canonical.<tenant>` y en un búfer consultable.
 *
 * Sobre: event_id, tenant_id, brand_id, customer_id (seudonimizado), event_type, timestamp, source,
 * correlation_id, schema_version, payload. Sin datos personales: ids seudonimizados y montos solo donde el
 * evento de origen ya los trae.
 */
import type { EventBus } from '../integration/bus.ts';
import { sha256, type Clock } from '../shared/util.ts';

export type CanonicalStatus = 'soportado' | 'alias' | 'derivado' | 'pendiente';
export type CanonicalDef = { name: string; status: CanonicalStatus; from: string; note: string };

/** Los 26 eventos mínimos del prompt maestro y de dónde salen hoy. */
export const CANONICAL_EVENTS: CanonicalDef[] = [
  { name: 'player.registered', status: 'soportado', from: 'entrada player.registered', note: 'Mismo nombre.' },
  { name: 'player.verified', status: 'soportado', from: 'entrada player.verified', note: 'Mismo nombre.' },
  { name: 'player.login', status: 'soportado', from: 'entrada player.login', note: 'Nuevo tipo de entrada (360°). Requiere que el sitio lo emita.' },
  { name: 'player.preference.updated', status: 'soportado', from: 'entrada player.preference.updated', note: 'Nuevo tipo de entrada (360°).' },
  { name: 'player.consent.updated', status: 'alias', from: 'entrada consent.changed', note: 'El nombre de entrada se mantiene por compatibilidad con SS1.' },
  { name: 'player.limit.updated', status: 'soportado', from: 'entrada player.limit.updated (y rg.status_changed=limited)', note: 'Informativo: nunca alimenta promociones.' },
  { name: 'player.protection.updated', status: 'alias', from: 'entrada rg.status_changed y rg.risk_signal', note: 'Protección: prevalece sobre cualquier regla comercial.' },
  { name: 'mission.started', status: 'derivado', from: 'primer avance de una misión (gamification)', note: 'Se emite con el primer progreso registrado.' },
  { name: 'mission.completed', status: 'derivado', from: 'auditoría mission.completed', note: '' },
  { name: 'challenge.completed', status: 'derivado', from: 'auditoría challenge.completed', note: '' },
  { name: 'achievement.unlocked', status: 'derivado', from: 'auditoría achievement.unlocked y medal.unlocked', note: 'Logros con niveles y medallas del álbum.' },
  { name: 'reward.issued', status: 'derivado', from: 'entrada reward.granted; auditoría gift.claimed, pass.tier_claimed, tournament.results_approved, contest.winners_approved', note: '' },
  { name: 'reward.redeemed', status: 'derivado', from: 'auditoría store.redeemed', note: 'Canje en la tienda de monedas.' },
  { name: 'reward.expired', status: 'derivado', from: 'regalos vencidos sin reclamar (gifts.tick)', note: '' },
  { name: 'tournament.qualified', status: 'derivado', from: 'boletos de participación suficientes para un torneo con boletos de entrada', note: 'Se emite una vez por jugador y torneo.' },
  { name: 'tournament.registered', status: 'derivado', from: 'auditoría tournament.enrolled', note: '' },
  { name: 'loyalty.points.earned', status: 'derivado', from: 'asiento positivo del libro de XP', note: 'XP (progresión) y, desde C-2, el libro de puntos de fidelidad canjeables.' },
  { name: 'loyalty.points.redeemed', status: 'derivado', from: 'asiento negativo del libro de monedas por canje', note: 'Monedas = moneda virtual de fidelidad.' },
  { name: 'vip.status.updated', status: 'alias', from: 'entrada loyalty.level_up y recognition.level_up', note: 'Nivel de fidelidad (por apuestas) y escalera de reconocimiento (C-1, solo actividad del CRM).' },
  { name: 'support.ticket.created', status: 'soportado', from: 'entrada support.ticket.created', note: 'Nuevo tipo de entrada (360°); requiere la fuente de soporte de SS1.' },
  { name: 'support.ticket.resolved', status: 'soportado', from: 'entrada support.ticket.resolved', note: 'Incluye satisfacción opcional (1 a 5).' },
  { name: 'campaign.delivered', status: 'derivado', from: 'recibo de entrega aceptado (channels)', note: '' },
  { name: 'campaign.interacted', status: 'derivado', from: 'lectura en la bandeja in-app', note: 'Clics en canales externos: pendiente de los proveedores.' },
  { name: 'transaction.completed', status: 'alias', from: 'entrada deposit.settled y withdrawal.settled', note: 'Solo observación y conciliación: no dispara incentivos.' },
  { name: 'transaction.reversed', status: 'alias', from: 'entrada deposit.reversed', note: '' },
  { name: 'system.alert.created', status: 'derivado', from: 'alertas de política (fallo cerrado: estado de juego responsable ausente o desactualizado)', note: 'Las alertas de KPI se calculan al consultar; pasarlas al flujo es parte de la Fase 2.' },
];

export type CanonicalEvent = {
  event_id: string; tenant_id: string; brand_id: string | null; customer_id: string | null; event_type: string;
  timestamp: string; source: string; correlation_id: string; schema_version: 1; payload: Record<string, unknown>;
};

const KEEP = 2000;
/** Campos personales que nunca viajan en el flujo canónico (aunque vengan enmascarados). */
const PII = /email|phone|first_name|last_name|full_name|address|device|^ip$|document|birth/i;
const scrubV = (v: unknown): unknown => Array.isArray(v) ? v.map(scrubV) : v && typeof v === 'object' ? scrub(v as Record<string, unknown>) : v;
/** Filtra campos personales en todos los niveles (también en detalles anidados). */
const scrub = (o: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(o).filter(([k]) => !PII.test(k)).map(([k, v]) => [k, scrubV(v)]));

export class CanonicalStream {
  #buf = new Map<string, CanonicalEvent[]>();
  #seen = new Set<string>(); // event_id (estable por origen)
  #clock: Clock; #bus?: EventBus;
  /** Fase 1b: con persistencia, cada evento nuevo va a canonical_events + outbox (en la misma transacción) y el relé lo publica. */
  listeners: ((e: CanonicalEvent) => void)[] = [];
  /** false cuando hay outbox: el bus recibe el evento desde el relé (al menos una vez), no directo */
  directPublish = true;
  constructor(d: { clock: Clock; bus?: EventBus }) { this.#clock = d.clock; this.#bus = d.bus; }
  static topic(tenant: string) { return `crm.events.canonical.${tenant}`; }

  /** Publica un evento canónico. Idempotente por (tenant, tipo, clave de origen). */
  emit(tenant: string, type: string, x: { origin: string; brand_id?: string | null; customer_id?: string | null; correlation_id?: string; source?: string; at?: string; payload?: Record<string, unknown> }): CanonicalEvent | undefined {
    const key = `${tenant}|${type}|${x.origin}`;
    const event_id = `ce_${sha256(key).slice(0, 24)}`;
    if (this.#seen.has(`${tenant}|${event_id}`)) return undefined;
    this.#seen.add(`${tenant}|${event_id}`);
    const e: CanonicalEvent = {
      event_id, tenant_id: tenant, brand_id: x.brand_id ?? null, customer_id: x.customer_id ?? null, event_type: type,
      timestamp: x.at ?? this.#clock.now().toISOString(), source: x.source ?? 'ss1.crm', correlation_id: x.correlation_id ?? x.origin, schema_version: 1, payload: scrub(x.payload ?? {}),
    };
    const arr = this.#buf.get(tenant) ?? []; arr.push(e); if (arr.length > KEEP) arr.splice(0, arr.length - KEEP); this.#buf.set(tenant, arr);
    if (this.directPublish) this.#bus?.publish(CanonicalStream.topic(tenant), e, e.customer_id ?? undefined);
    for (const l of this.listeners) l(e);
    return e;
  }
  /** Arranque o réplica: carga eventos persistidos sin volver a publicarlos. */
  restore(events: CanonicalEvent[]): number {
    let n = 0;
    for (const e of events) {
      const k = `${e.tenant_id}|${e.event_id}`; if (this.#seen.has(k)) continue;
      this.#seen.add(k); n++;
      const arr = this.#buf.get(e.tenant_id) ?? []; arr.push(e); if (arr.length > KEEP) arr.splice(0, arr.length - KEEP); this.#buf.set(e.tenant_id, arr);
    }
    for (const arr of this.#buf.values()) arr.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
    return n;
  }
  list(tenant: string, f: { type?: string; customer?: string; limit?: number } = {}) {
    return (this.#buf.get(tenant) ?? []).filter((e) => (!f.type || e.event_type === f.type) && (!f.customer || e.customer_id === f.customer)).slice(-(f.limit ?? 200)).reverse();
  }
  /** Conteo por tipo en las últimas 24 h (Monitoring Center). */
  stats(tenant: string) {
    const since = this.#clock.now().getTime() - 86_400_000;
    const recent = (this.#buf.get(tenant) ?? []).filter((e) => Date.parse(e.timestamp) >= since);
    const by: Record<string, number> = {};
    for (const e of recent) by[e.event_type] = (by[e.event_type] ?? 0) + 1;
    return { last_24h: recent.length, by_type: by, catalog: CANONICAL_EVENTS.map((d) => ({ ...d, seen_24h: by[d.name] ?? 0 })) };
  }
}
