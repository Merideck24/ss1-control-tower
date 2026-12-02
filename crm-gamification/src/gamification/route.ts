/**
 * Ruta del jugador y ciclo de vida, con la gamificación integrada.
 *
 * Une tres lecturas que ya existían por separado: el embudo de Perfil 360 (registro → KYC → depósito →
 * primera apuesta), el ciclo de vida por actividad (nuevo, activo, en riesgo, inactivo, reactivado) y el uso
 * de las mecánicas (retos, regalos, torneos, clasificaciones, concursos, logros). Devuelve:
 *
 * - la ETAPA actual del jugador según `ROUTE_STAGES` (criterio de entrada, objetivo, mecánicas, salida);
 * - las ACCIONES PROACTIVAS que el CRM debería hacer ahora con ese jugador, cada una verificada contra
 *   el servicio de políticas: si el marketing o el incentivo está bloqueado, la acción aparece como
 *   «bloqueada» con su motivo (nunca se recomienda saltarse una restricción);
 * - la COLA DE TAREAS para operadores: lo que espera una decisión humana (aprobaciones, cierres,
 *   sorteos, ganadores) o una corrección (retos sin grupo de control, bonos sin confirmar).
 *
 * Juego responsable manda sobre todo: con restricción, caso abierto o señal reciente la etapa es
 * «pausa_jr» y solo hay acciones de servicio; con autoexclusión, «baja».
 */
import type { App } from '../app.ts';
import { lifecycleOf, type Lifecycle } from '../analytics/rfm.ts';
import type { PlayerProfile } from '../profile/projection.ts';
import { rgIneligibility } from './safeguards.ts';

const DAY = 86_400_000;

export type RouteStageKey = 'descubrimiento' | 'soporte' | 'registro' | 'activacion' | 'nuevo' | 'habito' | 'fidelizado' | 'en_riesgo' | 'inactivo' | 'reactivado' | 'pausa_jr' | 'baja';
export type RouteStage = { key: RouteStageKey; label: string; entry: string; goal: string; mechanics: string[]; proactive: string[]; exit: string; kpi: string };

