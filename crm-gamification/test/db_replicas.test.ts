/**
 * Dos réplicas web sobre la misma base (migración 012): catálogo sincronizado por versión, canjes reservados en una
 * transacción (stock, tope y saldo), solicitudes idempotentes entre réplicas, reembolso y asientos rechazados que
 * quedan registrados en vez de perderse. Base propia descartable (crm_test_replicas). Se omite sin DATABASE_URL.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { createApp, ev } from '../src/app.ts';
import { createPool, withTenant, type Db } from '../src/persistence/db.ts';
import { migrate } from '../src/persistence/migrate.ts';
import { bootWithDb, type Booted } from '../src/persistence/boot.ts';
import { ManualClock } from '../src/shared/util.ts';
import { T } from './helpers.ts';

const BASE = process.env.DATABASE_URL;
const skip = !BASE;
const DBNAME = 'crm_test_replicas';
let URL_ = '', admin: Db;
before(async () => {
  if (skip) return;
  const root = new pg.Client({ connectionString: BASE }); await root.connect();
  await root.query(`DROP DATABASE IF EXISTS ${DBNAME} WITH (FORCE)`); await root.query(`CREATE DATABASE ${DBNAME}`); await root.end();
  const u = new URL(BASE!); u.pathname = '/' + DBNAME; URL_ = u.toString();
  admin = createPool(URL_); await migrate(admin);
});
after(async () => { await admin?.end(); });

const clock = new ManualClock('2026-12-06T15:00:00Z');
type R = { app: ReturnType<typeof createApp>; b: Booted };
const replica = async (w: string): Promise<R> => { const app = createApp(clock); const b = await bootWithDb(app, { role: 'web', tenants: [T], url: URL_, writer: w, log: () => {} }); return { app, b }; };
const player = (x: R, p: string) => {
  for (const [t, pl] of [['player.registered', { country: 'CO', locale: 'es', timezone: 'America/Bogota' }], ['rg.status_changed', { status: 'none' }]] as const) x.app.ingestor.ingest(ev(T, p, t as never, pl as never, clock.now().toISOString(), { event_id: `${p}-${t}` }));
};
const A_ = { id: 'ana@ss1', tenant_id: T };

test('Réplicas: catálogo por versión, último artículo y saldo reservados en la base, idempotencia, reembolso y fallos registrados', { skip }, async () => {
  const A = await replica('web-a'), B = await replica('web-b');
  try {
    for (const x of [A, B]) { player(x, 'p1'); player(x, 'p2'); }
    // publicar en A → B lo ve sin reiniciar
    A.app.store.saveItem(A_, { id: 's_last', name: 'Último', price_coins: 100, price_points: 100, stock: 1, per_player_limit: 5, reward: { physical: 'x' }, active: true });
    A.app.games.saveGame(A_, { id: 'g_rep', brand_id: 'rumbawin', name: 'Rep', kind: 'wheel', spins_per_day: 1, prizes: [{ id: 'n', label: 'Nada', weight: 1, prize: {} }] } as never);
    A.app.store.adjust(A_, 'p1', 150, 'saldo de prueba', 'rep-c1');
    await A.b.flush(); await B.b.tick();
    assert.ok(B.app.store.items(T).some((i) => i.id === 's_last'), 'B ve el artículo');
    assert.ok(B.app.games.game(T, 'g_rep'), 'B ve la ruleta');
    A.app.games.setGameStatus(A_, 'g_rep', 'paused'); await A.b.flush(); await B.b.tick();
    assert.equal(B.app.games.game(T, 'g_rep')!.status, 'paused', 'B ve la pausa');
    // el último artículo y un saldo que alcanza para uno: canjes simultáneos desde las dos réplicas
    const res = await Promise.allSettled([A.app.store.redeem(T, 'p1', 's_last', 'req-A'), B.app.store.redeem(T, 'p1', 's_last', 'req-B')]);
    assert.equal(res.filter((r) => r.status === 'fulfilled').length, 1, 'un solo canje');
    assert.match(String((res.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason?.message), /sin stock|saldo insuficiente/);
    await A.b.flush(); await B.b.flush();
    const q = async (sql: string) => withTenant(admin, T, async (c) => (await c.query(sql)).rows[0]);
    assert.equal(Number((await q(`SELECT balance FROM coin_balances WHERE player_id='p1'`)).balance), 50, 'saldo 150 − 100');
    assert.equal(Number((await q(`SELECT stock FROM store_stock WHERE item_id='s_last'`)).stock), 0);
    // la misma solicitud repetida en la otra réplica: devuelve el mismo canje, sin cobrar dos veces
    const winner = res.findIndex((r) => r.status === 'fulfilled') === 0 ? 'req-A' : 'req-B';
    const again = await (winner === 'req-A' ? B : A).app.store.redeem(T, 'p1', 's_last', winner);
    assert.equal(again.status, 'fulfilled');
    assert.equal(Number((await q(`SELECT balance FROM coin_balances WHERE player_id='p1'`)).balance), 50, 'sin doble cargo');
    // reposición en A → B ve el stock; puntos simultáneos con saldo para uno
    A.app.store.saveItem(A_, { id: 's_last', name: 'Último', price_coins: 100, price_points: 100, stock: 5, per_player_limit: 5, reward: { physical: 'x' }, active: true });
    A.app.loyalty.award(T, 'rumbawin', 'p2', 150, 'challenge:qa', 'rep-x'); // 150 puntos por actividad
    await A.b.flush(); await new Promise((r) => setTimeout(r, 50)); await B.b.tick();
    assert.equal(B.app.store.items(T).find((i) => i.id === 's_last')!.stock, 5, 'B ve la reposición');
    await B.b.tick(); // B carga los puntos de p2 desde el libro
    const pts = await Promise.allSettled([A.app.store.redeem(T, 'p2', 's_last', 'pts-A', { currency: 'points' }), B.app.store.redeem(T, 'p2', 's_last', 'pts-B', { currency: 'points' })]);
    assert.equal(pts.filter((r) => r.status === 'fulfilled').length, 1, 'un solo canje con puntos');
    await A.b.flush(); await B.b.flush();
    assert.equal(Number((await q(`SELECT balance FROM points_balances WHERE player_id='p2'`)).balance), 50, 'puntos 150 − 100, nunca negativos');
    // un asiento que la base rechaza (dejaría el saldo negativo) queda registrado; los demás del lote se guardan
    // (la memoria de A cree que hay 50; en la base ya hay 0 porque otra réplica debitó y A aún no lo cargó)
    await withTenant(admin, T, (c) => c.query(`UPDATE coin_balances SET balance = 0 WHERE player_id = 'p1'`));
    A.app.store.adjust(A_, 'p1', -40, 'ajuste que la base rechaza', 'rep-neg');
    A.app.store.adjust(A_, 'p2', 7, 'ajuste válido en el mismo lote', 'rep-ok');
    await A.b.flush();
    assert.ok(A.app.persistenceFailures.some((f) => f.ref === 'adjust:rep-neg'), 'el rechazo queda visible');
    assert.equal(Number((await q(`SELECT count(*) AS n FROM persistence_failures WHERE ref='adjust:rep-neg'`)).n), 1);
    assert.equal(Number((await q(`SELECT balance FROM coin_balances WHERE player_id='p1'`)).balance), 0, 'nunca negativo');
    assert.equal(Number((await q(`SELECT balance FROM coin_balances WHERE player_id='p2'`)).balance), 7, 'el asiento válido del lote se guardó');
  } finally { await A.b.stop(); await B.b.stop(); }
});

test('Preferencia antigua de gamificación: se guarda, la ve la otra réplica y sobrevive al reinicio', { skip }, async () => {
  const { route } = await import('../src/api/router.ts');
  const A = await replica('web-a2'), B = await replica('web-b2');
  try {
    player(A, 'g1');
    const r = await route(A.app, { method: 'POST', path: '/players/g1/gamification-preference', query: new URLSearchParams(), headers: { 'x-tenant-id': T, 'x-roles': 'support', 'x-actor': 'sop@ss1' }, body: { opt_out: true } });
    assert.equal(r.status, 200);
    await A.b.flush(); await B.b.tick();
    assert.equal(B.app.loyalty.isOptedOut(T, 'g1'), true, 'la otra réplica la aplica');
    assert.equal((B.app.ingestor.get(T, 'g1')?.preferences?.value as Record<string, unknown>).gamification, false, 'visible en Perfil 360');
  } finally { await A.b.stop(); await B.b.stop(); }
  const C = await replica('web-c2');
  try { assert.equal(C.app.loyalty.isOptedOut(T, 'g1'), true, 'tras reiniciar'); } finally { await C.b.stop(); }
});

test('Seguimientos: la otra réplica los ve, sobreviven al reinicio y el reintento no duplica', { skip }, async () => {
  const A = await replica('web-a3'), B = await replica('web-b3');
  const actor = { id: 'ana@ss1', tenant_id: T };
  let id = '';
  try {
    const body = { request_id: 'fu-rq-1', title: 'Revisar la entrega de la misión', owner: 'ops@ss1', due_at: '2026-12-10', origin: { type: 'report', id: 'bi:report', label: 'BI', route: 'business-intelligence', context: { days: '30' } } };
    id = A.app.followups.create(actor, body as never).id;
    await A.b.flush(); await B.b.tick();
    assert.ok(B.app.followups.get(T, id), 'B lo ve');
    assert.equal(B.app.followups.create(actor, body as never).id, id, 'reintento en la otra réplica: no duplica');
    B.app.followups.update(actor, id, { action: 'resolve', outcome: 'Canal reenviado' });
    await B.b.flush(); await A.b.tick();
    assert.equal(A.app.followups.get(T, id)!.status, 'done', 'A ve la resolución');
  } finally { await A.b.stop(); await B.b.stop(); }
  const C = await replica('web-c3');
  try { assert.equal(C.app.followups.get(T, id)?.outcome, 'Canal reenviado', 'tras reiniciar'); } finally { await C.b.stop(); }
});

test('Campañas guiadas: el borrador se reanuda en otra réplica y tras reiniciar', { skip }, async () => {
  const A = await replica('web-a4'), B = await replica('web-b4');
  const actor = { id: 'ana@ss1', tenant_id: T };
  const tpl = A.app.channels.templates(T);
  let id = '';
  try {
    id = A.app.campaigns.save(actor, { request_id: 'cmp-rq-1', name: 'Reactivar verificados', objective: 'reactivation', step: 'audience' } as never, tpl).id;
    await A.b.flush(); await B.b.tick();
    assert.equal(B.app.campaigns.get(T, id)?.step, 'audience', 'B lo ve en el paso donde quedó');
    B.app.campaigns.save(actor, { id, channel: 'email', step: 'message' } as never, tpl);
    await B.b.flush(); await A.b.tick();
    assert.equal(A.app.campaigns.get(T, id)?.channel, 'email', 'A ve el avance');
  } finally { await A.b.stop(); await B.b.stop(); }
  const C = await replica('web-c4');
  try { assert.equal(C.app.campaigns.get(T, id)?.step, 'message', 'tras reiniciar'); } finally { await C.b.stop(); }
});
