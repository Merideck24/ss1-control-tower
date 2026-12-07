/**
 * Persistencia del catálogo de gamificación (migración 011): ruletas con su historial de semillas, artículos de la
 * tienda con su stock, predicciones con las elecciones y canjes (el tope por jugador sobrevive al reinicio).
 * Escritura por lotes (≈20 ms) con RLS por tenant. La semilla vigente de cada ruleta queda solo en la base: la API
 * nunca la devuelve hasta que se revela al rotar.
 */
import type { App } from '../app.ts';
import type { MiniGame, Seed } from '../gamification/games.ts';
import type { PickRow, Prediction, Redemption, StoreItem } from '../gamification/store.ts';
import type { MarketPolicy } from '../policy/policyEngine.ts';
import { withTenant, type Db } from './db.ts';

type Batch = { campaigns: Map<string, import('../crm/campaigns.ts').Campaign>; followups: Map<string, import('../crm/followups.ts').FollowUp>; policies: Map<string, MarketPolicy>; proposal?: { value: unknown }; games: Map<string, MiniGame>; seeds: Map<string, Seed[]>; items: Map<string, StoreItem>; predictions: Map<string, Prediction>; picks: Map<string, PickRow>; redemptions: Map<string, Redemption> };

export class PgCatalogStore {
  #db: Db;
  constructor(db: Db) { this.#db = db; }
  async write(tenant: string, b: Batch) {
    await withTenant(this.#db, tenant, async (c) => {
      const def = (kind: string, id: string, status: string, d: unknown, by: string) => c.query(
        `INSERT INTO gamification_definitions (tenant_id, kind, id, status, definition, created_by, updated_at) VALUES ($1,$2,$3,$4,$5,$6,now())
         ON CONFLICT (tenant_id, kind, id) DO UPDATE SET status = EXCLUDED.status, definition = EXCLUDED.definition, updated_at = now()`, [tenant, kind, id, status, JSON.stringify(d), by]);
      const prog = (kind: string, id: string, player: string, st: unknown) => c.query(
        `INSERT INTO gamification_progress (tenant_id, kind, id, player_id, state, updated_at) VALUES ($1,$2,$3,$4,$5,now())
         ON CONFLICT (tenant_id, kind, id, player_id) DO UPDATE SET state = EXCLUDED.state, updated_at = now()`, [tenant, kind, id, player, JSON.stringify(st)]);
      // cada escritura sube la versión del catálogo del tenant: las otras réplicas recargan al verla
      await c.query(`INSERT INTO catalog_versions (tenant_id, version) VALUES ($1, 1) ON CONFLICT (tenant_id) DO UPDATE SET version = catalog_versions.version + 1`, [tenant]);
      for (const f of b.followups.values()) await def('followup', f.id, f.status, f, f.created_by);
      for (const c of b.campaigns.values()) await def('campaign', c.id, c.status, c, c.created_by);
      for (const p of b.policies.values()) await def('market_policy', `${p.brand_id}:${p.market}`, 'active', p, 'governance');
      if (b.proposal) await prog('points_proposal', 'current', '-', b.proposal.value);
      for (const g of b.games.values()) await def('minigame', g.id, g.status, g, g.created_by);
      for (const [id, s] of b.seeds) await prog('minigame_seed', id, '-', s);
      for (const i of b.items.values()) await def('store_item', i.id, i.active ? 'active' : 'paused', i, 'system');
      for (const p of b.predictions.values()) await def('prediction', p.id, p.status, p, p.created_by);
      for (const k of b.picks.values()) await prog('prediction_pick', k.prediction_id, k.player_id, k);
      for (const r of b.redemptions.values()) await prog('store_redemption', r.request_id, r.player_id, r);
    });
  }
  async version(tenant: string) { return withTenant(this.#db, tenant, async (c) => Number((await c.query(`SELECT version FROM catalog_versions`)).rows[0]?.version ?? 0)); }
  async load(tenant: string) {
    return withTenant(this.#db, tenant, async (c) => {
      const d = (await c.query(`SELECT kind, definition FROM gamification_definitions WHERE kind IN ('minigame','store_item','prediction','market_policy','followup','campaign')`)).rows;
      const p = (await c.query(`SELECT kind, id, state FROM gamification_progress WHERE kind IN ('minigame_seed','prediction_pick','store_redemption','points_proposal')`)).rows;
      const defs = <T,>(k: string) => d.filter((r) => r.kind === k).map((r) => r.definition as T);
      return {
        campaigns: defs<import('../crm/campaigns.ts').Campaign>('campaign'), followups: defs<import('../crm/followups.ts').FollowUp>('followup'), policies: defs<MarketPolicy>('market_policy'), proposal: (p.find((r) => r.kind === 'points_proposal')?.state ?? null) as unknown,
        games: defs<MiniGame>('minigame'), items: defs<StoreItem>('store_item'), predictions: defs<Prediction>('prediction'),
        seeds: Object.fromEntries(p.filter((r) => r.kind === 'minigame_seed').map((r) => [r.id as string, r.state as Seed[]])),
        picks: p.filter((r) => r.kind === 'prediction_pick').map((r) => r.state as PickRow),
        redemptions: p.filter((r) => r.kind === 'store_redemption').map((r) => r.state as Redemption),
      };
    });
  }
}

export function attachCatalog(app: App, store: PgCatalogStore, onError: (e: unknown) => void = (e) => console.error('[persistencia del catálogo]', e)) {
  const by = new Map<string, Batch>();
  let applying = false; // al aplicar lo que escribió otra réplica no se vuelve a escribir
  const q = (t: string) => { let x = by.get(t); if (!x) by.set(t, (x = { campaigns: new Map(), followups: new Map(), policies: new Map(), games: new Map(), seeds: new Map(), items: new Map(), predictions: new Map(), picks: new Map(), redemptions: new Map() })); return x; };
  let chain: Promise<unknown> = Promise.resolve(); let timer: ReturnType<typeof setTimeout> | null = null;
  const drain = async () => { const b = [...by]; by.clear(); for (const [t, x] of b) await store.write(t, x); };
  const schedule = () => { if (!timer) timer = setTimeout(() => { timer = null; chain = chain.then(drain).catch(onError); }, 20); };
  app.campaigns.onChange = (c) => { if (applying) return; q(c.tenant_id).campaigns.set(c.id, structuredClone(c)); schedule(); };
  app.followups.onChange = (f) => { if (applying) return; q(f.tenant_id).followups.set(f.id, structuredClone(f)); schedule(); };
  app.points.onProposal = (t, v) => { if (applying) return; q(t).proposal = { value: v }; schedule(); };
  app.games.onGame = (t, g, seeds) => { if (applying) return; q(t).games.set(g.id, g); q(t).seeds.set(g.id, seeds); schedule(); };
  app.store.onCatalog = (x) => { if (applying) return;
    for (const i of x.items ?? []) q(i.tenant_id).items.set(i.id, i);
    for (const p of x.predictions ?? []) q(p.tenant_id).predictions.set(p.id, p);
    for (const k of x.picks ?? []) q(k.tenant_id).picks.set(`${k.prediction_id}:${k.player_id}`, k);
    for (const r of x.redemptions ?? []) q(r.tenant_id).redemptions.set(r.request_id, r);
    schedule();
  };
  return { suspend: async <T,>(fn: () => Promise<T> | T) => { applying = true; try { return await fn(); } finally { applying = false; } },
    pushPolicy: (t: string, p: MarketPolicy) => { if (applying) return; q(t).policies.set(`${p.brand_id}:${p.market}`, structuredClone(p)); schedule(); }, flush: async () => { while (timer || by.size) { if (timer) { clearTimeout(timer); timer = null; } chain = chain.then(drain).catch(onError); await chain; } await chain; } };
}

/** Políticas por mercado: se cargan DESPUÉS de sembrar los valores por defecto (lo aprobado manda) y desde ahí se guardan. */
export async function loadPolicies(app: App, store: PgCatalogStore, tenants: string[]) {
  let n = 0;
  for (const t of tenants) for (const p of (await store.load(t)).policies) { app.policy.setPolicy(t, p); n++; }
  return n;
}
export function attachPolicies(app: App, flushable: { push: (t: string, p: MarketPolicy) => void }) { app.policy.onSet = (t, p) => flushable.push(t, p); }

export async function loadCatalog(app: App, store: PgCatalogStore, tenants: string[]) {
  let n = 0;
  for (const t of tenants) {
    const d = await store.load(t);
    app.games.restoreGames(t, d.games, d.seeds);
    app.store.restoreCatalog(t, d);
    if (d.proposal) app.points.restoreProposal(t, d.proposal as never);
    app.followups.restore(d.followups);
    app.campaigns.restore(d.campaigns);
    n += d.games.length + d.items.length + d.predictions.length + d.picks.length + d.redemptions.length;
  }
  return n;
}

/**
 * Sincronización entre réplicas: si la versión del catálogo del tenant cambió, se recarga lo que escribieron otras
 * réplicas (ruletas, tienda con el stock autoritativo, predicciones, canjes, políticas y propuesta de migración).
 * Las réplicas ven publicaciones, pausas y cambios de stock en el siguiente ciclo, sin reiniciar.
 */
export async function syncCatalog(app: App, store: PgCatalogStore, tenants: string[], seen: Map<string, number>, ctl: { suspend: <T>(fn: () => Promise<T> | T) => Promise<T> }, stock?: (t: string) => Promise<Record<string, number>>) {
  let changed = 0;
  for (const t of tenants) {
    const v = await store.version(t);
    if (v <= (seen.get(t) ?? 0)) continue;
    const d = await store.load(t);
    const st = stock ? await stock(t) : {};
    for (const i of d.items) if (st[i.id] !== undefined) i.stock = st[i.id];
    await ctl.suspend(() => {
      app.games.restoreGames(t, d.games, d.seeds);
      app.store.restoreCatalog(t, d);
      for (const p of d.policies) app.policy.setPolicy(t, p);
      app.points.restoreProposal(t, d.proposal as never, true);
      app.followups.restore(d.followups);
      app.campaigns.restore(d.campaigns);
    });
    seen.set(t, v); changed++;
  }
  return changed;
}
