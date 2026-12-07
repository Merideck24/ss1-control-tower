/**
 * Verifica la conexión de SOLO LECTURA con el Aggregator de SS1 (catálogo de juegos). No lanza juegos.
 *
 *   SS1_AGGREGATOR_BASE=https://develop-api.syssoft1.com \
 *   SS1_AGGREGATOR_SECRET_FILE=/ruta/fuera/del/repo/aggregator_secret \
 *     npm run ss1:aggregator
 *
 * El secret se lee de SS1_AGGREGATOR_SECRET o de SS1_AGGREGATOR_SECRET_FILE (archivo fuera del repositorio), nunca
 * de argumentos, y no aparece en la salida.
 */
import { readFile } from 'node:fs/promises';
import { AggregatorClient, AggregatorError, checkAggregator } from '../src/integration/ss1Aggregator.ts';

const base = process.env.SS1_AGGREGATOR_BASE ?? 'https://develop-api.syssoft1.com';
const file = process.env.SS1_AGGREGATOR_SECRET_FILE;
const secret = (process.env.SS1_AGGREGATOR_SECRET ?? (file ? await readFile(file, 'utf8') : '')).trim();
if (!secret) { console.error('Falta SS1_AGGREGATOR_SECRET o SS1_AGGREGATOR_SECRET_FILE (la credencial va por el gestor de secretos, nunca en argumentos).'); process.exit(2); }
try {
  const report = await checkAggregator(new AggregatorClient({ base, secret }));
  console.log(JSON.stringify(report, null, 2));
  process.exit(report.client_found ? 0 : 1);
} catch (e) {
  console.error(e instanceof AggregatorError ? `${e.code}: ${e.message}` : String(e).split(secret).join('{secret}'));
  process.exit(1);
}
