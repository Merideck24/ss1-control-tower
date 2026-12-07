/**
 * Business Intelligence · reportes por período, rankings explicables y conciliación.
 *
 * Fuente hoy: los eventos que recibe el CRM (depósitos, retiros, apuestas liquidadas con juego, proveedor y categoría,
 * bonos confirmados). Los reportes del back office de SS1 (All Data, Games Report, Players Report, Financial
 * Transactions) entran por `reconcile` cuando SS1 habilite el acceso de solo lectura; mientras tanto se prueban con
 * fixtures sintéticos. Ningún KPI financiero se publica como conciliado si la conciliación no pasó.
 *
 * Zona horaria y corte: los períodos se cierran a medianoche de America/Bogota; un evento que llega después del corte
 * cae en su fecha de ocurrencia y el período se marca «recalculado» (no se esconde).
 */
import type { PlayerFacts } from './performance.ts';

export const BI_TZ = 'America/Bogota';
export type BiKpi = { key: string; label: string; formula: string; source: string; granularity: string; currency: string; timezone: string; cutoff: string; owner: string; status: 'propuesta' | 'aprobada' };
const K = (key: string, label: string, formula: string, source: string, owner = 'Finanzas SS1'): BiKpi => ({ key, label, formula, source, granularity: 'día, semana ISO, mes calendario', currency: 'moneda de la marca (sin conversión; varias monedas se reportan por separado)', timezone: BI_TZ, cutoff: 'medianoche local; eventos tardíos recalculan su período', owner, status: 'propuesta' });
/** Catálogo de KPI. Estado «propuesta» hasta que Finanzas de SS1 apruebe cada definición. */
export const BI_KPIS: BiKpi[] = [
  K('deposits', 'Depósitos', 'Σ deposit.settled − Σ deposit.reversed del período', 'eventos deposit.settled / deposit.reversed · Financial Transactions'),
  K('withdrawals', 'Retiros', 'Σ withdrawal.settled', 'eventos withdrawal.settled · Financial Transactions'),
  K('net_deposits', 'Depósitos netos', 'depósitos − retiros', 'derivado'),
  K('turnover', 'Apostado (turnover)', 'Σ stake de bet.settled (reversos con signo negativo)', 'eventos bet.settled · Games Report'),
  K('wins', 'Premios pagados', 'Σ win de bet.settled', 'eventos bet.settled · Games Report'),
  K('ggr', 'GGR', 'apostado − premios', 'derivado · All Data'),
  K('rtp', 'RTP', 'premios ÷ apostado', 'derivado · Games Report'),
  K('bonus_cost', 'Costo de bonos', 'Σ reward.granted confirmados', 'eventos reward.granted · Bonus Campaigns'),
  K('ngr', 'NGR', 'GGR − costo de bonos − impuesto sobre GGR positivo (tasa de la definición financiera)', 'derivado · All Data'),
  K('active_players', 'Jugadores activos', 'jugadores con al menos una apuesta o depósito en el período', 'eventos · Players Report', 'CRM SS1'),
  K('ftd', 'Primeros depósitos (FTD)', 'jugadores cuyo primer depósito cae en el período', 'eventos · Players Report', 'CRM SS1'),
  K('registrations', 'Registros', 'player.registered del período', 'eventos · Players Report', 'CRM SS1'),
];

const DAYF = new Intl.DateTimeFormat('en-CA', { timeZone: BI_TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
export const localDay = (t: number) => DAYF.format(new Date(t));
/** Clave del período: día (AAAA-MM-DD), semana ISO (AAAA-Www) o mes (AAAA-MM), en hora de Bogotá. */
export function periodKey(t: number, g: 'day' | 'week' | 'month') {
  const d = localDay(t);
  if (g === 'day') return d;
  if (g === 'month') return d.slice(0, 7);
  const [y, m, dd] = d.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, dd)); const dow = (dt.getUTCDay() + 6) % 7; dt.setUTCDate(dt.getUTCDate() - dow + 3);
  const y1 = dt.getUTCFullYear(); const jan4 = new Date(Date.UTC(y1, 0, 4)); const wk = 1 + Math.round(((dt.getTime() - jan4.getTime()) / 86_400_000 - 3 + ((jan4.getUTCDay() + 6) % 7)) / 7);
  return `${y1}-W${String(wk).padStart(2, '0')}`;
}

