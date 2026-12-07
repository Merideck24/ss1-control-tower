/**
 * Seguimientos operativos: cada uno tiene responsable, vencimiento, estado y resultado, y guarda su ORIGEN
 * (jugador, campaña, recorrido, evento, reporte o falla) con el contexto para volver sin reconstruirlo.
 * Crear es idempotente por `request_id` (un reintento no duplica). Resolver exige el resultado.
 */
import type { AuditLog } from '../audit/audit.ts';
import { DomainError, uuid, type Clock } from '../shared/util.ts';

export type FollowUpStatus = 'open' | 'in_progress' | 'done' | 'cancelled';
export type FollowUpOrigin = { type: 'player' | 'campaign' | 'journey' | 'event' | 'report' | 'failure' | 'segment'; id: string; label: string; route: string; context: Record<string, string> };
export type FollowUp = {
  id: string; tenant_id: string; request_id?: string; title: string; owner: string; due_at: string; status: FollowUpStatus; outcome?: string;
  player_id?: string; origin: FollowUpOrigin; created_by: string; created_at: string; updated_at: string;
  history: { at: string; by: string; action: string; note?: string }[];
};
export type FollowUpView = FollowUp & { overdue: boolean; actions: string[] };
export class FieldErrors extends DomainError { fields: Record<string, string>; constructor(fields: Record<string, string>, code = 'invalid_followup') { super(code, Object.values(fields).join(' ')); this.fields = fields; } }

const ORIGINS = ['player', 'campaign', 'journey', 'event', 'report', 'failure', 'segment'];
const DAYF = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota', year: 'numeric', month: '2-digit', day: '2-digit' });

