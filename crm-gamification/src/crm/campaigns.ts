/**
 * Campaña guiada: objetivo → audiencia → canal → mensaje → calendario → medición.
 * Es un borrador reanudable (se guarda incompleto y conserva el paso); la vista previa estima la audiencia y explica
 * quién queda fuera y por qué (juego responsable, consentimiento, tickets, topes) sin efectos; al construir se crea
 * un recorrido de MARKETING en borrador (condición de audiencia → [espera] → mensaje → salida, con grupo de control),
 * que se activa solo por el flujo de aprobación existente. Construir dos veces no crea dos recorridos.
 */
import type { AuditLog } from '../audit/audit.ts';
import { CHANNELS, EVENT_TYPES, NON_PLAYER_EVENTS, type Channel, type EventType } from '../domain/events.ts';
import type { JourneyDefinition, JourneyNode } from '../journeys/model.ts';
import type { RuleNode } from '../segments/segmentEngine.ts';
import { uuid, type Clock } from '../shared/util.ts';
import { FieldErrors } from './followups.ts';

export const OBJECTIVES = {
  reactivation: 'Reactivar jugadores inactivos',
  retention: 'Retener jugadores activos',
  onboarding: 'Completar la incorporación',
  loyalty: 'Reconocer la lealtad',
  visibility: 'Dar visibilidad a un juego o producto',
} as const;
export type Objective = keyof typeof OBJECTIVES;
export const STEPS = ['objective', 'audience', 'channel', 'message', 'schedule', 'measure', 'preview'] as const;

export type Campaign = {
  id: string; tenant_id: string; request_id?: string; name: string; objective?: Objective; step: (typeof STEPS)[number];
  audience?: { rules: RuleNode; label?: string; origin?: string };
  channel?: Channel; template?: string;
  schedule?: { trigger_event: EventType; delay_hours: number };
  measure?: { event: EventType; horizon_days: number; control_group_pct: number };
  context?: Record<string, string>;
  status: 'draft' | 'built'; journey_id?: string;
  created_by: string; created_at: string; updated_at: string;
};

/** Campos calculados sobre toda la población: valen para segmentos, no dentro de un recorrido. */
const DERIVED = /^(rfm\.|pred\.|persona$|nba\.|abuse\.)/;
const fieldsOf = (n: RuleNode): string[] => 'and' in n ? n.and.flatMap(fieldsOf) : 'or' in n ? n.or.flatMap(fieldsOf) : 'not' in n ? fieldsOf(n.not) : 'field' in n ? [n.field] : [];

export const REASON_LABEL: Record<string, string> = {
  kyc_not_verified: 'KYC sin verificar (no se otorgan incentivos)',
  incentives_not_allowed_in_market: 'Incentivos no permitidos en este mercado',
  service_channel_opt_out: 'Pidió no recibir mensajes de servicio por este canal',
  vulnerability_signal: 'Señal de vulnerabilidad (se protege al jugador)',
  rg_restricted: 'Restricción de juego responsable (autoexclusión, pausa o límite)',
  rg_status_missing: 'Sin estado de juego responsable (se excluye por seguridad)',
  rg_feed_stale: 'Estado de juego responsable desactualizado',
  rg_risk_case_open: 'Caso de riesgo abierto',
  no_marketing_consent: 'Sin consentimiento de marketing para el canal',
  marketing_consent_revoked: 'Consentimiento de marketing retirado',
  open_support_ticket: 'Ticket de soporte abierto',
  player_notifications_off: 'El jugador desactivó los avisos',
  channel_disabled: 'Canal no habilitado en el mercado',
  frequency_cap: 'Tope diario de mensajes alcanzado',
  frequency_cap_channel: 'Tope diario del canal alcanzado',
  frequency_cap_week: 'Tope semanal alcanzado',
  no_policy_for_market: 'Mercado sin política aprobada',
};
export const reasonKey = (r: string) => r.split(':')[0];

