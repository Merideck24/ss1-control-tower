/**
 * Perfil 360 como espacio de trabajo. La primera vista responde tres preguntas:
 *  - qué pasó (el último hecho relevante y los más recientes),
 *  - en qué recorrido está el jugador (instancias en curso con su paso y la versión con la que entró),
 *  - qué acción está permitida ahora (con las restricciones de juego responsable y consentimiento antes que nada).
 * La línea de tiempo une PAM (eventos de SS1), CRM (mensajes y recorridos) y gamificación (monedas, canjes y
 * recompensas), cada evento con su fuente, fecha y referencia, y la última actualización por origen. Los datos que
 * faltan se explican en vez de mostrarse vacíos.
 */
import { REASON_LABEL, reasonKey } from '../crm/campaigns.ts';
import type { Decision } from '../policy/policyEngine.ts';
import type { Receipt } from '../channels/channels.ts';
import type { JourneyInstance } from '../journeys/runtime.ts';
import type { Grant } from '../rewards/rewards.ts';
import type { CoinEntry, Redemption } from '../gamification/store.ts';
import { eventLabel } from '../journeys/vars.ts';
import type { PlayerProfile } from './projection.ts';

export type Kind = 'pam' | 'crm' | 'gamification';
export type TimelineItem = { at: string; kind: Kind; source: string; type: string; label: string; ref: string; detail?: string };
export type WorkspaceInput = {
  profile: PlayerProfile;
  marketing: Record<string, Decision>;
  incentive: Decision;
  receipts: Receipt[];
  instances: JourneyInstance[];
  grants: Grant[];
  coins: CoinEntry[];
  redemptions: Redemption[];
  journeyName: (id: string) => string | undefined;
};

const STATUS_LABEL: Record<string, string> = { running: 'en curso', waiting: 'en espera', completed: 'completado', exited: 'salió', cancelled: 'cancelado', held_out: 'grupo de control', blocked_overlap: 'bloqueado por otro recorrido', preempted: 'desplazado por uno prioritario' };
const kindOf = (source: string): Kind => (/crm|journey|channel/.test(source) ? 'crm' : /gamif|store|mission|loyalty|reward/.test(source) ? 'gamification' : 'pam');
const rank = (k: string) => (k.startsWith('rg_') ? 0 : /consent/.test(k) ? 1 : 2);

export function timeline(i: WorkspaceInput, limit = 200): TimelineItem[] {
  const items: TimelineItem[] = [];
  for (const e of i.profile.timeline) items.push({ at: e.occurred_at, kind: kindOf(e.source), source: e.source, type: e.event_type, label: eventLabel(e.event_type), ref: e.event_id });
  for (const r of i.receipts) items.push({ at: r.at, kind: 'crm', source: `crm.canal.${r.channel}`, type: `message.${r.status}`, label: `Mensaje «${r.template}» por ${r.channel}: ${r.status}`, ref: r.idempotency_key, ...(r.reason ? { detail: r.reason } : {}) });
  for (const x of i.instances) {
    const name = i.journeyName(x.journey_id) ?? x.journey_id;
    items.push({ at: x.trace[0]?.at ?? '', kind: 'crm', source: 'crm.recorridos', type: 'journey.entered', label: `Entró en «${name}» (v${x.version})`, ref: x.instance_id });
    const last = x.trace[x.trace.length - 1];
    if (last && x.trace.length > 1) items.push({ at: last.at, kind: 'crm', source: 'crm.recorridos', type: `journey.${x.status}`, label: `«${name}»: ${STATUS_LABEL[x.status] ?? x.status} (paso «${x.current}»)`, ref: `${x.instance_id}:${x.trace.length - 1}` });
  }
  for (const c of i.coins) items.push({ at: c.at, kind: 'gamification', source: 'gamificacion.monedas', type: c.amount >= 0 ? 'coins.earned' : 'coins.spent', label: `${c.amount >= 0 ? '+' : ''}${c.amount} monedas · ${c.reason}`, ref: c.id });
  for (const r of i.redemptions) items.push({ at: r.at, kind: 'gamification', source: 'gamificacion.tienda', type: `redemption.${r.status}`, label: `Canje de «${r.item_id}»: ${r.status === 'fulfilled' ? 'entregado' : 'reembolsado'}`, ref: r.request_id, ...(r.reason ? { detail: r.reason } : {}) });
  for (const g of i.grants) items.push({ at: g.created_at, kind: 'gamification', source: 'recompensas', type: `grant.${g.status}`, label: `Recompensa «${g.reward_id}»: ${g.status}`, ref: g.grant_id, ...(g.reason ? { detail: g.reason } : {}) });
  return items.filter((x) => x.at).sort((a, b) => b.at.localeCompare(a.at) || a.ref.localeCompare(b.ref)).slice(0, limit);
}

