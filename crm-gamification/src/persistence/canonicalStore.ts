/**
 * Fase 1b · Flujo canónico durable (migración 010).
 *
 * - Cada evento canónico nuevo se escribe en `canonical_events` y en `canonical_outbox` en la MISMA
 *   transacción (único por tenant y event_id): si la escritura no ocurre, tampoco queda pendiente de publicar.
 * - El relé toma pendientes con `FOR UPDATE SKIP LOCKED` (varias réplicas no publican el mismo lote a la vez),
 *   los publica en el bus y los marca. Si el bus falla, reintenta con espera creciente (hasta 10 min) y guarda
 *   el error. Resultado: entrega al menos una vez; los consumidores deduplican por event_id.
 * - Al arrancar se cargan los últimos eventos para la consulta y el Control Tower.
 */
import type { App } from '../app.ts';
import { CanonicalStream, type CanonicalEvent } from '../events/canonical.ts';
import type { BusPublisher } from '../integration/busAdapters.ts';
import { withTenant, type Db } from './db.ts';

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : String(v));

export class PgCanonicalStore {
  #db: Db;
  constructor(db: Db) { this.#db = db; }
  async write(tenant: string, events: CanonicalEvent[]) {
    if (!events.length) return 0;
    return withTenant(this.#db, tenant, async (c) => {
      let n = 0;
      for (const e of events) {
        const r = await c.query(`INSERT INTO canonical_events (tenant_id, event_id, event_type, brand_id, customer_id, ts, source, correlation_id, schema_version, payload)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (tenant_id, event_id) DO NOTHING`,
          [tenant, e.event_id, e.event_type, e.brand_id, e.customer_id, e.timestamp, e.source, e.correlation_id, e.schema_version, JSON.stringify(e.payload)]);
        if (!r.rowCount) continue;
        await c.query(`INSERT INTO canonical_outbox (tenant_id, event_id, topic, partition_key) VALUES ($1,$2,$3,$4) ON CONFLICT (tenant_id, event_id) DO NOTHING`, [tenant, e.event_id, CanonicalStream.topic(tenant), e.customer_id]);
        n++;
      }
      return n;
    });
  }
  async recent(tenant: string, limit = 2000): Promise<CanonicalEvent[]> {
    return withTenant(this.#db, tenant, async (c) => (await c.query(`SELECT * FROM (SELECT * FROM canonical_events ORDER BY seq DESC LIMIT $1) x ORDER BY seq`, [limit])).rows.map(row));
  }
  /** Publica hasta `limit` pendientes de un tenant. Devuelve publicados y fallidos. */
  async relay(tenant: string, pub: BusPublisher, limit = 200) {
    return withTenant(this.#db, tenant, async (c) => {
      const pend = (await c.query(`SELECT o.id, o.topic, o.partition_key, o.attempts, e.* FROM canonical_outbox o JOIN canonical_events e ON e.tenant_id = o.tenant_id AND e.event_id = o.event_id
        WHERE o.published_at IS NULL AND o.next_attempt_at <= now() ORDER BY o.id LIMIT $1 FOR UPDATE OF o SKIP LOCKED`, [limit])).rows;
      if (!pend.length) return { published: 0, failed: 0 };
      try {
        await pub.publish(pend.map((r) => ({ topic: r.topic, key: r.partition_key, id: r.event_id, value: row(r) })));
        await c.query(`UPDATE canonical_outbox SET published_at = now(), attempts = attempts + 1, last_error = NULL WHERE id = ANY($1::bigint[])`, [pend.map((r) => r.id)]);
        return { published: pend.length, failed: 0 };
      } catch (err) {
        await c.query(`UPDATE canonical_outbox SET attempts = attempts + 1, last_error = $2, next_attempt_at = now() + make_interval(secs => LEAST(600, 2 ^ LEAST(attempts + 1, 10))) WHERE id = ANY($1::bigint[])`, [pend.map((r) => r.id), String((err as Error).message).slice(0, 300)]);
        return { published: 0, failed: pend.length, error: (err as Error).message };
      }
    });
  }
  async status(tenant: string) {
    return withTenant(this.#db, tenant, async (c) => {
      const r = (await c.query(`SELECT count(*) FILTER (WHERE published_at IS NULL) AS pending, count(*) FILTER (WHERE published_at IS NOT NULL) AS published,
        count(*) FILTER (WHERE published_at IS NULL AND attempts > 0) AS retrying, min(next_attempt_at) FILTER (WHERE published_at IS NULL) AS next_at,
        (SELECT last_error FROM canonical_outbox WHERE last_error IS NOT NULL AND published_at IS NULL ORDER BY id DESC LIMIT 1) AS last_error FROM canonical_outbox`)).rows[0];
      const stored = Number((await c.query(`SELECT count(*) AS n FROM canonical_events`)).rows[0].n);
      return { stored, pending: Number(r.pending), published: Number(r.published), retrying: Number(r.retrying), next_attempt_at: r.next_at ? iso(r.next_at) : null, last_error: r.last_error ?? null };
    });
  }
}

function row(r: Record<string, unknown>): CanonicalEvent {
  return { event_id: String(r.event_id), tenant_id: String(r.tenant_id), brand_id: (r.brand_id as string) ?? null, customer_id: (r.customer_id as string) ?? null, event_type: String(r.event_type),
    timestamp: iso(r.ts), source: String(r.source), correlation_id: String(r.correlation_id), schema_version: 1, payload: (r.payload as Record<string, unknown>) ?? {} };
}

/** Engancha el flujo canónico a la base: escritura por lotes (≈20 ms) y relé del outbox. */
export function attachCanonical(app: App, store: PgCanonicalStore, pub: BusPublisher, onError: (e: unknown) => void = (e) => console.error('[flujo canónico]', e)) {
  app.events.directPublish = false; // el bus recibe desde el relé
  const by = new Map<string, CanonicalEvent[]>();
  let chain: Promise<unknown> = Promise.resolve(); let timer: ReturnType<typeof setTimeout> | null = null;
  const drain = async () => { const b = [...by]; by.clear(); for (const [t, xs] of b) await store.write(t, xs); };
  const schedule = () => { if (!timer) timer = setTimeout(() => { timer = null; chain = chain.then(drain).catch(onError); }, 20); };
  app.events.listeners.push((e) => { const xs = by.get(e.tenant_id) ?? []; xs.push(e); by.set(e.tenant_id, xs); schedule(); });
  const flush = async () => { while (timer || by.size) { if (timer) { clearTimeout(timer); timer = null; } chain = chain.then(drain).catch(onError); await chain; } await chain; };
  // vacía los pendientes por lotes de 500 hasta 40 lotes por ciclo (20.000 eventos); se detiene en el primer fallo del bus
  const relay = async (tenants: string[], o: { batch?: number; maxBatches?: number } = {}) => {
    let published = 0, failed = 0;
    for (const t of tenants) for (let i = 0; i < (o.maxBatches ?? 40); i++) { const r = await store.relay(t, pub, o.batch ?? 500); published += r.published; failed += r.failed; if (r.failed || r.published < (o.batch ?? 500)) break; }
    return { published, failed };
  };
  return { flush, relay, publisher: pub.kind };
}

export async function loadCanonical(app: App, store: PgCanonicalStore, tenants: string[]) {
  let n = 0; for (const t of tenants) n += app.events.restore(await store.recent(t)); return n;
}