export class CampaignService {
  #d: { clock: Clock; audit: AuditLog };
  #items = new Map<string, Campaign>();
  #req = new Map<string, string>();
  onChange?: (c: Campaign) => void;
  constructor(d: { clock: Clock; audit: AuditLog }) { this.#d = d; }

  /** Errores por campo. `complete` exige el brief entero (para construir); si no, valida solo lo presente. */
  static validate(x: Partial<Campaign>, complete: boolean, templates: { key: string; purpose: string }[]): Record<string, string> {
    const f: Record<string, string> = {};
    const need = (k: keyof Campaign) => complete || x[k] !== undefined;
    if (typeof x.name !== 'string' || x.name.trim().length < 3) f.name = 'Ponle un nombre de al menos 3 caracteres (p. ej. «Reactivar verificados de noviembre»).';
    if (need('objective') && !(String(x.objective) in OBJECTIVES)) f.objective = `Elige un objetivo: ${Object.values(OBJECTIVES).join(', ')}.`;
    if (need('audience')) {
      if (!x.audience?.rules || typeof x.audience.rules !== 'object') f.audience = 'Define al menos una regla de audiencia (p. ej. KYC = verificado).';
      else { const bad = fieldsOf(x.audience.rules).filter((k) => DERIVED.test(k)); if (bad.length) f.audience = `«${bad.join('», «')}» se calcula sobre toda la población y no se puede usar dentro de un recorrido: usa un campo del perfil o crea el segmento aparte.`; }
    }
    if (need('channel') && !CHANNELS.includes(x.channel as Channel)) f.channel = `Canal válido: ${CHANNELS.join(', ')}.`;
    if (need('template')) {
      const t = templates.find((y) => y.key === x.template);
      if (!t) f.template = 'Elige una plantilla existente.';
      else if (t.purpose !== 'marketing') f.template = 'La plantilla es de servicio: una campaña usa una plantilla de marketing.';
    }
    if (need('schedule')) {
      const s = x.schedule;
      if (!s || !EVENT_TYPES.includes(s.trigger_event) || NON_PLAYER_EVENTS.includes(s.trigger_event)) f.schedule = 'Elige el evento que hace entrar al jugador (p. ej. inicio de sesión).';
      else if (!(Number.isFinite(s.delay_hours) && s.delay_hours >= 0 && s.delay_hours <= 720)) f.schedule = 'La espera antes del envío va de 0 a 720 horas.';
    }
    if (need('measure')) {
      const m = x.measure;
      if (!m || !EVENT_TYPES.includes(m.event)) f.measure = 'Elige el evento que mide el resultado (p. ej. depósito acreditado).';
      else if (!(m.horizon_days >= 1 && m.horizon_days <= 90)) f.measure = 'El horizonte de medición va de 1 a 90 días.';
      else if (!(m.control_group_pct >= 5 && m.control_group_pct <= 50)) f.measure = 'El grupo de control va de 5 % a 50 % (sin él no se puede medir el efecto).';
    }
    return f;
  }

  save(actor: { id: string; tenant_id: string }, x: Partial<Campaign>, templates: { key: string; purpose: string }[]): Campaign {
    if (x.request_id && !x.id) { const prev = this.#req.get(`${actor.tenant_id}::${x.request_id}`); if (prev) return this.#items.get(`${actor.tenant_id}::${prev}`)!; }
    const prev = x.id ? this.#items.get(`${actor.tenant_id}::${x.id}`) : undefined;
    if (x.id && !prev) throw new FieldErrors({ id: 'Campaña inexistente.' });
    if (prev?.status === 'built') throw new FieldErrors({ id: 'La campaña ya se construyó: edita el recorrido en el Constructor.' });
    const merged = { ...prev, ...x } as Partial<Campaign>;
    const errs = CampaignService.validate(merged, false, templates);
    if (Object.keys(errs).length) throw new FieldErrors(errs, 'invalid_campaign');
    const now = this.#d.clock.now().toISOString();
    const c: Campaign = {
      id: prev?.id ?? `cmp_${uuid().slice(0, 10)}`, tenant_id: actor.tenant_id, ...(merged.request_id ? { request_id: String(merged.request_id) } : {}),
      name: merged.name!.trim(), step: STEPS.includes(merged.step as never) ? merged.step! : 'objective', status: 'draft',
      ...(merged.objective ? { objective: merged.objective } : {}), ...(merged.audience ? { audience: merged.audience } : {}),
      ...(merged.channel ? { channel: merged.channel } : {}), ...(merged.template ? { template: merged.template } : {}),
      ...(merged.schedule ? { schedule: { trigger_event: merged.schedule.trigger_event, delay_hours: Number(merged.schedule.delay_hours) } } : {}),
      ...(merged.measure ? { measure: { event: merged.measure.event, horizon_days: Number(merged.measure.horizon_days), control_group_pct: Number(merged.measure.control_group_pct) } } : {}),
      ...(merged.context ? { context: Object.fromEntries(Object.entries(merged.context).map(([k, v]) => [k, String(v)])) } : {}),
      created_by: prev?.created_by ?? actor.id, created_at: prev?.created_at ?? now, updated_at: now,
    };
    this.#items.set(`${actor.tenant_id}::${c.id}`, c);
    if (c.request_id) this.#req.set(`${actor.tenant_id}::${c.request_id}`, c.id);
    this.#d.audit.record(actor.tenant_id, actor.id, prev ? 'campaign.updated' : 'campaign.created', c.id, { step: c.step });
    this.onChange?.(c);
    return c;
  }

  /** Recorrido de marketing equivalente al brief (sin guardarlo). */
  static toJourney(c: Campaign, brand_id = 'rumbawin'): Omit<JourneyDefinition, 'version' | 'status' | 'created_by' | 'updated_at' | 'tenant_id'> {
    const nodes: JourneyNode[] = [
      { id: 'audiencia', type: 'condition', rule: c.audience!.rules, on_true: c.schedule!.delay_hours > 0 ? 'espera' : 'mensaje', on_false: 'fin' },
      ...(c.schedule!.delay_hours > 0 ? [{ id: 'espera', type: 'wait' as const, duration_ms: c.schedule!.delay_hours * 3_600_000, next: 'mensaje' }] : []),
      { id: 'mensaje', type: 'message', channel: c.channel!, template: c.template!, next: 'fin' },
      { id: 'fin', type: 'exit' },
    ];
    return { id: `jc_${c.id.replace(/^cmp_/, '')}`, brand_id, name: c.name, purpose: 'marketing', trigger: { event_type: c.schedule!.trigger_event }, entry: 'audiencia', nodes, control_group_pct: c.measure!.control_group_pct };
  }

  markBuilt(actor: { id: string; tenant_id: string }, id: string, journey_id: string) {
    const c = this.get(actor.tenant_id, id)!;
    c.status = 'built'; c.journey_id = journey_id; c.step = 'preview'; c.updated_at = this.#d.clock.now().toISOString();
    this.#d.audit.record(actor.tenant_id, actor.id, 'campaign.built', id, { journey_id });
    this.onChange?.(c);
    return c;
  }

  get(tenant: string, id: string) { return this.#items.get(`${tenant}::${id}`); }
  list(tenant: string) { return [...this.#items.values()].filter((c) => c.tenant_id === tenant).sort((a, b) => b.updated_at.localeCompare(a.updated_at)); }
  restore(xs: Campaign[]) { for (const c of xs) { this.#items.set(`${c.tenant_id}::${c.id}`, structuredClone(c)); if (c.request_id) this.#req.set(`${c.tenant_id}::${c.request_id}`, c.id); } }
}
