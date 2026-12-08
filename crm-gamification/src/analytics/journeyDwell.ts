// Tiempo en cada paso de un recorrido, calculado con las trazas de las instancias: desde la primera llegada al paso
// hasta la primera traza de un paso distinto. Las instancias que siguen en el paso cuentan como «esperando ahora» y
// no entran en la mediana (su tiempo aún no termina). Las esperas configuradas («Espera») duran lo que se configuró:
// se muestran, pero no compiten por «paso más lento».
type T = { at: string; node: string };
export type Dwell = { n: number; waiting_now: number; median_ms: number | null; p90_ms: number | null };

export function stepDwell(instances: { status: string; trace: T[] }[], node: string): Dwell {
  const done: number[] = []; let waiting = 0;
  for (const i of instances) {
    const k = i.trace.findIndex((t) => t.node === node); if (k < 0) continue;
    const next = i.trace.slice(k + 1).find((t) => t.node !== node);
    if (next) done.push(Date.parse(next.at) - Date.parse(i.trace[k].at));
    else if (i.status === 'running' || i.status === 'waiting') waiting++;
  }
  done.sort((a, b) => a - b);
  const n = done.length;
  const median = n ? (n % 2 ? done[(n - 1) / 2] : (done[n / 2 - 1] + done[n / 2]) / 2) : null;
  const p90 = n ? done[Math.max(0, Math.ceil(0.9 * n) - 1)] : null;
  return { n, waiting_now: waiting, median_ms: median, p90_ms: p90 };
}

/** Paso con la mayor mediana entre los que tienen al menos 5 instancias que avanzaron; excluye esperas configuradas. */
export function longestDwell<S extends { node: string; type?: string; dwell?: Dwell }>(steps: S[], minN = 5): S | null {
  let best: S | null = null;
  for (const s of steps) {
    if (s.type === 'wait' || !s.dwell || s.dwell.n < minN || !s.dwell.median_ms) continue;
    if (!best || s.dwell.median_ms > (best.dwell!.median_ms ?? 0)) best = s;
  }
  return best;
}