export function playerWorkspace(i: WorkspaceInput) {
  const tl = timeline(i);
  const last_update = { pam: null, crm: null, gamification: null } as Record<Kind, string | null>;
  for (const x of tl) last_update[x.kind] ??= x.at;
  const p = i.profile;

  // Qué pasó
  const lastPam = tl.find((x) => x.kind === 'pam');
  const what = { summary: lastPam ? `Último hecho en SS1: ${lastPam.label} (${lastPam.source}, ${lastPam.at.slice(0, 16).replace('T', ' ')} UTC).` : 'Aún no llegan eventos de SS1 para este jugador.', recent: tl.slice(0, 5) };

  // En qué recorrido está
  const active = i.instances.filter((x) => x.status === 'running' || x.status === 'waiting').map((x) => ({ instance_id: x.instance_id, journey_id: x.journey_id, name: i.journeyName(x.journey_id) ?? x.journey_id, status: x.status, current: x.current, version: x.version, wake_at: x.wake_at ?? null }));
  const lastDone = [...i.instances].filter((x) => x.status !== 'running' && x.status !== 'waiting').sort((a, b) => (b.trace.at(-1)?.at ?? '').localeCompare(a.trace.at(-1)?.at ?? ''))[0];
  const journey = {
    summary: active.length
      ? active.map((a) => `En «${a.name}» (${STATUS_LABEL[a.status]}, paso «${a.current}», v${a.version})`).join('; ')
      : `No está en ningún recorrido activo${lastDone ? `; el último fue «${i.journeyName(lastDone.journey_id) ?? lastDone.journey_id}» (${STATUS_LABEL[lastDone.status] ?? lastDone.status})` : ''}.`,
    active,
  };

  // Qué acción está permitida ahora
  const marketing = Object.fromEntries(Object.entries(i.marketing).map(([c, d]) => [c, { allowed: d.kind !== 'suppress', deferred: d.kind === 'defer', reasons: d.reasons.map((r) => REASON_LABEL[reasonKey(r)] ?? r) }]));
  const allReasons = [...new Set([...Object.values(i.marketing).flatMap((d) => d.kind === 'suppress' ? d.reasons.map(reasonKey) : []), ...(i.incentive.kind === 'suppress' ? i.incentive.reasons.map(reasonKey) : [])])];
  const restrictions = allReasons.sort((a, b) => rank(a) - rank(b)).map((k) => ({ key: k, label: REASON_LABEL[k] ?? k, channels: Object.entries(i.marketing).filter(([, d]) => d.kind === 'suppress' && d.reasons.map(reasonKey).includes(k)).map(([c]) => c) }));
  const open = Object.entries(marketing).filter(([, d]) => d.allowed).map(([c]) => c);
  const firstWhy = (d: Decision) => d.reasons.map((r) => REASON_LABEL[reasonKey(r)] ?? r).join('; ');
  const anyWhy = Object.values(i.marketing).map(firstWhy).find(Boolean) ?? 'Sin canales disponibles';
  const actions = [
    { key: 'message', label: 'Enviar un mensaje', allowed: open.length > 0, ...(open.length ? { channels: open } : { why: anyWhy }) },
    { key: 'journey', label: 'Incluir en una campaña o recorrido de marketing', allowed: open.length > 0, ...(open.length ? {} : { why: anyWhy }) },
    { key: 'reward', label: 'Otorgar un incentivo', allowed: i.incentive.kind !== 'suppress', ...(i.incentive.kind === 'suppress' ? { why: firstWhy(i.incentive) } : {}) },
    { key: 'followup', label: 'Crear un seguimiento interno', allowed: true },
  ];
  const allowed = {
    summary: open.length
      ? `Se puede contactar por ${open.join(', ')}${i.incentive.kind === 'suppress' ? '; no se le pueden dar incentivos' : ''}.`
      : `No se le puede enviar marketing ahora: ${restrictions[0]?.label ?? anyWhy}. Solo seguimiento interno.`,
    marketing, incentive: { allowed: i.incentive.kind !== 'suppress', reasons: i.incentive.reasons.map((r) => REASON_LABEL[reasonKey(r)] ?? r) }, restrictions, actions,
  };

  // Datos que faltan, explicados
  const missing: { field: string; why: string }[] = [];
  if (!p.rg) missing.push({ field: 'rg', why: 'Sin estado de juego responsable de SS1: por seguridad no se le envía marketing ni incentivos hasta recibirlo.' });
  if (!p.kyc || p.kyc.value === 'pending') missing.push({ field: 'kyc', why: 'SS1 aún no informa la verificación (KYC): las reglas que piden «verificado» no lo incluyen.' });
  if (!Object.keys(p.consents).length) missing.push({ field: 'consents', why: 'No ha llegado ningún consentimiento: cada canal de marketing queda cerrado hasta recibirlo.' });
  if (!p.timezone) missing.push({ field: 'timezone', why: 'Sin zona horaria: el horario silencioso usa la de la marca.' });
  if (!last_update.crm) missing.push({ field: 'crm', why: 'Aún no hay mensajes ni recorridos para este jugador.' });
  if (!last_update.gamification) missing.push({ field: 'gamification', why: 'Aún no tiene movimientos de monedas, canjes ni recompensas.' });

  return { what, journey, allowed, timeline: tl, last_update, missing };
}
