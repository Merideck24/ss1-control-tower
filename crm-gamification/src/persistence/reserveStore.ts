/**
 * Canjes consistentes entre réplicas (migración 012). La reserva de un canje es UNA transacción en PostgreSQL:
 *   1. la solicitud se registra una sola vez en el tenant (si otra réplica ya la tomó, se devuelve esa);
 *   2. el tope por jugador se cuenta en la base;
 *   3. el stock baja solo si queda (CHECK stock >= 0);
 *   4. el saldo (monedas o puntos) baja solo si alcanza (CHECK balance >= 0), con el asiento en su libro.
 * Si algo falla, nada queda aplicado. La memoria de cada réplica solo refleja lo que la base ya aceptó.
 */
import type { Reservation } from '../gamification/store.ts';
import { DomainError } from '../shared/util.ts';
import { withTenant, type Db } from './db.ts';

export class PgReserveStore {
  #db: Db;
  constructor(db: Db) { this.#db = db; }

  async reserve(tenant: string, r: Reservation): Promise<{ duplicate?: { status: 'reserved' | 'fulfilled' | 'refunded'; price: number; currency: 'coins' | 'points'; at: string; player_id: string } }> {
    return withTenant(this.#db, tenant, async (c) => {
      const ins = await c.query(`INSERT INTO redemption_requests (tenant_id, request_id, player_id, item_id, currency, price, status, at) VALUES ($1,$2,$3,$4,$5,$6,'reserved',$7) ON CONFLICT (tenant_id, request_id) DO NOTHING`,
        [tenant, r.request_id, r.player_id, r.item_id, r.currency, r.price, r.at]);
      if (!ins.rowCount) {
        const prev = (await c.query(`SELECT status, price, currency, at, player_id FROM redemption_requests WHERE request_id = $1`, [r.request_id])).rows[0];
        return { duplicate: { status: prev.status, price: Number(prev.price), currency: prev.currency, at: prev.at instanceof Date ? prev.at.toISOString() : String(prev.at), player_id: prev.player_id } };
      }
      const used = Number((await c.query(`SELECT count(*) AS n FROM redemption_requests WHERE player_id = $1 AND item_id = $2 AND status <> 'refunded'`, [r.player_id, r.item_id])).rows[0].n);
      if (used > r.per_player_limit) throw new DomainError('limit_reached', 'límite por jugador alcanzado');
      await c.query(`INSERT INTO store_stock (tenant_id, item_id, stock) VALUES ($1,$2,$3) ON CONFLICT (tenant_id, item_id) DO NOTHING`, [tenant, r.item_id, Math.max(0, r.initial_stock)]);
      if (!(await c.query(`UPDATE store_stock SET stock = stock - 1 WHERE item_id = $1 AND stock > 0`, [r.item_id])).rowCount) throw new DomainError('out_of_stock', 'sin stock');
      if (r.currency === 'coins') {
        await c.query(`INSERT INTO coin_balances (tenant_id, player_id, balance) VALUES ($1,$2,0) ON CONFLICT (tenant_id, player_id) DO NOTHING`, [tenant, r.player_id]);
        if (!(await c.query(`UPDATE coin_balances SET balance = balance - $2 WHERE player_id = $1 AND balance >= $2`, [r.player_id, r.price])).rowCount) throw new DomainError('insufficient_coins', 'saldo insuficiente');
        await c.query(`INSERT INTO coin_ledger (tenant_id, player_id, amount, reason, ref, at) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (tenant_id, ref) DO NOTHING`, [tenant, r.player_id, -r.price, r.reason, r.ledger_ref, r.at]);
      } else {
        await c.query(`INSERT INTO points_balances (tenant_id, player_id, balance) VALUES ($1,$2,0) ON CONFLICT (tenant_id, player_id) DO NOTHING`, [tenant, r.player_id]);
        if (!(await c.query(`UPDATE points_balances SET balance = balance - $2 WHERE player_id = $1 AND balance >= $2`, [r.player_id, r.price])).rowCount) throw new DomainError('insufficient_points', 'puntos insuficientes');
        await c.query(`INSERT INTO points_ledger (tenant_id, player_id, amount, reason, ref, at) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (tenant_id, ref) DO NOTHING`, [tenant, r.player_id, -r.price, r.reason, `spend:${r.ledger_ref}`, r.at]);
      }
      return {};
    });
  }

  /** Cierra la solicitud. Si se reembolsa, devuelve stock y saldo en la misma transacción (idempotente por ref). */
  async settle(tenant: string, x: { request_id: string; item_id: string; player_id: string; currency: 'coins' | 'points'; price: number; status: 'fulfilled' | 'refunded'; refund_ref: string; reason: string; at: string }) {
    await withTenant(this.#db, tenant, async (c) => {
      const up = await c.query(`UPDATE redemption_requests SET status = $2 WHERE request_id = $1 AND status = 'reserved'`, [x.request_id, x.status]);
      if (!up.rowCount || x.status !== 'refunded') return;
      await c.query(`UPDATE store_stock SET stock = stock + 1 WHERE item_id = $1`, [x.item_id]);
      const [ledger, bal] = x.currency === 'coins' ? ['coin_ledger', 'coin_balances'] : ['points_ledger', 'points_balances'];
      const ins = await c.query(`INSERT INTO ${ledger} (tenant_id, player_id, amount, reason, ref, at) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (tenant_id, ref) DO NOTHING`, [tenant, x.player_id, x.price, x.reason, x.refund_ref, x.at]);
      if (ins.rowCount) await c.query(`UPDATE ${bal} SET balance = balance + $2 WHERE player_id = $1`, [x.player_id, x.price]);
    });
  }

  async stock(tenant: string) {
    return withTenant(this.#db, tenant, async (c) => Object.fromEntries((await c.query(`SELECT item_id, stock FROM store_stock`)).rows.map((r) => [r.item_id as string, Number(r.stock)])));
  }
  /** Fija el stock al guardar un artículo (reposición o alta). */
  async setStock(tenant: string, item: string, stock: number) {
    await withTenant(this.#db, tenant, (c) => c.query(`INSERT INTO store_stock (tenant_id, item_id, stock) VALUES ($1,$2,$3) ON CONFLICT (tenant_id, item_id) DO UPDATE SET stock = EXCLUDED.stock`, [tenant, item, Math.max(0, stock)]));
  }
}
