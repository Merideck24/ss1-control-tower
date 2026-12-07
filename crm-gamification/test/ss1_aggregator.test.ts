// Conector de solo lectura al Aggregator de SS1 (catálogo de juegos). El secret del cliente va en la ruta, como pide
// la documentación; nunca aparece en errores ni en informes; el conector no lanza juegos (no existe `open`). Datos
// SINTÉTICOS: respuestas armadas en la prueba con la forma documentada.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AggregatorClient, AggregatorError, checkAggregator } from '../src/integration/ss1Aggregator.ts';

const SECRET = '11111111-2222-4333-8444-555555555555';
const BASE = 'https://aggregator.invalid';
type Call = { url: string; headers: Record<string, string> };
const fake = (routes: Record<string, (u: URL) => Response | Promise<Response>>) => {
  const calls: Call[] = [];
  const fetchImpl = (async (input: string, init?: RequestInit) => {
    const u = new URL(input); calls.push({ url: input, headers: Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>)) });
    const path = u.pathname.replace(SECRET, '{s}');
    const h = routes[path]; if (!h) return Response.json({ message: 'Not Found' }, { status: 404 });
    return h(u);
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
};
const game = (id: number, provider = 'pragmatic') => ({ id, name: `Juego ${id}`, translations: {}, cdn_image: null, source: null, provider: { name: provider, slug: provider }, brand: null, categories: [{ name: 'Slots', slug: 'slots' }], tags: [] });

test('Secret con formato inválido: se rechaza sin hacer ninguna petición', () => {
  const { fetchImpl, calls } = fake({});
  assert.throws(() => new AggregatorClient({ base: BASE, secret: 'no-es-uuid', fetchImpl }), /UUID/);
  assert.equal(calls.length, 0);
});

test('Catálogo: el secret va en la ruta, sin otras credenciales; juegos paginados hasta la última página', async () => {
  const { fetchImpl, calls } = fake({
    '/categories': () => Response.json({ data: [{ name: 'Slots', slug: 'slots' }] }),
    '/tags': () => Response.json({ data: [{ name: 'Nuevos', slug: 'new' }] }),
    '/{s}/providers': () => Response.json({ data: [{ name: 'Pragmatic', slug: 'pragmatic' }], pagination: { current_page: 1, total: 1, per_page: 50, total_pages: 1 } }),
    '/{s}/brands': () => Response.json({ data: [{ id: 9, name: 'Estudio', brand_id: 'est' }] }),
    '/{s}/games': (u) => { const p = Number(u.searchParams.get('page')); return Response.json({ data: p === 1 ? [game(1), game(2)] : [game(3)], pagination: { current_page: p, total: 3, per_page: 2, total_pages: 2 } }); },
  });
  const c = new AggregatorClient({ base: BASE, secret: SECRET, fetchImpl, pageSize: 2 });
  assert.deepEqual((await c.categories()).map((x) => x.slug), ['slots']);
  assert.deepEqual((await c.tags()).map((x) => x.slug), ['new']);
  assert.deepEqual((await c.providers()).map((x) => x.slug), ['pragmatic']);
  assert.deepEqual((await c.brands()).map((x) => x.brand_id), ['est']);
  const games = []; for await (const g of c.games()) games.push(g);
  assert.deepEqual(games.map((g) => g.id), [1, 2, 3]);
  assert.ok(calls.filter((x) => x.url.includes('/games')).every((x) => x.url.startsWith(`${BASE}/${SECRET}/games`)), 'el secret va en la ruta');
  assert.ok(calls.every((x) => !x.url.includes('/open')), 'no lanza juegos');
  assert.ok(calls.every((x) => Object.keys(x.headers).map((k) => k.toLowerCase()).sort().join() === 'accept'), 'solo la cabecera Accept: sin otras credenciales');
  assert.equal('open' in c, false, 'el conector es de solo lectura');
});

test('Errores: cliente no encontrado, límite de peticiones y red caída, sin exponer el secret', async () => {
  let n = 0;
  const { fetchImpl } = fake({
    '/{s}/providers': () => Response.json({ message: 'No query results for model [App\\Models\\Client].' }, { status: 404 }),
    '/{s}/brands': () => (++n === 1 ? new Response('{}', { status: 429, headers: { 'retry-after': '0' } }) : Response.json({ data: [] })),
  });
  const c = new AggregatorClient({ base: BASE, secret: SECRET, fetchImpl, sleep: async () => undefined });
  await assert.rejects(c.providers(), (e: unknown) => e instanceof AggregatorError && e.code === 'client_not_found' && !String(e.message).includes(SECRET) && /\{secret\}/.test(e.message));
  assert.deepEqual(await c.brands(), [], 'reintenta tras 429');
  const down = new AggregatorClient({ base: BASE, secret: SECRET, retries: 0, fetchImpl: (async (u: string) => { throw new Error(`connect ECONNREFUSED ${u}`); }) as unknown as typeof fetch });
  await assert.rejects(down.providers(), (e: unknown) => e instanceof AggregatorError && e.code === 'network' && !String(e.message).includes(SECRET));
});

test('Verificación de conexión: conteos y explicación cuando el cliente no tiene proveedores habilitados', async () => {
  const empty = fake({
    '/categories': () => Response.json({ data: [{ slug: 'slots', name: 'Slots' }] }),
    '/tags': () => Response.json({ data: [] }),
    '/{s}/providers': () => Response.json({ data: [] }),
    '/{s}/brands': () => Response.json({ data: [] }),
    '/{s}/games': () => Response.json({ data: [], pagination: { current_page: 1, total: 0, per_page: 50, total_pages: 1 } }),
  });
  const r = await checkAggregator(new AggregatorClient({ base: BASE, secret: SECRET, fetchImpl: empty.fetchImpl }));
  assert.equal(r.client_found, true);
  assert.deepEqual({ c: r.counts.categories, p: r.counts.providers, g: r.counts.games }, { c: 1, p: 0, g: 0 });
  assert.match(r.next_step ?? '', /proveedor/i);
  assert.ok(!JSON.stringify(r).includes(SECRET), 'el informe no contiene el secret');
  const notClient = () => Response.json({ message: 'No query results for model [App\\Models\\Client].' }, { status: 404 }); // respuesta real del servidor
  const missing = fake({ '/categories': () => Response.json({ data: [] }), '/tags': () => Response.json({ data: [] }), '/{s}/providers': notClient });
  const m = await checkAggregator(new AggregatorClient({ base: BASE, secret: SECRET, fetchImpl: missing.fetchImpl }));
  assert.equal(m.client_found, false);
  assert.match(m.next_step ?? '', /entorno|secret/i);
});
