/**
 * Fase 1b · Publicadores del bus para el relé del outbox (entrega al menos una vez).
 *
 * - `InMemoryPublisher`: envuelve el bus en memoria (pruebas, demo, un solo proceso).
 * - `NatsPublisher`: protocolo de texto de NATS sobre TCP, sin dependencias. Cada lote termina con PING y
 *   se da por publicado solo al recibir PONG (el servidor procesó los PUB anteriores en orden). Si la
 *   conexión cae o el servidor responde -ERR, el lote falla y el relé lo reintenta con espera creciente.
 *   Con JetStream, el sujeto `crm.events.canonical.<tenant>` se captura en un stream y los consumidores
 *   deduplican por `event_id` (cabecera Nats-Msg-Id).
 *
 * Kafka entra detrás de la misma interfaz cuando SS1 confirme el broker (ADR-360-04).
 */
import { connect, type Socket } from 'node:net';
import type { InMemoryBus } from './bus.ts';

export type OutMessage = { topic: string; key?: string | null; id: string; value: unknown };
export interface BusPublisher {
  readonly kind: string;
  publish(batch: OutMessage[]): Promise<void>;
  close?(): Promise<void>;
}

export class InMemoryPublisher implements BusPublisher {
  readonly kind = 'memory';
  #bus: InMemoryBus;
  constructor(bus: InMemoryBus) { this.#bus = bus; }
  async publish(batch: OutMessage[]) { for (const m of batch) this.#bus.publish(m.topic, m.value, m.key ?? undefined); }
}

export class NatsPublisher implements BusPublisher {
  readonly kind = 'nats';
  #host: string; #port: number; #timeoutMs: number; #name: string;
  #sock: Socket | null = null; #buf = ''; #waiters: { ok: () => void; fail: (e: Error) => void }[] = [];
  constructor(url: string, o: { timeoutMs?: number; name?: string } = {}) {
    const u = new URL(url);
    if (u.protocol !== 'nats:') throw new Error('URL del bus: nats://host:puerto');
    this.#host = u.hostname; this.#port = Number(u.port || 4222); this.#timeoutMs = o.timeoutMs ?? 5000; this.#name = o.name ?? 'ss1-crm';
  }
  #fail(e: Error) { const w = this.#waiters.splice(0); for (const x of w) x.fail(e); this.#sock?.destroy(); this.#sock = null; this.#buf = ''; }
  async #conn(): Promise<Socket> {
    if (this.#sock && !this.#sock.destroyed) return this.#sock;
    const s = connect({ host: this.#host, port: this.#port });
    s.setEncoding('utf8');
    await new Promise<void>((ok, fail) => {
      const t = setTimeout(() => fail(new Error('NATS: sin respuesta al conectar')), this.#timeoutMs);
      s.once('error', (e) => { clearTimeout(t); fail(e); });
      s.once('connect', () => { clearTimeout(t); ok(); });
    });
    s.on('data', (chunk: string) => {
      this.#buf += chunk;
      let i: number;
      while ((i = this.#buf.indexOf('\r\n')) >= 0) {
        const line = this.#buf.slice(0, i); this.#buf = this.#buf.slice(i + 2);
        if (line === 'PING') s.write('PONG\r\n');
        else if (line === 'PONG') this.#waiters.shift()?.ok();
        else if (line.startsWith('-ERR')) this.#fail(new Error(`NATS: ${line.slice(5).trim()}`));
        // INFO y +OK no requieren acción
      }
    });
    s.on('error', (e) => this.#fail(e));
    s.on('close', () => this.#fail(new Error('NATS: conexión cerrada')));
    s.write(`CONNECT ${JSON.stringify({ verbose: false, pedantic: false, name: this.#name, lang: 'node', version: '1', headers: true })}\r\n`);
    this.#sock = s;
    return s;
  }
  async publish(batch: OutMessage[]) {
    if (!batch.length) return;
    const s = await this.#conn();
    let out = '';
    for (const m of batch) {
      const body = JSON.stringify(m.value);
      const hdr = `NATS/1.0\r\nNats-Msg-Id: ${m.id}\r\n${m.key ? `Partition-Key: ${m.key}\r\n` : ''}\r\n`;
      out += `HPUB ${m.topic} ${Buffer.byteLength(hdr)} ${Buffer.byteLength(hdr) + Buffer.byteLength(body)}\r\n${hdr}${body}\r\n`;
    }
    const done = new Promise<void>((ok, fail) => {
      const t = setTimeout(() => fail(new Error('NATS: sin confirmación (PONG)')), this.#timeoutMs);
      this.#waiters.push({ ok: () => { clearTimeout(t); ok(); }, fail: (e) => { clearTimeout(t); fail(e); } });
    });
    s.write(out + 'PING\r\n');
    await done;
  }
  async close() { this.#sock?.end(); this.#sock = null; }
}

/** Publicador según configuración: CRM_BUS_URL=nats://… o, sin valor, el bus en memoria. */
export function publisherFromEnv(bus: InMemoryBus, url = process.env.CRM_BUS_URL): BusPublisher {
  return url ? new NatsPublisher(url) : new InMemoryPublisher(bus);
}