/** Definición de la ruta: la misma tabla se documenta en docs/RUTA_DEL_JUGADOR.md. */
export const ROUTE_STAGES: RouteStage[] = [
  // C-7: Discovery (antes del registro): visitas o inicios de sesión de un visitante seudonimizado que aún no completa el alta
  { key: 'descubrimiento', label: 'Descubrimiento', entry: 'Visitas o actividad en el sitio sin registro confirmado', goal: 'Conocer la marca y completar el registro', mechanics: ['Ninguna con recompensa: sin cuenta no hay retos, premios ni boletos'], proactive: ['Contenido en sitio informativo (sin incentivo)'], exit: 'Llega el registro del PAM', kpi: 'Visitantes que se registran (conversión de descubrimiento)' },
  { key: 'registro', label: 'Registro', entry: 'Sin registro confirmado (alta incompleta o falta el evento del PAM)', goal: 'Completar los datos y el consentimiento', mechanics: ['Ninguna con recompensa: el reto de bienvenida se abre con el primer depósito'], proactive: ['Mensaje de servicio: completar perfil y verificar identidad'], exit: 'KYC en curso o verificado', kpi: 'Registro → KYC verificado en 72 h' },
  { key: 'activacion', label: 'Activación (sin depósito)', entry: 'Registrado y sin ningún depósito confirmado, con KYC pendiente o verificado', goal: 'Verificar la identidad (si falta) y hacer el primer depósito (FTD)', mechanics: ['Con KYC pendiente: ninguna con incentivo (sin KYC no hay bonos)', 'Con KYC verificado: bono de bienvenida del catálogo (presupuesto y política)', 'Regalo de bienvenida sin depósito (XP o monedas)'], proactive: ['KYC pendiente: recordatorio de verificación (servicio, sin incentivo) a las 24 h', 'KYC verificado: invitar al primer depósito si el marketing está permitido', 'Entregar el regalo de bienvenida'], exit: 'deposit.settled (pasa a Nuevo)', kpi: 'Registro → FTD en 7 días; registro → KYC en 72 h' },
  { key: 'nuevo', label: 'Nuevo (primer depósito ≤ 14 d)', entry: 'FTD hace ≤ 14 días y reto de bienvenida sin completar', goal: 'Primeras apuestas y conocer las mecánicas', mechanics: ['Reto secuencial «Primeros pasos» (sin depósito ni KYC: C-3)', 'Mini-juego diario gratis', 'Torneo con inscripción'], proactive: ['Invitar al reto de bienvenida', 'Avisar cuando le falte poco para completar un reto'], exit: 'Completa el reto de bienvenida o cumple 14 días', kpi: 'Finalización del reto de bienvenida; D7' },
  { key: 'habito', label: 'Hábito', entry: 'Activo (actividad en los últimos 14 días), nivel de entrada', goal: 'Volver con regularidad, sin presionar el gasto', mechanics: ['Retos diarios y semanales sin depósito', 'Torneos y clasificaciones', 'Tienda de monedas', 'Predicciones gratuitas'], proactive: ['Invitar a torneos y concursos abiertos', 'Recordar regalos por vencer', 'Aviso de 50 % del nivel'], exit: 'Llega a Plata o más, o cae a en riesgo', kpi: 'Días activos por semana; D30; incremento contra control' },
  { key: 'fidelizado', label: 'Fidelizado', entry: 'Activo y nivel Plata o superior', goal: 'Reconocimiento y pertenencia', mechanics: ['Logros con niveles y tarjetas para compartir', 'Concursos sin compra', 'Regalos de nivel'], proactive: ['Felicitación de nivel (marketing, con topes)', 'Sugerir compartir un logro nuevo', 'Invitar a concursos'], exit: 'Cae a en riesgo', kpi: 'Retención D30; participación en concursos' },
  { key: 'en_riesgo', label: 'En riesgo', entry: '15 a 30 días sin actividad', goal: 'Volver sin incentivar el gasto', mechanics: ['Reto de regreso sin depósito ni apuesta', 'Regalo de regreso (XP o monedas)'], proactive: ['Ofrecer un reto de regreso sin depósito', 'Recordar regalos sin reclamar'], exit: 'Actividad nueva (reactivado) o > 30 días (inactivo)', kpi: 'Tasa de regreso en 14 días contra control' },
  { key: 'inactivo', label: 'Inactivo', entry: 'Más de 30 días sin actividad', goal: 'Reconectar o dejar descansar', mechanics: ['Regalo de regreso con vencimiento'], proactive: ['Un solo mensaje de regreso por mes (marketing, con topes)'], exit: 'Actividad nueva (reactivado)', kpi: 'Reactivación a 30 días' },
  { key: 'reactivado', label: 'Reactivado', entry: 'Volvió tras más de 30 días sin actividad', goal: 'Recuperar el hábito', mechanics: ['Reto de bienvenida de regreso', 'Torneo con inscripción'], proactive: ['Invitar a un reto semanal', 'Reconocer el regreso (logro o regalo)'], exit: '14 días activo (hábito) o vuelve a caer', kpi: 'Retención D30 de reactivados' },
  // C-7: Customer Support: ticket abierto; la atención va primero y el marketing espera a que se resuelva
  { key: 'soporte', label: 'Soporte (ticket abierto)', entry: 'Registrado con al menos un ticket de soporte sin resolver', goal: 'Resolver el caso y conocer la satisfacción', mechanics: ['Las mecánicas siguen disponibles; no se envían campañas mientras el ticket está abierto'], proactive: ['Seguimiento del ticket (servicio)', 'Pedir la valoración al resolver'], exit: 'El último ticket abierto se resuelve', kpi: 'Tiempo hasta resolver; satisfacción (1 a 5)' },
  { key: 'pausa_jr', label: 'Pausa por juego responsable', entry: 'Restricción, caso de riesgo abierto o señal de riesgo en 30 días', goal: 'Protección: sin estímulos', mechanics: ['Ninguna: inscripciones suspendidas, regalos en pausa, fuera de clasificaciones y sorteos'], proactive: ['Solo mensajes de servicio y de juego responsable'], exit: 'Se levanta la restricción y pasan 30 días sin señal', kpi: 'Cero incentivos entregados en pausa' },
  { key: 'baja', label: 'Baja / autoexclusión', entry: 'Autoexclusión', goal: 'Respetar la decisión', mechanics: ['Ninguna'], proactive: ['Ninguna acción de marketing; solo servicio obligatorio'], exit: 'Fin de la autoexclusión según el PAM', kpi: 'Cero contactos de marketing' },
];

export type ProactiveAction = {
  id: string; label: string; why: string; kind: 'marketing' | 'servicio';
  status: 'lista' | 'bloqueada'; blocked_by?: string[]; priority: 1 | 2 | 3; mechanic: string; ref?: string;
};