export type PeriodRow = { period: string; currency: string; deposits: number; withdrawals: number; net_deposits: number; turnover: number; wins: number; ggr: number; rtp: number | null; bonus_cost: number; ngr: number; active_players: number; ftd: number; registrations: number };

export function periodReport(facts: readonly PlayerFacts[], o: { granularity: 'day' | 'week' | 'month'; from: number; to: number; brand?: string; taxRate: number }): PeriodRow[] {
  const rows = new Map<string, PeriodRow & { _act: Set<string> }>();
  const row = (t: number, cur: string) => { const k = `${periodKey(t, o.granularity)}|${cur}`; let r = rows.get(k); if (!r) rows.set(k, (r = { period: periodKey(t, o.granularity), currency: cur, deposits: 0, withdrawals: 0, net_deposits: 0, turnover: 0, wins: 0, ggr: 0, rtp: null, bonus_cost: 0, ngr: 0, active_players: 0, ftd: 0, registrations: 0, _act: new Set() })); return r; };
  const inRange = (t: number) => t >= o.from && t <= o.to;
  for (const f of facts) {
    if (o.brand && f.brand_id !== o.brand) continue;
    const cur = f.currency ?? 'COP';
    if (inRange(f.registered_at)) row(f.registered_at, cur).registrations++;
    if (f.ftd_at && inRange(f.ftd_at)) row(f.ftd_at, cur).ftd++;
    for (const d of f.deposits.values()) if (inRange(d.at)) { const r = row(d.at, cur); r.deposits += d.amount; r._act.add(f.player_id); }
    for (const d of f.reversed.values()) if (inRange(d.at)) row(d.at, cur).deposits -= d.amount;
    for (const w of f.withdrawals) if (inRange(w.at)) row(w.at, cur).withdrawals += w.amount;
    for (const b of f.bets) if (inRange(b.at)) { const r = row(b.at, cur); r.turnover += b.stake; r.wins += b.win; r._act.add(f.player_id); }
    for (const b of f.bonuses) if (inRange(b.at)) row(b.at, cur).bonus_cost += b.amount;
  }
  return [...rows.values()].map(({ _act, ...r }) => {
    const ggr = r.turnover - r.wins;
    return { ...r, net_deposits: r.deposits - r.withdrawals, ggr, rtp: r.turnover > 0 ? +(r.wins / r.turnover).toFixed(4) : null, ngr: ggr - r.bonus_cost - Math.round(Math.max(0, ggr) * o.taxRate), active_players: _act.size };
  }).sort((a, b) => a.period.localeCompare(b.period) || a.currency.localeCompare(b.currency));
}

export type RankDim = 'game' | 'category' | 'provider' | 'site';
export const RANKING_RULES = {
  min_players: 20, min_bets: 200,
  normalization: 'Por jugador (GGR por jugador y apuestas por jugador) para comparar juegos de distinto tamaño.',
  exclusions: 'Juegos sin game_id, apuestas en cero (premios), períodos con menos del mínimo de jugadores o apuestas.',
  atypical: 'Si un solo jugador aporta más del 50 % del GGR del período, el elemento se marca «atípico» y no entra en «potencial» ni «emergente».',
  acquisition: 'Adquisición: % de sus jugadores cuya primera apuesta en el sitio fue en este elemento.',
  retention: 'Retención: % de sus jugadores del período anterior que volvieron a jugarlo en este período.',
  growth: 'Crecimiento: variación de jugadores contra el período anterior de igual duración.',
  hidden_potential: 'Potencial poco visible: retención en el cuartil superior y participación de jugadores por debajo de la mediana.',
  emerging: 'Emergente: crecimiento de jugadores > 50 % con el mínimo de muestra en ambos períodos.',
};