export class FollowUpService {
  #d: { clock: Clock; audit: AuditLog };
  #items = new Map<string, FollowUp>(); // tenant::id
  #req = new Map<string, string>(); // tenant::request_id → id
  onChange?: (f: FollowUp) => void;
  constructor(d: { clock: Clock; audit: AuditLog }) { this.#d = d; }

  create(actor: { id: string; tenant_id: string }, x: Partial<FollowUp> & { origin?: Partial<FollowUpOrigin> }): FollowUp {
    if (x.request_id) { const prev = this.#req.get(`${actor.tenant_id}::${x.request_id}`); if (prev) return this.#items.get(`${actor.tenant_id}::${prev}`)!; }
    const f: Record<string, string> = {};
    if (typeof x.title !== 'string' || x.title.trim().length < 5) f.title = 'Describe la tarea en al menos 5 caracteres (p. ej. «Llamar por el depósito revertido»).';
    if (typeof x.owner !== 'string' || !x.owner.trim()) f.owner = 'Indica el responsable (usuario o equipo, p. ej. soporte@ss1).';
    if (typeof x.due_at !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(x.due_at) || Number.isNaN(Date.parse(x.due_at))) f.due_at = 'Fecha de vencimiento con formato AAAA-MM-DD (p. ej. 2026-12-15).';
    const o = x.origin;
    if (!o || !ORIGINS.includes(String(o.type)) || typeof o.id !== 'string' || !o.id) f.origin = 'Falta el origen (jugador, campaña, recorrido, evento, reporte, segmento o falla).';
    if (Object.keys(f).length) throw new FieldErrors(f);
    const now = this.#d.clock.now().toISOString();
    const item: FollowUp = {
      id: `fu_${uuid().slice(0, 12)}`, tenant_id: actor.tenant_id, ...(x.request_id ? { request_id: String(x.request_id) } : {}), title: x.title!.trim(), owner: x.owner!.trim(), due_at: x.due_at!, status: 'open',
      ...(x.player_id ? { player_id: String(x.player_id) } : {}),
      origin: { type: o!.type as FollowUpOrigin['type'], id: o!.id!, label: String(o!.label ?? o!.id), route: String(o!.route ?? ''), context: Object.fromEntries(Object.entries(o!.context ?? {}).map(([k, v]) => [k, String(v)])) },
      created_by: actor.id, created_at: now, updated_at: now, history: [{ at: now, by: actor.id, action: 'created' }],
    };
    this.#items.set(`${actor.tenant_id}::${item.id}`, item);
    if (item.request_id) this.#req.set(`${actor.tenant_id}::${item.request_id}`, item.id);
    this.#d.audit.record(actor.tenant_id, actor.id, 'followup.created', item.id, { owner: item.owner, due_at: item.due_at, origin: `${item.origin.type}:${item.origin.id}` });
    this.onChange?.(item);
    return item;
  }

  update(actor: { id: string; tenant_id: string }, id: string, x: { action?: string; outcome?: string; owner?: string; due_at?: string; note?: string }): FollowUp {
    const it = this.#items.get(`${actor.tenant_id}::${id}`);
    if (!it) throw new DomainError('not_found', 'Seguimiento inexistente.');
    const act = String(x.action ?? '');
    if (!['start', 'resolve', 'cancel', 'reopen', 'reassign', 'reschedule', 'note'].includes(act)) throw new FieldErrors({ action: 'Acción: start, resolve, cancel, reopen, reassign, reschedule o note.' });
    const closed = it.status === 'done' || it.status === 'cancelled';
    if (closed && act !== 'reopen' && act !== 'note') throw new DomainError('invalid_state', 'El seguimiento está cerrado: reábrelo primero.');
    if (act === 'resolve' && (typeof x.outcome !== 'string' || x.outcome.trim().length < 5)) throw new FieldErrors({ outcome: 'Para resolver, escribe el resultado (al menos 5 caracteres).' });
    if (act === 'cancel' && (typeof x.note !== 'string' || x.note.trim().length < 5)) throw new FieldErrors({ note: 'Para cancelar, explica el motivo (al menos 5 caracteres).' });
    if (act === 'reassign' && !(typeof x.owner === 'string' && x.owner.trim())) throw new FieldErrors({ owner: 'Indica el nuevo responsable.' });
    if (act === 'reschedule' && !(typeof x.due_at === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x.due_at))) throw new FieldErrors({ due_at: 'Nueva fecha con formato AAAA-MM-DD.' });
    const now = this.#d.clock.now().toISOString();
    if (act === 'start') it.status = 'in_progress';
    if (act === 'resolve') { it.status = 'done'; it.outcome = x.outcome!.trim(); }
    if (act === 'cancel') it.status = 'cancelled';
    if (act === 'reopen') { it.status = 'open'; delete it.outcome; }
    if (act === 'reassign') it.owner = x.owner!.trim();
    if (act === 'reschedule') it.due_at = x.due_at!;
    it.updated_at = now;
    it.history.push({ at: now, by: actor.id, action: act, ...(x.note || x.outcome ? { note: String(x.note ?? x.outcome).trim() } : {}) });
    this.#d.audit.record(actor.tenant_id, actor.id, `followup.${act}`, id, { status: it.status });
    this.onChange?.(it);
    return it;
  }

  view(f: FollowUp, canWrite: boolean): FollowUpView {
    const today = DAYF.format(this.#d.clock.now());
    const open = f.status === 'open' || f.status === 'in_progress';
    const actions = !canWrite ? [] : open ? [...(f.status === 'open' ? ['start'] : []), 'resolve', 'reassign', 'reschedule', 'cancel', 'note'] : ['reopen', 'note'];
    return { ...structuredClone(f), overdue: open && f.due_at < today, actions };
  }
  get(tenant: string, id: string) { return this.#items.get(`${tenant}::${id}`); }
  list(tenant: string, q: { status?: string; owner?: string; player?: string; origin?: string } = {}) {
    return [...this.#items.values()].filter((f) => f.tenant_id === tenant
      && (!q.status || q.status === 'all' || (q.status === 'pending' ? f.status === 'open' || f.status === 'in_progress' : f.status === q.status))
      && (!q.owner || f.owner === q.owner) && (!q.player || f.player_id === q.player) && (!q.origin || `${f.origin.type}:${f.origin.id}` === q.origin))
      .sort((a, b) => a.due_at.localeCompare(b.due_at) || a.created_at.localeCompare(b.created_at));
  }
  restore(xs: FollowUp[]) { for (const f of xs) { this.#items.set(`${f.tenant_id}::${f.id}`, structuredClone(f)); if (f.request_id) this.#req.set(`${f.tenant_id}::${f.request_id}`, f.id); } }
}