export type PlayerRoute = {
  player_id: string; as_of: string; stage: RouteStageKey; label: string;
  /** dentro de Activación: si falta la verificación o ya puede depositar */
  substage?: 'kyc_pendiente' | 'kyc_verificado'; lifecycle: Lifecycle; reasons: string[];
  mechanics_used: string[]; actions: ProactiveAction[]; definition: RouteStage;
};

/** Etapa de la ruta y acciones proactivas para un jugador. */
export function playerRoute(app: App, tenant: string, p: PlayerProfile): PlayerRoute {
  const now = app.clock.now(); const iso = now.toISOString();
  const life = lifecycleOf(p, now);
  const rg = rgIneligibility({ loyalty: app.loyalty, riskHold: (t, x) => app.policy.riskHold?.(t, x) ?? false }, p, iso).filter((r) => r !== 'gamification_opt_out');
  const kyc = p.kyc?.value ?? 'pending';
  const lv = app.loyalty.program(tenant, p.brand_id) ? app.loyalty.progress(tenant, p.brand_id, p.player_id) : null;
  const levelRank = lv ? app.loyalty.program(tenant, p.brand_id)!.levels.findIndex((l) => l.name === lv.level) : 0;
  const ens = app.challenges.enrollments(tenant).filter((e) => e.player_id === p.player_id);
  const gifts = app.gifts.mine(tenant, p.player_id);
  const contests = app.contests.playerView(tenant, p.player_id, (x) => x);
  const inTournament = app.games.tournaments(tenant).some((t) => app.games.isEnrolled(tenant, p.player_id, t.id) || app.games.standings(tenant, t.id).some((s) => s.player_id === p.player_id));
  const used = [
    ens.length ? 'retos' : '', gifts.some((g) => g.status === 'claimed') ? 'regalos' : '', inTournament ? 'torneos' : '',
    contests.some((c) => c.entered) ? 'concursos' : '', app.achievements.mine(tenant, p.brand_id, p.player_id).some((a) => a.level) ? 'logros' : '',
    app.store.ledger(tenant, p.player_id).length ? 'monedas' : '',
  ].filter(Boolean);
  const welcomeDone = ens.some((e) => e.challenge_id === 'reto_primeros_pasos' && Object.values(e.periods).some((x) => x.completed_at));
  const ftdDays = p.stats.first_deposit_at ? (now.getTime() - Date.parse(p.stats.first_deposit_at)) / DAY : null;

  let stage: RouteStageKey; const reasons: string[] = [];
  if (p.rg?.value === 'self_excluded') { stage = 'baja'; reasons.push('autoexclusión'); }
  // visitante sin cuenta ni estado de juego responsable: Descubrimiento (sin acciones del CRM, así que nada que proteger todavía)
  else if (!p.registered_at && !p.rg && p.timeline.some((t) => t.event_type === 'player.activity' || t.event_type === 'player.login')) { stage = 'descubrimiento'; reasons.push('actividad sin registro'); }
  else if (rg.length) { stage = 'pausa_jr'; reasons.push(...rg); }
  else if (!p.registered_at) { stage = 'registro'; reasons.push('sin evento de registro'); }
  else if (p.support?.open.length) { stage = 'soporte'; reasons.push(`${p.support.open.length} ticket(s) abierto(s)`); }
  // todo jugador registrado sin depósito es de Activación; el KYC solo define la sub-etapa y la acción
  else if (!p.stats.deposit_count) { stage = 'activacion'; reasons.push('sin depósitos', `KYC ${kyc}`); }
  else if (life === 'inactivo') { stage = 'inactivo'; reasons.push('más de 30 días sin actividad'); }
  else if (life === 'en_riesgo') { stage = 'en_riesgo'; reasons.push('15 a 30 días sin actividad'); }
  else if (life === 'reactivado') { stage = 'reactivado'; reasons.push('volvió tras más de 30 días'); }
  else if (ftdDays !== null && ftdDays <= 14 && !welcomeDone) { stage = 'nuevo'; reasons.push(`primer depósito hace ${Math.floor(ftdDays)} días`, 'reto de bienvenida sin completar'); }
  else if (levelRank >= 1) { stage = 'fidelizado'; reasons.push(`nivel ${lv!.level}`); }
  else { stage = 'habito'; reasons.push(used.length ? `usa: ${used.join(', ')}` : 'activo'); }

  // ── acciones proactivas (cada una verificada contra la política) ──
  // canal: el primero permitido (en la app, correo, push); si ninguno, se informa el motivo del primero
  const byChannel = (['inapp', 'email', 'webpush'] as const).map((c) => [c, app.policy.decide({ profile: p, purpose: 'marketing', channel: c })] as const);
  const okChannel = byChannel.find(([, d]) => d.kind === 'allow');
  const inc = app.policy.decide({ profile: p, purpose: 'marketing', incentive: true });
  const actions: ProactiveAction[] = [];
  const add = (a: Omit<ProactiveAction, 'status' | 'blocked_by'>, needsIncentive = false) => {
    if (a.kind === 'servicio') return actions.push({ ...a, status: 'lista' });
    const blocked = [...(okChannel ? [] : byChannel[0][1].reasons), ...(needsIncentive && inc.kind !== 'allow' ? inc.reasons : [])];
    actions.push(blocked.length ? { ...a, status: 'bloqueada', blocked_by: [...new Set(blocked)] } : { ...a, status: 'lista', why: `${a.why} · canal: ${okChannel![0]}` });
  };
  if (stage === 'baja') { /* nada */ }
  else if (stage === 'descubrimiento') { /* sin cuenta: solo contenido informativo en sitio, sin acciones del CRM */ }
  else if (stage === 'soporte') add({ id: 'support_followup', label: 'Dar seguimiento al ticket de soporte (sin campañas hasta resolverlo)', why: `Abiertos: ${p.support!.open.join(', ')}`, kind: 'servicio', priority: 1, mechanic: 'soporte' });
  else if (stage === 'pausa_jr') add({ id: 'rg_service_only', label: 'Solo mensajes de servicio y de juego responsable', why: `Protección: ${rg.join(', ')}`, kind: 'servicio', priority: 1, mechanic: 'juego responsable' });
  else {
    // KYC pendiente en cualquier etapa activa (también si ya depositó): recordatorio de servicio
    if (kyc !== 'verified') add({ id: 'kyc_reminder', label: 'Recordar la verificación de identidad (sin incentivo)', why: `KYC ${kyc}`, kind: 'servicio', priority: 1, mechanic: 'recorrido j1_verification' });
    if (stage === 'activacion' && kyc === 'verified') add({ id: 'ftd_invite', label: 'Invitar al primer depósito', why: 'Verificado sin depósitos', kind: 'marketing', priority: 1, mechanic: 'recorrido / bono de bienvenida' }, true);
    for (const g of gifts) if (g.status === 'available' && Date.parse(g.expires_at) - now.getTime() < 2 * DAY) add({ id: `gift_expiring:${g.gift_id}`, label: `Recordar el regalo «${g.name}» antes de que venza`, why: `Vence el ${g.expires_at.slice(0, 10)} sin reclamar`, kind: 'marketing', priority: 1, mechanic: 'regalos', ref: g.gift_id });
    for (const c of app.challenges.playerView(tenant, p.player_id, { expose: false })) {
      if (c.enrolled && !c.completed_at) {
        const done = c.steps.reduce((s, x) => s + x.value, 0), total = c.steps.reduce((s, x) => s + x.target, 0);
        if (total && done / total >= 0.5) add({ id: `challenge_close:${c.id}`, label: `Avisar que le falta poco para completar «${c.name}»`, why: `${done} de ${total}`, kind: 'marketing', priority: 2, mechanic: 'retos', ref: c.id });
      } else if (!c.enrolled && !c.ineligible.length && c.status === 'active' && (stage === 'nuevo' || c.id !== 'reto_primeros_pasos')) {
        const isComeback = stage === 'en_riesgo' || stage === 'inactivo' || stage === 'reactivado';
        if (stage === 'nuevo' && c.id === 'reto_primeros_pasos') add({ id: `challenge_invite:${c.id}`, label: `Invitar al reto de bienvenida «${c.name}»`, why: 'Primer depósito reciente', kind: 'marketing', priority: 1, mechanic: 'retos', ref: c.id });
        else if (isComeback && !c.steps.some((s) => /dep|apuest|ronda/i.test(s.label))) add({ id: `comeback_challenge:${c.id}`, label: `Ofrecer el reto «${c.name}» como regreso (sin depósito)`, why: reasons.join('; '), kind: 'marketing', priority: 1, mechanic: 'retos', ref: c.id });
      }
    }
    if (['nuevo', 'habito', 'fidelizado', 'reactivado'].includes(stage)) {
      for (const t of app.games.tournaments(tenant)) if (t.status === 'active' && t.enrollment === 'opt_in' && t.brand_id === p.brand_id && !app.games.isEnrolled(tenant, p.player_id, t.id)) add({ id: `tournament_invite:${t.id}`, label: `Invitar al torneo «${t.name}»`, why: 'Inscripción abierta y elegible', kind: 'marketing', priority: 2, mechanic: 'torneos', ref: t.id });
      for (const c of contests) if (c.status === 'open' && !c.entered && !c.ineligible.length) add({ id: `contest_invite:${c.id}`, label: `Invitar al concurso «${c.name}» (sin compra)`, why: 'Abierto y elegible', kind: 'marketing', priority: 3, mechanic: 'concursos', ref: c.id });
    }
    // C-5: el aviso «cerca del siguiente nivel» usa la escalera de reconocimiento (actividad del CRM), no el nivel por apuestas
    const prog = app.loyalty.program(tenant, p.brand_id);
    const near = (prog?.notice_source ?? 'wager_level') === 'recognition' ? app.recognition.view(tenant, p.brand_id, p.player_id) : lv && { next_level: lv.next_level, percent_to_next: lv.percent_to_next, points_to_next: lv.points_to_next };
    if (near?.next_level && near.percent_to_next >= 50 && ['habito', 'fidelizado', 'nuevo'].includes(stage)) add({ id: 'level_close', label: `Avisar que está cerca de ${near.next_level}`, why: `${near.percent_to_next} % del camino (${near.points_to_next} pts)`, kind: 'marketing', priority: 2, mechanic: (prog?.notice_source ?? 'wager_level') === 'recognition' ? 'reconocimiento' : 'fidelidad' });
    const links = app.achievements.links(tenant, p.player_id);
    const fresh = app.achievements.mine(tenant, p.brand_id, p.player_id).filter((a) => a.level && now.getTime() - Date.parse(a.level.at) < 7 * DAY && !links.some((l) => l.achievement_id === a.id));
    for (const a of fresh.slice(0, 1)) add({ id: `share_suggest:${a.id}`, label: `Sugerir compartir el logro «${a.name}»`, why: 'Logro nuevo sin compartir (el jugador decide y confirma)', kind: 'marketing', priority: 3, mechanic: 'logros', ref: a.id });
    if ((stage === 'en_riesgo' || stage === 'inactivo') && !actions.some((a) => a.id.startsWith('comeback_challenge'))) add({ id: 'comeback_gift', label: 'Proponer un regalo de regreso (XP o monedas, sin depósito)', why: reasons.join('; '), kind: 'marketing', priority: 1, mechanic: 'regalos' }, true);
  }
  actions.sort((a, b) => a.priority - b.priority || (a.status === 'lista' ? -1 : 1));
  const def = ROUTE_STAGES.find((s) => s.key === stage)!;
  return { player_id: p.player_id, as_of: iso, stage, label: def.label, ...(stage === 'activacion' ? { substage: kyc === 'verified' ? 'kyc_verificado' as const : 'kyc_pendiente' as const } : {}), lifecycle: life, reasons, mechanics_used: used, actions, definition: def };
}

