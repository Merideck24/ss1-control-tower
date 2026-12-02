/**
 * Fase 1b y C-2 contra PostgreSQL real: flujo canónico durable con outbox (entrega al menos una vez,
 * reintento con espera, sin duplicados al reiniciar) y libro de puntos de fidelidad.
 * Usa su propia base descartable (crm_test_canon). Se omite sin DATABASE_URL.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { createApp, ev, seedTenant } from '../src/app.ts';
import { createPool, withTenant, type Db } from '../src/persistence/db.ts';
import { migrate } from '../src/persistence/migrate.ts';
import { attachCanonical, loadCanonical, PgCanonicalStore } from '../src/persistence/canonicalStore.ts';
import { attachLedgers, PgLedgerStore, syncLedgers, type Cursor } from '../src/persistence/ledgerStore.ts';
import { InMemoryPublisher, type BusPublisher } from '../src/integration/busAdapters.ts';
import { InMemoryBus } from '../src/integration/bus.ts';
import { ManualClock } from '../src/shared/util.ts';
import { onboard, T } from './helpers.ts';

const BASE = process.env.DATABASE_URL;
const skip = !BASE;
const DBNAME = 'crm_test_canon';
let db: Db;

before(async () => {
  if (skip) return;
  const root = new pg.Client({ connectionString: BASE });
  await root.connect();
  await root.query(`DROP DATABASE IF EXISTS ${DBNAME} WITH (FORCE)`);
  await root.query(`CREATE DATABASE ${DBNAME}`);
  await root.end();
  const u = new URL(BASE!); u.pathname = '/' + DBNAME;
  db = createPool(u.toString());
  await migrate(db);
});
after(async () => { await db?.end(); });

const world = () => { const clock = new ManualClock('2026-12-02T15:00:00Z'); const app = createApp(clock); seedTenant(app, T); return { app, clock }; };

test('Fase 1b: canonical_events + outbox — escritura atómica, reintento con espera, publicación y reinicio sin duplicados', { skip }, async () => {
  const store = new PgCanonicalStore(db);
  const { app, clock } = world();
  const bus = new InMemoryBus();
  let down = true;
  const flaky: BusPublisher = { kind: 'qa', publish: async (b) => { if (down) throw new Error('broker caído'); await new InMemoryPublisher(bus).publish(b); } };
  const c = attachCanonical(app, store, flaky);
  onboard(app, clock, 'o1');
  app.ingestor.ingest(ev(T, 'o1', 'player.login', { channel: 'web' }, clock.now().toISOString(), { event_id: 'login-1' }));
  await c.flush();
  const st0 = await store.status(T);
  assert.ok(st0.stored >= 2 && st0.pending === st0.stored, JSON.stringify(st0));
  // el bus falla: queda pendiente con error y espera creciente
  const r1 = await c.relay([T]);
  assert.equal(r1.published, 0); assert.ok(r1.failed >= 2);
  const st1 = await store.status(T);
  assert.equal(st1.retrying, st1.pending); assert.match(st1.last_error ?? '', /broker caído/);
  assert.equal((await c.relay([T])).failed, 0, 'en espera: no reintenta enseguida');
  // vuelve el bus: se publica todo una vez
  down = false;
  await withTenant(db, T, (x) => x.query('UPDATE canonical_outbox SET next_attempt_at = now()'));
  const r2 = await c.relay([T]);
  assert.equal(r2.published, st0.stored);
  assert.equal(bus.recent(`crm.events.canonical.${T}`).length, st0.stored, 'cada evento llegó al bus');
  assert.equal((await store.status(T)).pending, 0);
  // reinicio: se cargan los eventos; volver a emitir el mismo hecho no duplica ni re-publica
  const w2 = world();
  const n = await loadCanonical(w2.app, store, [T]);
  assert.equal(n, st0.stored);
  const c2 = attachCanonical(w2.app, store, new InMemoryPublisher(bus));
  onboard(w2.app, w2.clock, 'o1');
  w2.app.ingestor.ingest(ev(T, 'o1', 'player.login', { channel: 'web' }, w2.clock.now().toISOString(), { event_id: 'login-1' }));
  await c2.flush();
  const logins = await withTenant(db, T, async (x) => Number((await x.query(`SELECT count(*) AS n FROM canonical_events WHERE event_type = 'player.login'`)).rows[0].n));
  assert.equal(logins, 1, 'el mismo inicio de sesión no se duplica al reiniciar');
  const st2 = await store.status(T);
  assert.equal((await c2.relay([T])).published, st2.stored - st0.stored, 'solo se publican los hechos nuevos (el onboarding repetido trae eventos de origen nuevos)');
  // RLS: las tres tablas nuevas tienen aislamiento por tenant (la prueba corre como superusuario, que lo omite)
  const pol = (await db.query(`SELECT tablename FROM pg_policies WHERE policyname = 'tenant_isolation' AND tablename IN ('points_ledger','canonical_events','canonical_outbox') ORDER BY 1`)).rows.map((r) => r.tablename);
  assert.deepEqual(pol, ['canonical_events', 'canonical_outbox', 'points_ledger']);
});

test('C-2: el libro de puntos se persiste y sobrevive al reinicio (migración incluida)', { skip }, async () => {
  const ledgers = new PgLedgerStore(db);
  const { app, clock } = world();
  const l = attachLedgers(app, ledgers);
  onboard(app, clock, 'pp1');
  app.loyalty.award(T, 'rumbawin', 'pp1', 75, 'challenge:qa', 'pp-1');
  app.points.propose({ id: 'ana@ss1', tenant_id: T });
  app.points.approve({ id: 'beto@ss1', tenant_id: T }, app.points.plan(T).hash);
  await l.flush();
  const bal = app.points.balance(T, 'pp1');
  assert.equal(bal, 150, '75 por actividad + 75 migrados');
  const w2 = world();
  await syncLedgers(w2.app, ledgers, [T], new Map<string, Cursor>());
  assert.equal(w2.app.points.balance(T, 'pp1'), bal);
  assert.equal(w2.app.points.plan(T).rows.some((r) => r.player_id === 'pp1'), false, 'la migración no se repite tras reiniciar');
});

test('Fase 1b: un ciclo del relé vacía un atraso grande por lotes (1.200 eventos)', { skip }, async () => {
  const store = new PgCanonicalStore(db);
  const { app } = world();
  const bus = new InMemoryBus(); bus.retain = 5000;
  const c = attachCanonical(app, store, new InMemoryPublisher(bus));
  for (let i = 0; i < 1200; i++) app.events.emit(T, 'player.login', { origin: `drain-${i}`, customer_id: `d${i % 7}` });
  await c.flush();
  const r = await c.relay([T]);
  assert.equal(r.published, 1200, 'tres lotes de 500 en un solo ciclo');
  assert.equal((await store.status(T)).pending, 0);
});