export type RankRow = { key: string; players: number; bets: number; turnover: number; ggr: number; ggr_per_player: number; rtp: number | null; acquisition_pct: number; retention_pct: number | null; growth_pct: number | null; share_players: number; atypical: boolean; enough_sample: boolean; tags: string[] };

export function rankings(facts: readonly PlayerFacts[], o: { dimension: RankDim; from: number; to: number; brand?: string }): { rows: RankRow[]; rules: typeof RANKING_RULES; total_players: number } {
  const len = o.to - o.from; const prevFrom = o.from - len;
  const keyOf = (f: PlayerFacts, b: PlayerFacts['bets'][number]) => o.dimension === 'game' ? b.game_id : o.dimension === 'category' ? b.category : o.dimension === 'provider' ? b.provider_id : f.brand_id;
  type Acc = { players: Set<string>; prev: Set<string>; bets: number; turnover: number; wins: number; byPlayer: Map<string, number>; firsts: number };
  const acc = new Map<string, Acc>(); const all = new Set<string>();
  const get = (k: string) => { let a = acc.get(k); if (!a) acc.set(k, (a = { players: new Set(), prev: new Set(), bets: 0, turnover: 0, wins: 0, byPlayer: new Map(), firsts: 0 })); return a; };
  for (const f of facts) {
    if (o.brand && f.brand_id !== o.brand) continue;
    const sorted = [...f.bets].sort((a, b) => a.at - b.at);
    const first = sorted.find((b) => b.stake > 0);
    for (const b of sorted) {
      const k = keyOf(f, b); if (!k || b.stake === 0) continue;
      if (b.at >= prevFrom && b.at < o.from) get(k).prev.add(f.player_id);
      if (b.at < o.from || b.at > o.to) continue;
      const a = get(k); a.players.add(f.player_id); all.add(f.player_id); a.bets++; a.turnover += b.stake; a.wins += b.win;
      a.byPlayer.set(f.player_id, (a.byPlayer.get(f.player_id) ?? 0) + b.stake - b.win);
    }
    if (first && first.at >= o.from && first.at <= o.to) { const k = keyOf(f, first); if (k) get(k).firsts++; }
  }
  const rows: RankRow[] = [...acc].filter(([, a]) => a.players.size > 0).map(([key, a]) => {
    const ggr = a.turnover - a.wins; const top = Math.max(0, ...a.byPlayer.values());
    const back = [...a.prev].filter((p) => a.players.has(p)).length;
    return { key, players: a.players.size, bets: a.bets, turnover: a.turnover, ggr, ggr_per_player: Math.round(ggr / a.players.size), rtp: a.turnover ? +(a.wins / a.turnover).toFixed(4) : null,
      acquisition_pct: +(a.firsts / a.players.size).toFixed(3), retention_pct: a.prev.size ? +(back / a.prev.size).toFixed(3) : null,
      growth_pct: a.prev.size ? +((a.players.size - a.prev.size) / a.prev.size).toFixed(3) : null, share_players: all.size ? +(a.players.size / all.size).toFixed(3) : 0,
      atypical: ggr > 0 && top / ggr > 0.5, enough_sample: a.players.size >= RANKING_RULES.min_players && a.bets >= RANKING_RULES.min_bets && a.prev.size >= RANKING_RULES.min_players, tags: [] };
  });
  const ok = rows.filter((r) => r.enough_sample && !r.atypical);
  const q = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : 0; };
  const retQ3 = q(ok.map((r) => r.retention_pct ?? 0), 0.75), shareMed = q(ok.map((r) => r.share_players), 0.5);
  for (const r of ok) {
    if ((r.retention_pct ?? 0) >= retQ3 && r.share_players < shareMed) r.tags.push('potencial');
    if ((r.growth_pct ?? 0) > 0.5) r.tags.push('emergente');
  }
  for (const r of rows) if (!r.enough_sample) r.tags.push('muestra insuficiente'); else if (r.atypical) r.tags.push('atípico');
  rows.sort((a, b) => b.ggr - a.ggr || a.key.localeCompare(b.key));
  return { rows, rules: RANKING_RULES, total_players: all.size };
}

