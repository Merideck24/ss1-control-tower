/**
 * Prueba completa de la ruta del jugador con toda la gamificación:
 *
 * registro → verificación → primer depósito → activación (reto de bienvenida, regalo) → hábito (torneo,
 * clasificación, concurso, logro) → fidelizado (nivel Plata) → en riesgo → inactivo → reactivado →
 * pausa por juego responsable → baja.
 *
 * En cada etapa comprueba: la etapa que calcula la ruta, las acciones proactivas (y que una acción
 * cumplida desaparece), el efecto en cada módulo y que las cifras cuadran entre módulos (libro de XP,
 * libro de monedas, auditoría, métricas). Además: la cola de tareas para operadores sigue las
 * decisiones humanas pendientes, y la política bloquea las acciones de marketing sin consentimiento.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { route } from '../src/api/router.ts';
import { seedDemoChallenges } from '../src/demoAcquisition.ts';
import { ROUTE_STAGES } from '../src/gamification/route.ts';
import { setup, onboard, ev, T } from './helpers.ts';

const H = 3_600_000, D = 24 * H;
type R = { status: number; body: any };

function world() {
  const { app, clock } = setup('2026-11-02T15:00:00Z'); // lunes 10:00 en Bogotá
  seedDemoChallenges(app, T, clock.now().getTime());
  const call = (method: string, path: string, roles = 'tenant_admin', body: Record<string, unknown> = {}, actor = `${roles}@ss1`): Promise<R> =>
    route(app, { method, path: path.split('?')[0], query: new URLSearchParams(path.split('?')[1] ?? ''), headers: { 'x-tenant-id': T, 'x-roles': roles, 'x-actor': actor }, body }) as Promise<R>;
  let n = 0;
  const send = (p: string, type: string, payload: Record<string, unknown>) => app.ingestor.ingest(ev(T, p, type as never, payload as never, clock.now().toISOString(), { event_id: `rt-${p}-${++n}` }));
  const bet = (p: string, product = 'casino', amount = 500_000) => send(p, 'bet.settled', { bet_id: `b${n}`, stake: { amount_minor: amount, currency: 'COP' }, product });
  const rt = async (p: string) => (await call('GET', `/players/${p}/route`, 'crm_analyst')).body;
  const ids = (r: any) => r.actions.map((a: any) => a.id.split(':')[0]);
  const advance = (ms: number) => { clock.advance(ms); app.policy.markRgFeedSynced(T); app.runtime.runDue(); app.gifts.tick(); app.contests.tick(); app.challenges.tick(); };
  return { app, clock, call, send, bet, rt, ids, advance };
}
const A = { id: 'ana@ss1', tenant_id: T }, B = { id: 'beto@ss1', tenant_id: T };

test('Ruta completa: un jugador recorre todas las etapas; acciones proactivas, efectos y cifras cuadran', async () => {
  const w = world();
  const P = 'ruta_01';
  // ── 1. Registro sin depósito ni KYC: Activación (KYC pendiente); solo acción de servicio ──
  onboard(w.app, w.clock, P, T, { verify: false });
  let r = await w.rt(P);
  assert.deepEqual([r.stage, r.substage], ['activacion', 'kyc_pendiente']);
  assert.deepEqual(w.ids(r), ['kyc_reminder']);
  assert.equal(r.actions[0].kind, 'servicio');
  assert.ok(w.app.runtime.instances(T, { player_id: P, journey_id: 'j1_verification' }).length, 'recorrido de verificación iniciado');
  // ── 2. Verificado sin depósito: invitar al primer depósito ──
  w.send(P, 'player.verified', { kyc_status: 'verified' });
  r = await w.rt(P);
  assert.deepEqual([r.stage, r.substage], ['activacion', 'kyc_verificado'], 'verificado y sin depósito: sigue en Activación');
  // los recorridos de bienvenida ya usaron los topes de marketing del día: la invitación espera
  assert.deepEqual(r.actions.map((a: any) => [a.id, a.status, a.blocked_by]), [['ftd_invite', 'bloqueada', ['frequency_cap']]]);
  w.advance(D);
  r = await w.rt(P);
  assert.deepEqual(r.actions.map((a: any) => [a.id, a.status]), [['ftd_invite', 'lista']], 'al día siguiente se libera el tope');
  // ── 3. Primer depósito: Nuevo; invitación al reto de bienvenida ──
  w.send(P, 'deposit.settled', { deposit_id: 'dep1', amount_minor: 5_000_000, currency: 'COP' });
  r = await w.rt(P);
  assert.equal(r.stage, 'nuevo');
  assert.ok(r.actions.some((a: any) => a.id === 'challenge_invite:reto_primeros_pasos' && a.status === 'lista'), JSON.stringify(r.actions));
  // regalo de bienvenida aprobado por otra persona, que vence pronto
  w.app.gifts.saveDraft(A, { id: 'regalo_bienvenida', brand_id: 'rumbawin', name: 'Regalo de bienvenida', message: 'Gracias por unirte', reward: { xp: 100, coins: 30 }, audience: { players: [P] }, max_recipients: 10, expires_at: new Date(w.clock.now().getTime() + D).toISOString() } as never);
  w.app.gifts.submit(A, 'regalo_bienvenida'); w.app.gifts.approve(B, 'regalo_bienvenida');
  r = await w.rt(P);
  assert.ok(r.actions.some((a: any) => a.id === 'gift_expiring:regalo_bienvenida'), 'recordar regalo por vencer');
  assert.equal((await w.call('POST', `/players/${P}/gifts/regalo_bienvenida/claim`, 'support')).body.status, 'claimed');
  // inscripción y avance del reto de bienvenida
  assert.equal((await w.call('POST', `/players/${P}/challenges/reto_primeros_pasos/enroll`, 'support', { notify: true })).status, 200);
  w.send(P, 'player.activity', { action: 'profile_completed' });
  w.send(P, 'player.activity', { action: 'feature_visited', feature: 'torneos' });
  w.send(P, 'player.activity', { action: 'feature_visited', feature: 'tienda' });
  r = await w.rt(P);
  assert.ok(!r.actions.some((a: any) => a.id.startsWith('gift_expiring')), 'el regalo reclamado ya no se recuerda');
  assert.ok(r.actions.some((a: any) => a.id === 'challenge_close:reto_primeros_pasos'), 'aviso de «te falta poco» (3 de 6)');
  for (let i = 0; i < 3; i++) w.bet(P);
  // ── 4. Hábito: completó el reto; logro nuevo para compartir ──
  r = await w.rt(P);
  assert.equal(r.stage, 'habito', JSON.stringify(r.reasons));
  assert.ok(r.mechanics_used.includes('retos') && r.mechanics_used.includes('regalos') && r.mechanics_used.includes('logros'));
  assert.ok(r.actions.some((a: any) => a.id === 'share_suggest:retador'), 'sugerir compartir el logro «Retador»');
  const v = w.app.challenges.playerView(T, P).find((c) => c.id === 'reto_primeros_pasos')!;
  assert.equal(v.reward_state?.status, 'confirmed');
  // torneo con inscripción y concurso abiertos: invitaciones proactivas
  w.app.games.saveTournament(A, { id: 't_ruta', brand_id: 'rumbawin', name: 'Copa de la ruta', metric: 'bet_count', starts_at: '2026-11-01T00:00:00Z', ends_at: '2026-11-04T00:00:00Z', min_score: 1, enrollment: 'opt_in', prizes: [{ from: 1, to: 1, prize: { xp: 200 } }] } as never);
  w.app.games.activateTournament({ ...A, canApprove: false }, 't_ruta');
  w.app.contests.saveDraft(A, { id: 'conc_ruta', brand_id: 'rumbawin', name: 'Sorteo de la ruta', kind: 'draw', requirements: { profile_completed: true }, rules: 'Participa gratis. Sin compra ni apuesta. Un ganador por sorteo verificable con semilla comprometida.', opens_at: '2026-11-01T00:00:00Z', closes_at: '2026-11-05T00:00:00Z', prizes: [{ place: 1, label: '300 XP', xp: 300 }] } as never);
  w.app.contests.submit(A, 'conc_ruta'); w.app.contests.approve(B, 'conc_ruta');
  r = await w.rt(P);
  assert.ok(r.actions.some((a: any) => a.id === 'tournament_invite:t_ruta') && r.actions.some((a: any) => a.id === 'contest_invite:conc_ruta'), JSON.stringify(w.ids(r)));
  assert.equal((await w.call('POST', `/players/${P}/tournaments/t_ruta/enroll`, 'support')).status, 200);
  assert.equal((await w.call('POST', `/players/${P}/contests/conc_ruta/enter`, 'support', { accept_rules: true })).status, 200);
  w.bet(P, 'sports'); w.bet(P, 'sports');
  r = await w.rt(P);
  assert.ok(!r.actions.some((a: any) => a.id === 'tournament_invite:t_ruta' || a.id === 'contest_invite:conc_ruta'), 'las invitaciones cumplidas desaparecen');
  assert.ok(r.mechanics_used.includes('torneos') && r.mechanics_used.includes('concursos'));
  const lb = (await w.call('GET', `/players/${P}/leaderboards/tournament/t_ruta`, 'support')).body;
  assert.equal(lb.viewer_row.position, 1);
  // ── 5. Fidelizado: sube a Plata ──
  w.app.loyalty.award(T, 'rumbawin', P, 1500, 'mission:ruta', 'mission:ruta:1');
  r = await w.rt(P);
  assert.equal(r.stage, 'fidelizado');
  // operadores: cerrar el torneo, aprobar resultados, sortear y aprobar ganadores (cada paso es una tarea)
  w.advance(2 * D + 2 * H); // terminó el torneo (4 nov) y su margen
  let tasks = (await w.call('GET', '/proactive/tasks', 'crm_analyst')).body.tasks.map((t: any) => t.id);
  assert.ok(tasks.includes('tournament_close:t_ruta'), JSON.stringify(tasks));
  await w.call('POST', '/gamification/tournaments/t_ruta/close', 'crm_analyst');
  tasks = (await w.call('GET', '/proactive/tasks', 'crm_analyst')).body.tasks.map((t: any) => t.id);
  assert.ok(tasks.includes('tournament_results:t_ruta') && !tasks.includes('tournament_close:t_ruta'));
  const xpBefore = w.app.loyalty.balance(T, P, '2026-Q4');
  await w.call('POST', '/gamification/tournaments/t_ruta/approve-results', 'approver');
  assert.equal(w.app.loyalty.balance(T, P, '2026-Q4') - xpBefore, 200, 'premio del torneo');
  w.advance(D); // cierra el concurso por fecha
  tasks = (await w.call('GET', '/proactive/tasks', 'crm_analyst')).body.tasks.map((t: any) => t.id);
  assert.ok(tasks.includes('contest_pick:conc_ruta'), JSON.stringify(tasks));
  await w.call('POST', '/contests/conc_ruta/draw', 'crm_analyst');
  assert.ok((await w.call('GET', '/proactive/tasks', 'crm_analyst')).body.tasks.some((t: any) => t.id === 'contest_winners:conc_ruta'));
  await w.call('POST', '/contests/conc_ruta/approve-winners', 'approver');
  assert.ok(!(await w.call('GET', '/proactive/tasks', 'crm_analyst')).body.tasks.some((t: any) => t.id.endsWith(':conc_ruta') || t.id.endsWith(':t_ruta')), 'sin tareas pendientes de estas mecánicas');
  // ── 6. En riesgo (20 días sin actividad): regreso sin depósito ──
  w.advance(20 * D);
  r = await w.rt(P);
  assert.equal(r.stage, 'en_riesgo');
  assert.ok(r.actions.some((a: any) => a.id.startsWith('comeback_challenge') || a.id === 'comeback_gift'), JSON.stringify(r.actions));
  assert.ok(!r.actions.some((a: any) => a.id === 'ftd_invite' || /deposit|apuest/i.test(a.label.replace(/sin dep[oó]sito/gi, ''))), 'ninguna acción de regreso pide depositar ni apostar');
  // ── 7. Inactivo (> 30 días) y reactivado ──
  w.advance(12 * D);
  assert.equal((await w.rt(P)).stage, 'inactivo');
  w.bet(P);
  assert.equal((await w.rt(P)).stage, 'reactivado');
  // ── 8. Señal de riesgo: pausa; nada de incentivos aunque haya un regalo nuevo ──
  w.app.gifts.saveDraft(A, { id: 'regalo_regreso', brand_id: 'rumbawin', name: 'Regalo de regreso', message: 'Qué bueno verte', reward: { xp: 50 }, audience: { players: [P] }, max_recipients: 10, expires_at: new Date(w.clock.now().getTime() + 5 * D).toISOString() } as never);
  w.app.gifts.submit(A, 'regalo_regreso'); w.app.gifts.approve(B, 'regalo_regreso');
  w.send(P, 'rg.risk_signal', { level: 'high', score: 0.92, signals: ['chasing_losses'] });
  r = await w.rt(P);
  assert.equal(r.stage, 'pausa_jr');
  assert.deepEqual(r.actions.map((a: any) => [a.id, a.kind]), [['rg_service_only', 'servicio']], 'solo servicio');
  const xp0 = w.app.loyalty.balance(T, P, '2026-Q4');
  assert.equal((await w.call('POST', `/players/${P}/gifts/regalo_regreso/claim`, 'support')).body.status, 'held');
  assert.equal(w.app.loyalty.balance(T, P, '2026-Q4'), xp0, 'sin XP en pausa');
  assert.ok(w.app.challenges.enrollments(T).filter((e) => e.player_id === P).every((e) => e.status !== 'active'), 'inscripciones suspendidas');
  assert.ok((await w.call('GET', '/proactive/tasks', 'crm_analyst')).body.tasks.some((t: any) => t.id === 'gift_held:regalo_regreso' && t.role === 'rg_officer'), 'tarea para el oficial de juego responsable');
  // ── 9. Autoexclusión: baja, sin acciones ──
  w.send(P, 'rg.status_changed', { status: 'self_excluded' });
  r = await w.rt(P);
  assert.deepEqual([r.stage, r.actions.length], ['baja', 0]);

  // ── las cifras cuadran entre módulos ──
  const mv = w.app.loyalty.movements(T, P);
  assert.equal(mv.reduce((s, m) => s + m.points, 0), w.app.loyalty.balance(T, P, '2026-Q4'), 'saldo de XP = suma del libro');
  assert.equal(w.app.store.ledger(T, P).reduce((s, m) => s + m.amount, 0), w.app.store.balance(T, P), 'saldo de monedas = suma del libro');
  for (const ref of ['gift:tenant-rumbawin:regalo_bienvenida:ruta_01', 'tournament:t_ruta:ruta_01']) assert.equal(mv.filter((m) => m.ref === ref).length, 1, `un solo asiento para ${ref}`);
  const audit = w.app.audit.list(T).map((a) => a.action);
  for (const a of ['gift.claimed', 'challenge.enrolled', 'challenge.completed', 'tournament.enrolled', 'tournament.results_approved', 'contest.entered', 'contest.winners_approved', 'gift.held', 'challenge.enrollment_suspended'])
    assert.ok(audit.includes(a), `auditoría: ${a}`);
  const gs = (await w.call('GET', '/gifts', 'crm_analyst')).body.items;
  assert.deepEqual(gs.filter((g: any) => g.id !== 'regalo_temporada').map((g: any) => [g.id, g.claimed, g.held]).sort(), [['regalo_bienvenida', 1, 0], ['regalo_regreso', 0, 1]]);
});

test('Ruta: sin consentimiento de marketing, las acciones de marketing aparecen bloqueadas con su motivo', async () => {
  const w = world();
  w.send('sin_cons', 'player.registered', { email_masked: 's***@x.test', country: 'CO', locale: 'es', timezone: 'America/Bogota' });
  w.send('sin_cons', 'rg.status_changed', { status: 'none' });
  w.send('sin_cons', 'player.verified', { kyc_status: 'verified' });
  const r = await w.rt('sin_cons');
  assert.equal(r.stage, 'activacion');
  assert.equal(r.actions[0].status, 'bloqueada');
  assert.ok(r.actions[0].blocked_by.some((x: string) => x.startsWith('no_marketing_consent')), JSON.stringify(r.actions[0]));
});

test('Ruta: definición completa de etapas, distribución por etapa y permisos', async () => {
  const w = world();
  for (const p of ['d1', 'd2', 'd3']) onboard(w.app, w.clock, p);
  w.send('d2', 'deposit.settled', { deposit_id: 'x', amount_minor: 100_000, currency: 'COP' });
  w.send('d3', 'rg.status_changed', { status: 'cooling_off' });
  const st = (await w.call('GET', '/route/stages', 'crm_analyst')).body;
  assert.equal(st.length, ROUTE_STAGES.length);
  for (const s of st) for (const k of ['entry', 'goal', 'exit', 'kpi']) assert.ok(s[k]?.length > 5, `${s.key}.${k}`);
  const dist = (await w.call('GET', '/route/distribution', 'crm_analyst')).body;
  const by = Object.fromEntries(dist.stages.map((x: any) => [x.key, x.players]));
  // d1 verificado sin depósito → Activación; d2 con depósito → Nuevo; d3 en pausa
  assert.deepEqual([by.activacion, by.nuevo, by.pausa_jr], [1, 1, 1]);
  // regresión: leer la ruta desde el backoffice no cuenta como exposición al reto (sesgaría el impacto)
  const before = w.app.challenges.exposures(T, 'reto_diario_explora').length;
  for (const p of ['d1', 'd2']) await w.call('GET', `/players/${p}/route`, 'crm_analyst');
  await w.call('GET', '/route/distribution', 'crm_analyst');
  assert.equal(w.app.challenges.exposures(T, 'reto_diario_explora').length, before, 'sin exposiciones por lecturas internas');
  assert.equal((await w.call('GET', '/route/distribution', 'support')).status, 403);
  assert.equal((await w.call('GET', '/players/d1/route', 'support')).status, 200);
});

test('Reto de bienvenida: exige al menos un depósito, no exige KYC', async () => {
  const w = world();
  onboard(w.app, w.clock, 'dep0', T, { verify: false });
  const view = () => w.app.challenges.playerView(T, 'dep0', { expose: false }).find((c) => c.id === 'reto_primeros_pasos')!;
  assert.deepEqual(view().ineligible, ['no_deposit'], 'sin depósito: no disponible');
  assert.equal((await w.call('POST', '/players/dep0/challenges/reto_primeros_pasos/enroll', 'support', { notify: false })).status, 422);
  assert.throws(() => w.app.challenges.saveDraft(A, { ...w.app.challenges.get(T, 'reto_primeros_pasos')!, id: 'reto_mal_dep', min_deposits: 50 } as never), /entre 0 y 10/);
  w.send('dep0', 'deposit.settled', { deposit_id: 'd0', amount_minor: 1_000_000, currency: 'COP' });
  assert.deepEqual(view().ineligible, [], 'con un depósito y sin KYC: disponible');
  const rr = await w.rt('dep0');
  assert.equal(rr.stage, 'nuevo', 'con depósito ya no es Activación, aunque falte el KYC');
  assert.ok(rr.actions.some((a: any) => a.id === 'kyc_reminder'), 'sigue el recordatorio de KYC');
  assert.equal((await w.call('POST', '/players/dep0/challenges/reto_primeros_pasos/enroll', 'support', { notify: false })).status, 200);
});
