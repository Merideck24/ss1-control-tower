// Business Intelligence: totales, reversos, corte por zona horaria, semanas ISO, rankings explicables y conciliación.
// Fixture SINTÉTICO (test/fixtures/bi/financial_transactions_sintetico.csv).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setup, onboard, ev, T } from './helpers.ts';
import { route } from '../src/api/router.ts';
import { periodKey, rankings } from '../src/analytics/bi.ts';

const H = { 'x-tenant-id': T, 'x-roles': 'tenant_admin', 'x-actor': 'bi@ss1' };
const call = (app: ReturnType<typeof setup>['app'], method: string, path: string, q = '', body: Record<string, unknown> = {}) => route(app, { method, path, query: new URLSearchParams(q), headers: H, body });

test('BI: período con depósitos, reversos, retiros, GGR, RTP, bonos y NGR; corte a medianoche de Bogotá', async () => {
  const { app, clock } = setup('2026-11-15T15:00:00Z');
  onboard(app, clock, 'b1');
  const at = (iso: string) => iso;
  // 2026-11-15T04:30Z = 23:30 del 14 en Bogotá → cuenta el 14
  app.ingestor.ingest(ev(T, 'b1', 'deposit.settled', { deposit_id: 'd1', amount_minor: 3_000_000, currency: 'COP' }, at('2026-11-15T04:30:00Z')));
  app.ingestor.ingest(ev(T, 'b1', 'deposit.reversed', { deposit_id: 'd1', amount_minor: 500_000, currency: 'COP' }, at('2026-11-15T04:40:00Z')));
  app.ingestor.ingest(ev(T, 'b1', 'withdrawal.settled', { withdrawal_id: 'w1', amount_minor: 1_000_000, currency: 'COP' }, at('2026-11-15T14:00:00Z')));
  app.ingestor.ingest(ev(T, 'b1', 'bet.settled', { bet_id: 'x1', stake: { amount_minor: 200_000, currency: 'COP' }, win: { amount_minor: 50_000, currency: 'COP' }, product: 'casino', game_id: 'g_a', provider_id: 'p_a', category: 'slots' }, at('2026-11-15T14:10:00Z')));
  const r = await call(app, 'GET', '/bi/report', 'granularity=day&days=3&to=2026-11-15');
  const rows = (r.body as { rows: Record<string, number | string | null>[] }).rows;
  const d14 = rows.find((x) => x.period === '2026-11-14')!, d15 = rows.find((x) => x.period === '2026-11-15')!;
  assert.deepEqual([d14.deposits, d15.withdrawals], [2_500_000, 1_000_000], 'reverso descontado; corte local');
  assert.deepEqual([d15.turnover, d15.wins, d15.ggr, d15.rtp], [200_000, 50_000, 150_000, 0.25]);
  assert.equal(d15.ngr, 150_000 - Number(d15.bonus_cost) - Math.round(150_000 * app.performance.financeDefinition(T).gaming_tax_rate));
  assert.equal((await call(app, 'GET', '/bi/report', 'granularity=year')).status, 422);
  const csv = await call(app, 'GET', '/bi/report', 'granularity=day&days=3&to=2026-11-15&format=csv');
  assert.match(String(csv.body), /^period,currency,deposits/);
  assert.equal(periodKey(Date.parse('2026-01-01T15:00:00Z'), 'week'), '2026-W01');
  assert.equal(periodKey(Date.parse('2026-12-31T15:00:00Z'), 'week'), '2026-W53');
  assert.equal((await call(app, 'GET', '/bi/kpis')).status, 200);
});

