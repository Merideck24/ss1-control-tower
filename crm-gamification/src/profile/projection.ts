import type { Channel, EventEnvelope, KycStatus, Purpose, RgStatus } from '../domain/events.ts';

/** Campo crítico con procedencia: fuente, versión y vigencia (CRM-01). */
export type Tracked<T> = { value: T; source: string; occurred_at: string; event_id: string; version: number };

export type ConsentKey = `${Purpose}:${Channel}`;

export type PlayerProfile = {
  tenant_id: string;
  brand_id: string;
  player_id: string;
  email_masked?: Tracked<string>;
  country?: Tracked<string>;
  locale?: Tracked<string>;
  timezone?: Tracked<string>;
  kyc?: Tracked<KycStatus>;
  rg?: Tracked<RgStatus>;
  /** Último nivel de riesgo detectado por el monitor (I2); no es el estado oficial de JR. */
  risk?: Tracked<'medium' | 'high'>;
  consents: Partial<Record<ConsentKey, Tracked<boolean>>>;
  stats: { deposits_minor: number; deposit_count: number; withdrawals_minor: number; bets_count: number; stake_minor: number; win_minor: number; currency?: string; first_deposit_at?: string; last_deposit_at?: string; last_bet_at?: string };
  acquisition?: { campaign_id: string; channel?: string };
  rewards: { grant_id: string; reward_type: string; amount_minor: number; currency: string; expires_at: string; granted_at: string }[];
  timeline: { event_id: string; event_type: string; occurred_at: string; source: string }[];
  registered_at?: string;
  /** Control Tower 360° (agregado): último acceso, preferencias, límites (solo informativos) y soporte */
  last_login?: { at: string; channel: string };
  preferences?: Tracked<Record<string, string | boolean>>;
  limits?: Record<string, { period: string; amount_minor?: number; currency?: string; minutes?: number; status: string; at: string; source: string }>;
  support?: { open: string[]; created: number; resolved: number; last_at?: string; satisfaction: number[] };
};

export function emptyProfile(tenant_id: string, brand_id: string, player_id: string): PlayerProfile {
  return { tenant_id, brand_id, player_id, consents: {}, stats: { deposits_minor: 0, deposit_count: 0, withdrawals_minor: 0, bets_count: 0, stake_minor: 0, win_minor: 0 }, rewards: [], timeline: [] };
}

/** Last-writer-wins by occurred_at — tolerates out-of-order delivery. */
function track<T>(current: Tracked<T> | undefined, value: T, e: EventEnvelope): Tracked<T> | undefined {
  if (current && Date.parse(current.occurred_at) > Date.parse(e.occurred_at)) return current;
  return { value, source: e.source, occurred_at: e.occurred_at, event_id: e.event_id, version: (current?.version ?? 0) + 1 };
}