/** Fila de Financial Transactions de SS1 (contrato propuesto; columnas a confirmar con SS1). */
export type ExternalTx = { date: string; type: 'deposit' | 'withdrawal' | 'deposit_reversal'; amount_minor: number; currency: string };
export type ReconRow = { date: string; type: string; currency: string; crm: number; external: number; diff: number; ok: boolean };

/** Conciliación por día, tipo y moneda entre lo que el CRM recibió y el reporte financiero externo. Tolerancia: 0. */
export function reconcile(facts: readonly PlayerFacts[], ext: ExternalTx[], o: { from: string; to: string; brand?: string }): { rows: ReconRow[]; ok: boolean; checked: number; mismatches: number } {
  const crm = new Map<string, number>(); const exm = new Map<string, number>();
  const add = (m: Map<string, number>, k: string, v: number) => m.set(k, (m.get(k) ?? 0) + v);
  const within = (d: string) => d >= o.from && d <= o.to;
  for (const f of facts) {
    if (o.brand && f.brand_id !== o.brand) continue;
    const cur = f.currency ?? 'COP';
    for (const d of f.deposits.values()) { const day = localDay(d.at); if (within(day)) add(crm, `${day}|deposit|${cur}`, d.amount); }
    for (const d of f.reversed.values()) { const day = localDay(d.at); if (within(day)) add(crm, `${day}|deposit_reversal|${cur}`, d.amount); }
    for (const w of f.withdrawals) { const day = localDay(w.at); if (within(day)) add(crm, `${day}|withdrawal|${cur}`, w.amount); }
  }
  for (const x of ext) if (within(x.date)) add(exm, `${x.date}|${x.type}|${x.currency}`, x.amount_minor);
  const keys = [...new Set([...crm.keys(), ...exm.keys()])].sort();
  const rows = keys.map((k) => { const [date, type, currency] = k.split('|'); const a = crm.get(k) ?? 0, b = exm.get(k) ?? 0; return { date, type, currency, crm: a, external: b, diff: a - b, ok: a === b }; });
  return { rows, ok: rows.every((r) => r.ok), checked: rows.length, mismatches: rows.filter((r) => !r.ok).length };
}

/** Lee un CSV de Financial Transactions (date,type,amount_minor,currency). Rechaza filas inválidas con su número. */
export function parseFinancialCsv(csv: string): { rows: ExternalTx[]; errors: string[] } {
  const lines = csv.trim().split(/\r?\n/); const head = lines.shift()?.split(',').map((s) => s.trim()) ?? [];
  const need = ['date', 'type', 'amount_minor', 'currency']; const miss = need.filter((n) => !head.includes(n));
  if (miss.length) return { rows: [], errors: [`Faltan columnas: ${miss.join(', ')}`] };
  const rows: ExternalTx[] = []; const errors: string[] = [];
  lines.forEach((l, i) => {
    const c = l.split(',').map((s) => s.trim()); const v = Object.fromEntries(head.map((h, j) => [h, c[j]]));
    const amt = Number(v.amount_minor);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v.date ?? '') || !['deposit', 'withdrawal', 'deposit_reversal'].includes(v.type) || !Number.isInteger(amt) || amt < 0 || !/^[A-Z]{3}$/.test(v.currency ?? '')) { errors.push(`fila ${i + 2}: inválida`); return; }
    rows.push({ date: v.date, type: v.type as ExternalTx['type'], amount_minor: amt, currency: v.currency });
  });
  return { rows, errors };
}
