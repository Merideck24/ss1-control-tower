/**
 * Conector de SOLO LECTURA al Aggregator de SS1 (catálogo de juegos), según
 * https://develop-api.syssoft1.com/docs/integration: categorías y etiquetas (globales), y proveedores, marcas y
 * juegos del cliente con el secret (UUID) en la ruta `/{secret}/…`. No usa cabeceras de autenticación.
 *
 * Deliberadamente NO implementa `GET /{secret}/open`: lanzar un juego crea o actualiza jugadores en SS1, y el CRM
 * solo necesita el catálogo (nombres, proveedores y categorías para misiones y para etiquetar la actividad).
 * El secret se trata como contraseña: nunca aparece en mensajes de error ni en informes.
 */
export type CatalogItem = { name: string; slug: string; [k: string]: unknown };
export type Brand = { id: number; name: string; brand_id: string; [k: string]: unknown };
export type Game = { id: number; name: string; provider: { name: string; slug: string } | null; brand: { id: number; name: string; brand_id: string } | null; categories: CatalogItem[]; tags: CatalogItem[]; [k: string]: unknown };
export type AggregatorErrorCode = 'client_not_found' | 'invalid' | 'forbidden' | 'rate_limited' | 'upstream' | 'network';

export class AggregatorError extends Error {
  code: AggregatorErrorCode; status: number;
  constructor(code: AggregatorErrorCode, status: number, message: string) { super(message); this.code = code; this.status = status; }
}

export type AggregatorOptions = { base: string; secret: string; fetchImpl?: typeof fetch; timeoutMs?: number; retries?: number; pageSize?: number; sleep?: (ms: number) => Promise<void> };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class AggregatorClient {
  readonly base: string;
  #secret: string;
  #o: Required<Omit<AggregatorOptions, 'base' | 'secret'>>;
  requests = 0;

  constructor(o: AggregatorOptions) {
    if (!UUID.test(o.secret ?? '')) throw new Error('El secret del cliente del Aggregator debe ser un UUID.');
    this.base = o.base.replace(/\/+$/, '');
    this.#secret = o.secret;
    this.#o = { fetchImpl: fetch, timeoutMs: 15_000, retries: 3, pageSize: 100, sleep: (ms) => new Promise((r) => setTimeout(r, ms)), ...Object.fromEntries(Object.entries(o).filter(([k, v]) => v !== undefined && k !== 'base' && k !== 'secret')) } as Required<Omit<AggregatorOptions, 'base' | 'secret'>>;
  }

  #redact(s: string) { return s.split(this.#secret).join('{secret}'); }

  async #get(path: string, query: Record<string, string | number> = {}): Promise<Record<string, unknown>> {
    const url = new URL(this.base + path.replace('{secret}', this.#secret));
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, String(v));
    const shown = this.#redact(url.pathname);
    for (let attempt = 0; ; attempt++) {
      this.requests++;
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), this.#o.timeoutMs);
      let res: Response | undefined;
      try {
        res = await this.#o.fetchImpl(url.toString(), { headers: { accept: 'application/json' }, signal: ctl.signal });
      } catch (e) {
        if (attempt >= this.#o.retries) throw new AggregatorError('network', 0, `Sin conexión con el Aggregator (${shown}): ${this.#redact((e as Error).message)}`);
      } finally { clearTimeout(timer); }
      if (res) {
        if (res.ok) return (await res.json()) as Record<string, unknown>;
        const body = (await res.json().catch(() => ({}))) as { message?: string };
        const msg = this.#redact(String(body.message ?? ''));
        if (res.status === 404) throw new AggregatorError(/Client/.test(msg) ? 'client_not_found' : 'invalid', 404, `404 ${shown}: ${msg || 'no encontrado'}`);
        if (res.status === 422) throw new AggregatorError('invalid', 422, `422 ${shown}: ${msg}`);
        if (res.status === 401 || res.status === 403) throw new AggregatorError('forbidden', res.status, `${res.status} ${shown}: ${msg}`);
        if (attempt >= this.#o.retries) throw new AggregatorError(res.status === 429 ? 'rate_limited' : 'upstream', res.status, `${res.status} ${shown} tras ${attempt + 1} intentos`);
      }
      const retryAfter = Number(res?.headers.get('retry-after'));
      await this.#o.sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 500 * 2 ** attempt);
    }
  }

  async #list<T>(path: string): Promise<T[]> { const b = await this.#get(path); return (Array.isArray(b.data) ? b.data : []) as T[]; }

  categories() { return this.#list<CatalogItem>('/categories'); }
  tags() { return this.#list<CatalogItem>('/tags'); }
  providers() { return this.#list<CatalogItem>('/{secret}/providers'); }
  brands() { return this.#list<Brand>('/{secret}/brands'); }

  /** Juegos del cliente, página por página (tope de seguridad de páginas). */
  async *games(filters: Record<string, string> = {}, maxPages = 500): AsyncGenerator<Game> {
    for (let page = 1; page <= maxPages; page++) {
      const b = await this.#get('/{secret}/games', { ...filters, per_page: this.#o.pageSize, page });
      const rows = (Array.isArray(b.data) ? b.data : []) as Game[];
      for (const g of rows) yield g;
      const last = Number((b.pagination as { total_pages?: number } | undefined)?.total_pages ?? page);
      if (rows.length === 0 || page >= last) return;
    }
  }

  /** Total de juegos según la paginación, con una sola petición. */
  async gameCount(): Promise<number> {
    const b = await this.#get('/{secret}/games', { per_page: 1, page: 1 });
    return Number((b.pagination as { total?: number } | undefined)?.total ?? (Array.isArray(b.data) ? b.data.length : 0));
  }
}

export type AggregatorCheck = {
  base: string; checked_at: string; client_found: boolean;
  counts: { categories: number; tags: number; providers: number; brands: number; games: number };
  providers: string[]; next_step?: string; error?: string;
};

/** Verifica la conexión sin lanzar juegos ni escribir nada. El informe no contiene el secret. */
export async function checkAggregator(c: AggregatorClient, now = () => new Date().toISOString()): Promise<AggregatorCheck> {
  const r: AggregatorCheck = { base: c.base, checked_at: now(), client_found: false, counts: { categories: 0, tags: 0, providers: 0, brands: 0, games: 0 }, providers: [] };
  r.counts.categories = (await c.categories()).length;
  r.counts.tags = (await c.tags()).length;
  try {
    const providers = await c.providers();
    r.client_found = true;
    r.counts.providers = providers.length; r.providers = providers.map((p) => p.slug);
    r.counts.brands = (await c.brands()).length;
    r.counts.games = await c.gameCount();
    if (!providers.length) r.next_step = 'El cliente existe pero no tiene proveedores habilitados: pide a SS1 que conecte al menos un proveedor a este cliente para ver juegos.';
    else if (!r.counts.games) r.next_step = 'Hay proveedores habilitados pero ningún juego activo para este cliente: revisa juegos bloqueados o inactivos con SS1.';
  } catch (e) {
    if (!(e instanceof AggregatorError) || e.code !== 'client_not_found') throw e;
    r.error = e.message;
    r.next_step = 'El servidor no reconoce el secret: confirma con SS1 a qué entorno (URL base) pertenece este secret.';
  }
  return r;
}
