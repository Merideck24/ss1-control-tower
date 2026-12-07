// Perfil 360 como espacio de trabajo: la primera vista responde qué pasó, en qué recorrido está el jugador y qué
// acción está permitida ahora; la línea de tiempo une PAM, CRM y gamificación con fuente y última actualización; las
// restricciones (JR, consentimientos, exclusiones) se muestran antes de cualquier acción de marketing y los datos
// faltantes se explican en vez de mostrarse vacíos.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, onboard, ev, T } from './helpers.ts';
import { route } from '../src/api/router.ts';
import { playerWorkspace } from '../src/profile/workspace.ts';

const get = (app: ReturnType<typeof setup>['app'], path: string, role = 'crm_analyst') =>
  route(app, { method: 'GET', path, query: new URLSearchParams(), headers: { 'x-tenant-id': T, 'x-roles': role, 'x-actor': `${role}@ss1` }, body: {} });
type Item = { at: string; kind: string; source: string; type: string; label: string; ref: string };
type W = {
  what: { summary: string; recent: Item[] };
  journey: { summary: string; active: { journey_id: string; status: string; current: string; version: number }[] };
  allowed: { summary: string; marketing: Record<string, { allowed: boolean; reasons: string[] }>; restrictions: { key: string; label: string }[]; actions: { key: string; label: string; allowed: boolean; why?: string }[] };
  timeline: Item[];
  last_update: Record<'pam' | 'crm' | 'gamification', string | null>;
  missing: { field: string; why: string }[];
};

test('Línea de tiempo unificada: PAM, CRM y gamificación con fuente, fecha y última actualización por origen', async () => {
  const { app, clock } = setup();
  onboard(app, clock, 'w1'); app.policy.markRgFeedSynced(T);
  clock.advance(3_600_000);
  app.ingestor.ingest(ev(T, 'w1', 'deposit.settled', { deposit_id: 'd1', amount_minor: 5000, currency: 'COP' }, clock.now().toISOString()));
  app.store.restoreCoins(T, [{ id: 'c1', player_id: 'w1', amount: 50, reason: 'Misión cumplida', ref: 'mission:m1', at: clock.now().toISOString() }]);
  const r = await get(app, '/players/w1');
  assert.equal(r.status, 200);
  const w = (r.body as { workspace: W }).workspace;
  const kinds = new Set(w.timeline.map((x) => x.kind));
  assert.ok(kinds.has('pam') && kinds.has('gamification'), `tipos: ${[...kinds]}`);
  assert.ok(w.timeline.every((x) => x.source && x.at && x.label && x.ref), 'cada evento trae fuente, fecha, etiqueta y referencia');
  const sorted = [...w.timeline].sort((a, b) => b.at.localeCompare(a.at));
  assert.deepEqual(w.timeline.map((x) => x.ref), sorted.map((x) => x.ref), 'más reciente primero');
  assert.equal(w.timeline.find((x) => x.type === 'deposit.settled')!.source, 'ss1.wallet');
  assert.ok(w.last_update.pam && w.last_update.gamification, 'última actualización por origen');
  assert.match(w.what.summary, /dep[oó]sito/i, 'qué pasó: el último hecho relevante');
});

