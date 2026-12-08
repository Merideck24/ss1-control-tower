// Tiempo en cada paso del recorrido (mediana y p90) a partir de las trazas de las instancias: desde la primera llegada
// al paso hasta la llegada al paso siguiente. Las que siguen en el paso cuentan aparte («esperando ahora») y no
// entran en la mediana. Datos SINTÉTICOS armados en la prueba.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stepDwell, longestDwell } from '../src/analytics/journeyDwell.ts';
import { setup, onboard, T } from './helpers.ts';
import { route } from '../src/api/router.ts';

const H = 3_600_000;
const t0 = Date.parse('2026-11-01T00:00:00Z');
const at = (h: number) => new Date(t0 + h * H).toISOString();
const inst = (id: string, steps: [string, number][], status = 'completed') => ({ instance_id: id, status, trace: steps.map(([node, h]) => ({ at: at(h), node, type: 'x', outcome: 'ok' })) });

test('Tiempo por paso: mediana y p90 de quienes avanzaron; las que siguen en el paso cuentan aparte', () => {
  const xs = [
    inst('a', [['e', 0], ['m1', 0], ['m1', 1], ['c', 2]]), // m1: 2 h (la segunda traza del mismo paso no corta)
    inst('b', [['e', 0], ['m1', 0], ['c', 4]]), // 4 h
    inst('c', [['e', 0], ['m1', 0], ['c', 6]]), // 6 h
    inst('d', [['e', 0], ['m1', 0], ['c', 8]]), // 8 h
    inst('w', [['e', 0], ['m1', 0]], 'running'), // sigue en m1
  ];
  const d = stepDwell(xs, 'm1');
  assert.equal(d.n, 4);
  assert.equal(d.waiting_now, 1);
  assert.equal(d.median_ms, 5 * H, 'mediana de 2, 4, 6, 8 h');
  assert.equal(d.p90_ms, 8 * H, 'p90 por rango más cercano');
  assert.deepEqual(stepDwell(xs, 'zz'), { n: 0, waiting_now: 0, median_ms: null, p90_ms: null });
});

test('Paso más lento: la mayor mediana con al menos 5 instancias; las esperas configuradas se marcan pero no compiten', () => {
  const steps = [
    { node: 'w', type: 'wait', dwell: { n: 30, waiting_now: 0, median_ms: 24 * H, p90_ms: 24 * H } },
    { node: 'm1', type: 'message', dwell: { n: 30, waiting_now: 2, median_ms: 3 * H, p90_ms: 9 * H } },
    { node: 'c', type: 'condition', dwell: { n: 3, waiting_now: 0, median_ms: 50 * H, p90_ms: 50 * H } }, // pocos datos
  ];
  assert.equal(longestDwell(steps)?.node, 'm1');
  assert.equal(longestDwell([steps[0]]), null);
});

test('API: el embudo del recorrido trae el tiempo por paso y señala el paso más lento', async () => {
  const s = setup('2026-11-15T15:00:00Z');
  for (let i = 0; i < 25; i++) onboard(s.app, s.clock, `p${i}`);
  const jid = s.app.registry.list(T)[0]?.id;
  assert.ok(jid, 'la configuración de prueba trae al menos un recorrido');
  const r = await route(s.app, { method: 'GET', path: '/reports/next-action', query: new URLSearchParams(`report=journey_funnel&journey=${jid}&days=30`), headers: { 'x-tenant-id': T, 'x-roles': 'crm_analyst', 'x-actor': 'ana@ss1' }, body: {} });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const b = r.body as { steps: { node: string; dwell?: { n: number; median_ms: number | null } }[]; slowest?: string | null };
  assert.ok(b.steps.slice(1).every((x) => x.dwell && typeof x.dwell.n === 'number'), 'cada paso trae su tiempo');
  assert.ok('slowest' in b, 'el reporte dice cuál es el paso más lento (o null)');
});