/** Pure reducer: applies one (already deduplicated) event to the projection. */
export function applyEvent(p: PlayerProfile, e: EventEnvelope): PlayerProfile {
  // copia superficial: los campos Tracked se reemplazan, nunca se mutan
  const next: PlayerProfile = { ...p, consents: { ...p.consents }, stats: { ...p.stats }, rewards: [...p.rewards], timeline: [...p.timeline] };
  const item = { event_id: e.event_id, event_type: e.event_type, occurred_at: e.occurred_at, source: e.source };
  const cmp = (a: PlayerProfile['timeline'][number], b: PlayerProfile['timeline'][number]) => a.occurred_at.localeCompare(b.occurred_at) || a.event_id.localeCompare(b.event_id);
  let i = next.timeline.length;
  while (i > 0 && cmp(next.timeline[i - 1], item) > 0) i--; // casi siempre llega en orden: O(1)
  next.timeline.splice(i, 0, item);
  switch (e.event_type) {
    case 'player.registered': {
      const pl = (e as EventEnvelope<'player.registered'>).payload;
      next.email_masked = track(next.email_masked, pl.email_masked, e);
      next.country = track(next.country, pl.country, e);
      next.locale = track(next.locale, pl.locale, e);
      next.timezone = track(next.timezone, pl.timezone, e);
      next.registered_at ??= e.occurred_at;
      if (pl.acquisition) next.acquisition ??= pl.acquisition;
      next.kyc ??= { value: 'pending', source: e.source, occurred_at: e.occurred_at, event_id: e.event_id, version: 1 };
      break;
    }
    case 'player.verified':
      next.kyc = track(next.kyc, (e as EventEnvelope<'player.verified'>).payload.kyc_status, e);
      break;
    case 'consent.changed': {
      const pl = (e as EventEnvelope<'consent.changed'>).payload;
      const k: ConsentKey = `${pl.purpose}:${pl.channel}`;
      next.consents[k] = track(next.consents[k], pl.granted, e);
      break;
    }
    case 'rg.status_changed':
      next.rg = track(next.rg, (e as EventEnvelope<'rg.status_changed'>).payload.status, e);
      break;
    case 'deposit.settled': {
      const pl = (e as EventEnvelope<'deposit.settled'>).payload;
      next.stats.deposits_minor += pl.amount_minor;
      next.stats.deposit_count += 1;
      next.stats.currency ??= pl.currency;
      if (!next.stats.first_deposit_at || e.occurred_at < next.stats.first_deposit_at) next.stats.first_deposit_at = e.occurred_at;
      if (!next.stats.last_deposit_at || e.occurred_at > next.stats.last_deposit_at) next.stats.last_deposit_at = e.occurred_at;
      break;
    }
    case 'deposit.reversed': {
      const pl = (e as EventEnvelope<'deposit.reversed'>).payload;
      next.stats.deposits_minor -= pl.amount_minor;
      next.stats.deposit_count = Math.max(0, next.stats.deposit_count - 1);
      break;
    }
    case 'withdrawal.settled':
      next.stats.withdrawals_minor += (e as EventEnvelope<'withdrawal.settled'>).payload.amount_minor;
      break;
    case 'bet.settled': {
      const pl = (e as EventEnvelope<'bet.settled'>).payload;
      // del admin de SS1 llegan movimientos sueltos: premio (stake 0) y reversión (stake negativo) no son apuestas nuevas
      if (pl.stake.amount_minor > 0) next.stats.bets_count += 1;
      next.stats.stake_minor += pl.stake.amount_minor;
      next.stats.win_minor += pl.win?.amount_minor ?? 0;
      if (!next.stats.last_bet_at || e.occurred_at > next.stats.last_bet_at) next.stats.last_bet_at = e.occurred_at;
      break;
    }
    case 'reward.granted': {
      const pl = (e as EventEnvelope<'reward.granted'>).payload;
      if (!next.rewards.some((r) => r.grant_id === pl.grant_id)) {
        next.rewards.push({ grant_id: pl.grant_id, reward_type: pl.reward_type, amount_minor: pl.value.amount_minor, currency: pl.value.currency, expires_at: pl.expires_at, granted_at: e.occurred_at });
      }
      break;
    }
    case 'loyalty.threshold_crossed':
    case 'loyalty.level_up':
      break;
    case 'rg.risk_signal':
      next.risk = track(next.risk, (e as EventEnvelope<'rg.risk_signal'>).payload.level, e);
      break;
    case 'player.login': {
      const pl = (e as EventEnvelope<'player.login'>).payload;
      if (!next.last_login || next.last_login.at < e.occurred_at) next.last_login = { at: e.occurred_at, channel: pl.channel };
      break;
    }
    case 'player.preference.updated':
      next.preferences = track(next.preferences, { ...(next.preferences?.value ?? {}), ...(e as EventEnvelope<'player.preference.updated'>).payload.preferences }, e);
      break;
    case 'player.limit.updated': {
      const pl = (e as EventEnvelope<'player.limit.updated'>).payload;
      next.limits = { ...(next.limits ?? {}), [`${pl.limit_type}:${pl.period}`]: { period: pl.period, amount_minor: pl.amount_minor, currency: pl.currency, minutes: pl.minutes, status: pl.status, at: e.occurred_at, source: e.source } };
      break;
    }
    case 'support.ticket.created': {
      const s = next.support ?? { open: [], created: 0, resolved: 0, satisfaction: [] };
      const id = (e as EventEnvelope<'support.ticket.created'>).payload.ticket_id;
      next.support = { ...s, open: s.open.includes(id) ? s.open : [...s.open, id], created: s.created + 1, last_at: e.occurred_at };
      break;
    }
    case 'support.ticket.resolved': {
      const s = next.support ?? { open: [], created: 0, resolved: 0, satisfaction: [] };
      const pl = (e as EventEnvelope<'support.ticket.resolved'>).payload;
      next.support = { ...s, open: s.open.filter((x) => x !== pl.ticket_id), resolved: s.resolved + 1, last_at: e.occurred_at, satisfaction: pl.satisfaction ? [...s.satisfaction, pl.satisfaction] : s.satisfaction };
      break;
    }
  }
  return next;
}

/** Vista para soporte: contacto enmascarado y procedencia de campos críticos. */
export function profileView(p: PlayerProfile) {
  const field = <T,>(t?: Tracked<T>) => (t ? { value: t.value, source: t.source, as_of: t.occurred_at, version: t.version } : { value: null, source: null, as_of: null, version: 0 });
  return {
    player_id: p.player_id,
    brand_id: p.brand_id,
    contact: { email: field(p.email_masked) },
    kyc: field(p.kyc),
    rg: field(p.rg),
    risk: field(p.risk),
    country: field(p.country),
    timezone: field(p.timezone),
    consents: Object.fromEntries(Object.entries(p.consents).map(([k, v]) => [k, field(v)])),
    stats: p.stats,
    rewards: p.rewards,
    timeline: p.timeline,
  };
}
