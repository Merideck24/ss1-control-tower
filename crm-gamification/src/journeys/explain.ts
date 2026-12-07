/**
 * Simulación explicada: convierte la traza de una instancia simulada en pasos legibles para resaltar el camino en el
 * Constructor. Cada paso dice qué pasó y por qué: la rama de una condición con el valor real del jugador, la duración
 * de una espera, si el mensaje se enviaría, se pospondría (horario silencioso) o se suprimiría (con el motivo) y por
 * dónde sigue el recorrido después de una supresión.
 */
import { REASON_LABEL, reasonKey } from '../crm/campaigns.ts';
import type { PlayerProfile } from '../profile/projection.ts';
import { fieldValue } from '../segments/segmentEngine.ts';
import { ruleText } from '../segments/ruleText.ts';
import type { JourneyDefinition, JourneyNode } from './model.ts';
import type { TraceStep } from './runtime.ts';
import { eventLabel } from './vars.ts';

export type ExplainedStep = { node: string; type: string; title: string; explanation: string; status: 'ok' | 'info' | 'deferred' | 'blocked'; branch?: string; next?: string };
const TITLE: Record<string, string> = { enter: 'Entrada', condition: 'Condición', wait: 'Espera', message: 'Mensaje', grant_reward: 'Recompensa', split: 'Prueba A/B/n', exit: 'Salida', exit_event: 'Salida anticipada' };
const reasons = (rs: string[] = []) => [...new Set(rs.map((r) => REASON_LABEL[reasonKey(r)] ?? r))].join('; ');
const dur = (ms: number) => { const h = Math.round((ms / 3_600_000) * 10) / 10; return ms >= 86_400_000 ? `${h} h (${Math.round((ms / 86_400_000) * 10) / 10} d)` : `${h} h`; };
const leafFields = (r: unknown): string[] => { const x = r as Record<string, unknown>; return Array.isArray(x?.and) ? x.and.flatMap(leafFields) : Array.isArray(x?.or) ? x.or.flatMap(leafFields) : x?.not ? leafFields(x.not) : typeof x?.field === 'string' ? [x.field] : []; };

export function explainTrace(def: Pick<JourneyDefinition, 'nodes' | 'trigger' | 'purpose'>, trace: TraceStep[], profile: PlayerProfile, now: Date): { path: string[]; steps: ExplainedStep[] } {
  const byId = new Map<string, JourneyNode>(def.nodes.map((n) => [n.id, n]));
  const steps: ExplainedStep[] = [];
  for (const t of trace) {
    const n = byId.get(t.node);
    const base = { node: t.node, type: t.type, title: `${TITLE[t.type] ?? t.type} · ${t.node}` };
    if (t.type === 'enter') {
      Object.assign(base, { node: '__entry', title: 'Entrada' }); // el disparador no es un bloque del lienzo
      if (t.outcome === 'control') steps.push({ ...base, status: 'info', explanation: `Entra con «${eventLabel(def.trigger.event_type)}» y queda en el GRUPO DE CONTROL: no recibe nada, sirve para medir el efecto.` });
      else if (t.outcome.startsWith('blocked_by:') || t.outcome.startsWith('cooldown:')) steps.push({ ...base, status: 'blocked', explanation: `No entra: ${t.outcome.startsWith('cooldown:') ? 'está en enfriamiento del grupo de solapamiento' : `ya está en «${t.outcome.slice(11)}», de mayor prioridad`}.` });
      else steps.push({ ...base, status: 'ok', explanation: `Entra con «${eventLabel(def.trigger.event_type)}».` });
      continue;
    }
    if (t.type === 'condition' && n?.type === 'condition') {
      const yes = t.outcome === 'true';
      const vals = [...new Set(leafFields(n.rule))].map((f) => `${f} = ${JSON.stringify(fieldValue(f, profile, now) ?? null)}`).join(', ');
      steps.push({ ...base, status: 'ok', branch: yes ? 'sí' : 'no', next: yes ? n.on_true : n.on_false, explanation: `Regla «${ruleText(n.rule as never)}». El jugador tiene ${vals || 'valores no disponibles'} → rama «${yes ? 'sí' : 'no'}», sigue a «${yes ? n.on_true : n.on_false}».` });
      continue;
    }
    if (t.type === 'wait' && n?.type === 'wait') {
      steps.push({ ...base, status: 'info', next: n.next, explanation: `Espera ${dur(n.duration_ms)}. En la simulación se salta; en producción el jugador queda en este paso y sale de él si ocurre un evento de salida o cambia su estado de juego responsable.` });
      continue;
    }
    if (t.type === 'message' && n?.type === 'message') {
      const d = t.decision;
      if (t.outcome === 'suppressed') steps.push({ ...base, status: 'blocked', next: n.next, explanation: `No se envía por ${n.channel}: ${reasons(d?.reasons)}. No es un error: el recorrido sigue a «${n.next}».` });
      else if (d?.kind === 'defer') steps.push({ ...base, status: 'deferred', next: n.next, explanation: `Horario silencioso: en producción se pospone hasta ${d.defer_until ?? 'el fin del horario'} y se vuelve a revisar antes de enviar; después sigue a «${n.next}».` });
      else if (t.outcome === 'failed' || t.outcome === 'bounced') steps.push({ ...base, status: 'blocked', next: n.next, explanation: `La entrega falló (${String(t.detail?.reason ?? t.outcome)}): queda en la cola de fallas para reproceso y el recorrido sigue a «${n.next}».` });
      else steps.push({ ...base, status: 'ok', next: n.next, explanation: `Se enviaría «${n.template}» por ${n.channel}${d?.reasons?.length ? ` (${d.reasons.join(', ')})` : ''}; sigue a «${n.next}».` });
      continue;
    }
    if (t.type === 'grant_reward' && n?.type === 'grant_reward') {
      steps.push(t.outcome === 'suppressed'
        ? { ...base, status: 'blocked', next: n.next, explanation: `No se otorga «${n.reward_id}»: ${reasons(t.decision?.reasons)}. El recorrido sigue a «${n.next}».` }
        : { ...base, status: 'ok', next: n.next, explanation: `Se otorgaría «${n.reward_id}» (solo cuenta cuando se confirma); sigue a «${n.next}».` });
      continue;
    }
    if (t.type === 'split' && n?.type === 'split') {
      const v = n.variants.find((x) => `variant:${x.id}` === t.outcome);
      steps.push({ ...base, status: 'ok', branch: v?.label, next: v?.next, explanation: `Variante «${v?.label ?? t.outcome}» (${n.mode === 'bandit' ? 'optimizada' : 'por pesos'}; el jugador ve siempre la misma); sigue a «${v?.next ?? '—'}».` });
      continue;
    }
    if (t.type === 'exit') { steps.push({ ...base, status: 'ok', explanation: 'Termina el recorrido.' }); continue; }
    steps.push({ ...base, status: 'info', explanation: t.outcome === 'profile_missing' ? 'No hay perfil del jugador: la instancia termina sin efectos.' : `Sale antes de terminar (${t.outcome}).` });
  }
  return { path: [...new Set(steps.filter((s) => s.type !== 'exit_event' && s.node !== '__entry').map((s) => s.node))], steps };
}