export type OperatorTask = { id: string; priority: 1 | 2 | 3; area: string; title: string; detail: string; role: string; tab: string; count?: number };

/** Cola de tareas para operadores: decisiones humanas pendientes y brechas de medición o de control. */
export function operatorTasks(app: App, tenant: string): OperatorTask[] {
  const now = app.clock.now().getTime(); const out: OperatorTask[] = [];
  const push = (t: OperatorTask) => out.push(t);
  for (const c of app.challenges.list(tenant)) {
    if (c.status === 'pending_approval') push({ id: `challenge_approve:${c.id}`, priority: 1, area: 'Retos', title: `Aprobar el reto «${c.name}»`, detail: `Enviado por ${c.created_by}; lo aprueba otra persona`, role: 'approver', tab: 'challenges' });
    if (c.status === 'active' && !c.control_group_pct && (c.reward.reward_id || c.reward.coins)) push({ id: `challenge_no_control:${c.id}`, priority: 3, area: 'Medición', title: `«${c.name}» no tiene grupo de control`, detail: 'Sin control no se puede medir el incremento de la retención. Defínelo en la próxima versión.', role: 'crm_analyst', tab: 'challenges' });
  }
  for (const g of app.gifts.stats(tenant)) {
    if (g.status === 'pending_approval') push({ id: `gift_approve:${g.id}`, priority: 1, area: 'Regalos', title: `Aprobar el regalo «${g.name}»`, detail: 'Al aprobar se entrega a los destinatarios elegibles', role: 'approver', tab: 'gifts' });
    if (g.status === 'active' && g.assigned && g.claim_rate !== null && g.claim_rate < 0.2 && Date.parse(g.expires_at) - now < 2 * DAY) push({ id: `gift_low_claim:${g.id}`, priority: 2, area: 'Regalos', title: `«${g.name}» vence con pocos reclamos`, detail: `${g.claimed} de ${g.assigned} reclamados; considera un recordatorio (marketing, con topes)`, role: 'crm_analyst', tab: 'gifts', count: g.assigned - g.claimed });
    if (g.held) push({ id: `gift_held:${g.id}`, priority: 3, area: 'Juego responsable', title: `${g.held} regalo(s) en pausa en «${g.name}»`, detail: 'Jugadores con restricción o señal al reclamar; no se entregan hasta que se resuelva', role: 'rg_officer', tab: 'gifts', count: g.held });
  }
  for (const t of app.games.tournaments(tenant)) {
    if (t.status === 'pending_approval') push({ id: `tournament_approve:${t.id}`, priority: 1, area: 'Torneos', title: `Aprobar el torneo «${t.name}»`, detail: 'Tiene premios con bono: requiere otra persona', role: 'approver', tab: 'gamification' });
    if (t.status === 'active' && Date.parse(t.ends_at) + (t.late_grace_minutes ?? 60) * 60_000 < now) push({ id: `tournament_close:${t.id}`, priority: 1, area: 'Torneos', title: `Cerrar y conciliar «${t.name}»`, detail: 'Terminó y pasó el margen de eventos tardíos', role: 'crm_analyst', tab: 'gamification' });
    if (t.status === 'results_pending') push({ id: `tournament_results:${t.id}`, priority: 1, area: 'Torneos', title: `Aprobar resultados de «${t.name}»`, detail: `${t.results?.planned.length ?? 0} premios propuestos; quien cerró no aprueba`, role: 'approver', tab: 'gamification' });
  }
  for (const c of app.contests.stats(tenant)) {
    if (c.status === 'pending_approval') push({ id: `contest_approve:${c.id}`, priority: 1, area: 'Concursos', title: `Aprobar las bases de «${c.name}»`, detail: 'Firma de bases y compromiso del sorteo', role: 'approver', tab: 'contests' });
    if (c.status === 'open' && Date.parse(app.contests.get(tenant, c.id)!.closes_at) < now) push({ id: `contest_close:${c.id}`, priority: 2, area: 'Concursos', title: `Cerrar la inscripción de «${c.name}»`, detail: 'Pasó la fecha de cierre', role: 'crm_analyst', tab: 'contests' });
    if (c.status === 'closed') push({ id: `contest_pick:${c.id}`, priority: 1, area: 'Concursos', title: c.kind === 'draw' ? `Sortear «${c.name}»` : `Elegir ganadores de «${c.name}» (jurado)`, detail: `${c.valid} participaciones válidas`, role: 'crm_analyst', tab: 'contests' });
    if (c.status === 'winners_pending') push({ id: `contest_winners:${c.id}`, priority: 1, area: 'Concursos', title: `Aprobar ganadores de «${c.name}»`, detail: c.provider_authorized === false ? 'Sorteo con mecanismo de demostración: en producción no se puede aprobar' : 'Quien eligió no aprueba', role: 'approver', tab: 'contests' });
    if (c.status === 'open' && c.kind === 'draw' && c.provider_authorized === false) push({ id: `contest_provider:${c.id}`, priority: 2, area: 'Concursos', title: `«${c.name}» usa el sorteo de demostración`, detail: 'Conecta el mecanismo de sorteo autorizado de SS1 antes de premiar en producción', role: 'tenant_admin', tab: 'contests' });
  }
  const pendingBonus = app.rewards.grants(tenant).filter((g) => g.status === 'reserved').length;
  if (pendingBonus) push({ id: 'bonus_reconcile', priority: 2, area: 'Recompensas', title: `${pendingBonus} bono(s) sin confirmar`, detail: 'Respuesta incierta del servicio de bonos; se concilian sin volver a otorgar', role: 'crm_analyst', tab: 'gamification', count: pendingBonus });
  const fails = app.failures.list(tenant, {}).length;
  if (fails) push({ id: 'failures', priority: 2, area: 'Entregas', title: `${fails} falla(s) de entrega en la cola`, detail: 'Revisa y reprocesa las transitorias', role: 'crm_analyst', tab: 'failures', count: fails });
  return out.sort((a, b) => a.priority - b.priority || a.area.localeCompare(b.area));
}
