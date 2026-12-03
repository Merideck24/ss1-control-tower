import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, onboard, T } from './helpers.ts';
import { route } from '../src/api/router.ts';

const as = (roles: string) => ({ 'x-tenant-id': T, 'x-roles': roles, 'x-actor': 'ops@ss1' });

test('Preferencias del jugador: guardan, se reflejan en el centro de juego y respetan lo social y los avisos', async () => {
  const { app, clock } = setup();
  onboard(app, clock, 'p1');
  const call = (method: string, path: string, body: Record<string, unknown> = {}, roles = 'support') => route(app, { method, path, query: new URLSearchParams(), headers: as(roles), body });
  assert.equal((await call('POST', '/players/p1/experience-preferences', { nada: 1 })).status, 422, 'sin preferencias válidas');
  assert.equal((await call('POST', '/players/p1/experience-preferences', { social: true }, 'nadie')).status, 403);
  const r = await call('POST', '/players/p1/experience-preferences', { reduce_motion: true, social: false, notifications: false });
  assert.equal(r.status, 200);
  const b = r.body as { preferences: Record<string, unknown>; leaderboard_hidden: boolean; gamification_opt_out: boolean };
  assert.deepEqual([b.preferences.reduce_motion, b.preferences.social, b.preferences.notifications, b.leaderboard_hidden, b.gamification_opt_out], [true, false, false, true, false], 'los avisos no apagan toda la gamificación');
  const hub = (await call('GET', '/players/p1/hub')).body as { preferences: Record<string, unknown>; gamification_opt_out: boolean; stage: { key: string } };
  assert.equal(hub.preferences.reduce_motion, true);
  assert.ok(hub.stage.key, 'el centro de juego trae la etapa de la ruta');
  const prof = app.ingestor.get(T, 'p1')!;
  const d = app.policy.decide({ profile: prof, purpose: 'marketing', channel: 'inapp' });
  assert.ok(d.reasons.includes('player_notifications_off'), 'sin avisos de marketing');
  assert.equal(app.policy.decide({ profile: prof, purpose: 'service', channel: 'inapp' }).kind, 'allow', 'los de servicio siguen');
  const back = (await call('POST', '/players/p1/experience-preferences', { notifications: true, social: true })).body as { leaderboard_hidden: boolean };
  assert.equal(back.leaderboard_hidden, false, 'volver a activar lo social vuelve a mostrarlo en las clasificaciones');
  assert.ok(!app.policy.decide({ profile: app.ingestor.get(T, 'p1')!, purpose: 'marketing', channel: 'inapp' }).reasons.includes('player_notifications_off'));
});

test('Ruleta: guardar desde la API valida la forma y exige permiso', async () => {
  const { app } = setup();
  const call = (body: Record<string, unknown>, roles = 'tenant_admin') => route(app, { method: 'POST', path: '/gamification/minigames', query: new URLSearchParams(), headers: as(roles), body });
  assert.equal((await call({})).status, 422);
  assert.equal((await call({ id: 'w_x', name: 'X', kind: 'wheel', brand_id: 'rumbawin', spins_per_day: 1, prizes: [] })).status, 422, 'sin premios');
  assert.equal((await call({ id: 'w_x' }, 'support')).status, 403);
  const ok = await call({ id: 'w_semana', name: 'Ruleta semanal', kind: 'wheel', brand_id: 'rumbawin', spins_per_day: 1,
    prizes: [{ id: 'a', label: '50 XP', weight: 3, prize: { xp: 50 } }, { id: 'b', label: '2 boletos', weight: 1, prize: { tickets: 2 } }, { id: 'c', label: 'Otra vez', weight: 4, prize: {} }] });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.ok(app.games.game(T, 'w_semana'));
});