test('Qué está permitido ahora: restricciones de JR y consentimiento antes de la acción, con el motivo', async () => {
  const { app, clock } = setup();
  onboard(app, clock, 'w2', T, { email: false }); app.policy.markRgFeedSynced(T);
  let w = ((await get(app, '/players/w2')).body as { workspace: W }).workspace;
  assert.equal(w.allowed.marketing.email.allowed, false);
  assert.ok(w.allowed.restrictions.some((x) => /consentimiento/i.test(x.label)), 'sin consentimiento de email aparece como restricción');
  const msg = w.allowed.actions.find((a) => a.key === 'message')!;
  assert.equal(msg.allowed, true, 'in-app sigue permitido');
  // autoexclusión: ninguna acción de marketing, y la razón primero
  app.ingestor.ingest(ev(T, 'w2', 'rg.status_changed', { status: 'self_excluded' }, clock.now().toISOString()));
  w = ((await get(app, '/players/w2')).body as { workspace: W }).workspace;
  assert.ok(w.allowed.actions.filter((a) => a.key !== 'followup').every((a) => !a.allowed && a.why), 'todas las acciones de marketing bloqueadas con motivo');
  assert.ok(w.allowed.actions.find((a) => a.key === 'followup')!.allowed, 'el seguimiento interno sigue disponible');
  assert.match(w.allowed.restrictions[0].label, /juego responsable|autoexclu/i, 'la restricción de JR va primero');
  assert.match(w.allowed.summary, /no/i);
  for (const r of w.allowed.restrictions) assert.doesNotMatch(r.label, /^[a-z]+(_[a-z]+)+$/, `cada restricción en lenguaje claro, no el código «${r.label}»`);
  // KYC pendiente: la restricción se lee en lenguaje claro, no como código
  app.ingestor.ingest(ev(T, 'w2', 'rg.status_changed', { status: 'none' }, clock.now().toISOString()));
  app.ingestor.ingest(ev(T, 'w2', 'player.verified', { kyc_status: 'pending' }, clock.now().toISOString()));
  w = ((await get(app, '/players/w2')).body as { workspace: W }).workspace;
  const keys = w.allowed.restrictions.map((r) => r.key);
  assert.ok(keys.includes('kyc_not_verified'), `KYC pendiente aparece como restricción (${keys.join(', ')})`);
  for (const r of w.allowed.restrictions) assert.doesNotMatch(r.label, /^[a-z]+(_[a-z]+)+$/, `cada restricción en lenguaje claro, no el código «${r.label}»`);
});

test('En qué recorrido está y qué datos faltan (explicados, no vacíos)', async () => {
  const { app, clock } = setup();
  app.ingestor.ingest(ev(T, 'w3', 'player.registered', { email_masked: 'b***@mail.com', country: 'CO', locale: 'es', timezone: 'America/Bogota' }, clock.now().toISOString()));
  const w = ((await get(app, '/players/w3')).body as { workspace: W }).workspace;
  assert.ok(w.missing.some((m) => m.field === 'rg' && /juego responsable/i.test(m.why)), 'sin estado de JR: se explica');
  assert.ok(w.missing.some((m) => m.field === 'kyc'));
  // el registro ya dispara la bienvenida: sin mensajes ni recorridos se explica (función pura)
  const p = app.ingestor.get(T, 'w3')!;
  const empty = playerWorkspace({ profile: p, marketing: {}, incentive: { kind: 'suppress', reasons: ['rg_status_missing'], policy_version: 'x' }, receipts: [], instances: [], grants: [], coins: [], redemptions: [], journeyName: () => undefined });
  assert.equal(empty.last_update.crm, null);
  assert.ok(empty.missing.some((m) => m.field === 'crm' && /mensaje|recorrido/i.test(m.why)));
  assert.match(empty.journey.summary, /ning[uú]n recorrido/i);
  assert.ok((empty.allowed.actions.find((a) => a.key === 'message') as { why?: string }).why, 'sin canales: explica por qué');
  // con un recorrido en curso
  onboard(app, clock, 'w4'); app.policy.markRgFeedSynced(T);
  app.ingestor.ingest(ev(T, 'w4', 'deposit.settled', { deposit_id: 'd4', amount_minor: 1000, currency: 'COP' }, clock.now().toISOString()));
  const w4 = ((await get(app, '/players/w4')).body as { workspace: W }).workspace;
  if (w4.journey.active.length) assert.ok(w4.journey.active.every((j) => j.journey_id && j.current && j.version >= 1));
  assert.ok(w4.journey.summary.length > 5);
  assert.ok(w4.timeline.some((x) => x.kind === 'crm') || app.runtime.instances(T, { player_id: 'w4' }).length === 0, 'mensajes y recorridos entran en la línea de tiempo');
});