test('BI: rankings con mínimo de muestra, atípicos, potencial y emergentes', () => {
  const day = 86_400_000, to = Date.parse('2026-11-30T23:00:00Z'), from = to - 30 * day;
  const facts: any[] = [];
  const mk = (id: string, bets: { at: number; game: string; stake: number; win?: number }[]) => facts.push({ tenant_id: T, player_id: id, registered_at: from - 90 * day, campaign_id: 'x', channel: 'x', deposits: new Map(), reversed: new Map(), withdrawals: [], bonuses: [], instruments: [], activity: [], bets: bets.map((b) => ({ at: b.at, stake: b.stake, win: b.win ?? 0, game_id: b.game })) });
  // juego A: grande y estable (40 jugadores en ambos períodos); juego B: pequeño, crece y retiene; juego C: un solo jugador domina
  for (let i = 0; i < 40; i++) mk(`a${i}`, [...Array(6)].map((_, k) => ({ at: from - 10 * day + k, game: 'A', stake: 1000 })).concat([...Array(6)].map((_, k) => ({ at: from + 5 * day + k, game: 'A', stake: 1000 }))));
  for (let i = 0; i < 50; i++) mk(`b${i}`, (i < 22 ? [...Array(10)].map((_, k) => ({ at: from - 5 * day + k, game: 'B', stake: 500 })) : []).concat([...Array(10)].map((_, k) => ({ at: from + 3 * day + k, game: 'B', stake: 500 }))));
  for (let i = 0; i < 25; i++) mk(`c${i}`, [...Array(9)].map((_, k) => ({ at: from - 3 * day + k, game: 'C', stake: i === 0 ? 1_000_000 : 10 })).concat([...Array(9)].map((_, k) => ({ at: from + 4 * day + k, game: 'C', stake: i === 0 ? 1_000_000 : 10 }))));
  mk('solo', [{ at: from + day, game: 'D', stake: 10 }]);
  const r = rankings(facts, { dimension: 'game', from, to });
  const g = Object.fromEntries(r.rows.map((x) => [x.key, x]));
  assert.ok(g.C.atypical && g.C.tags.includes('atípico'), 'un jugador domina el GGR');
  assert.ok(g.D.tags.includes('muestra insuficiente'));
  assert.ok(g.B.tags.includes('emergente'), `crece ${g.B.growth_pct}`);
  assert.equal(g.A.retention_pct, 1);
  assert.ok(!g.A.tags.includes('emergente'));
});

test('BI: conciliación con Financial Transactions (fixture sintético): diferencias, filas rechazadas y auditoría', async () => {
  const { app, clock } = setup('2026-11-15T15:00:00Z');
  onboard(app, clock, 'c1');
  app.ingestor.ingest(ev(T, 'c1', 'deposit.settled', { deposit_id: 'd1', amount_minor: 3_000_000, currency: 'COP' }, '2026-11-15T04:30:00Z'));
  app.ingestor.ingest(ev(T, 'c1', 'deposit.reversed', { deposit_id: 'd1', amount_minor: 500_000, currency: 'COP' }, '2026-11-15T04:40:00Z'));
  app.ingestor.ingest(ev(T, 'c1', 'withdrawal.settled', { withdrawal_id: 'w1', amount_minor: 1_000_000, currency: 'COP' }, '2026-11-15T14:00:00Z'));
  const csv = readFileSync(new URL('./fixtures/bi/financial_transactions_sintetico.csv', import.meta.url), 'utf8');
  const r = (await call(app, 'POST', '/bi/reconcile', '', { csv, from: '2026-11-14', to: '2026-11-15' })).body as any;
  assert.equal(r.rejected_rows.length, 1, 'la fila con fecha inválida se rechaza');
  assert.equal(r.ok, false);
  assert.deepEqual(r.rows.filter((x: any) => !x.ok).map((x: any) => [x.date, x.type, x.diff]), [['2026-11-15', 'deposit', -999]], 'el depósito que SS1 tiene y el CRM no');
  assert.ok(app.audit.list(T).some((a) => a.action === 'bi.reconciled'));
  assert.equal((await call(app, 'POST', '/bi/reconcile', '', { csv: 'x,y\n1,2', from: '2026-11-14', to: '2026-11-15' })).status, 422);
});
