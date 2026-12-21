/**
 * Who sends a request, and how often they may fail. Behind a reverse proxy, every request comes from the proxy's
 * address; the server then reads the visitor's address from X-Forwarded-For, but only from the proxies named in
 * GRIMMORY_MCP_TRUSTED_PROXIES, since anyone else can write that header.
 */

import type { IncomingMessage } from 'node:http';
import { BlockList, isIP } from 'node:net';
import { ConfigurationError } from '../services/grimmory-client.js';

export const TRUSTED_PROXIES_ENV = 'GRIMMORY_MCP_TRUSTED_PROXIES';

const plain = (address: string) => address.replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, '');

/** The proxies in GRIMMORY_MCP_TRUSTED_PROXIES: addresses or networks such as 172.18.0.0/16, separated by commas. */
export function readTrustedProxies(text: string | undefined): BlockList | undefined {
  const entries = (text ?? '').split(',').map((entry) => entry.trim()).filter(Boolean);
  if (entries.length === 0) return undefined;
  const list = new BlockList();
  for (const entry of entries) {
    const [address = '', prefix, ...rest] = entry.split('/');
    const family = isIP(address);
    const bits = prefix === undefined ? undefined : /^\d{1,3}$/.test(prefix) ? Number(prefix) : NaN;
    if (family === 0 || rest.length > 0 || (bits !== undefined && !(bits <= (family === 4 ? 32 : 128)))) {
      throw new ConfigurationError(`${TRUSTED_PROXIES_ENV} names "${entry}", which is neither an address nor a network such as 172.18.0.0/16.`);
    }
    const type = family === 4 ? 'ipv4' : 'ipv6';
    if (bits === undefined) list.addAddress(address, type);
    else list.addSubnet(address, bits, type);
  }
  return list;
}

function trusted(list: BlockList | undefined, address: string): boolean {
  const family = isIP(address);
  return list !== undefined && family !== 0 && list.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

/** The visitor's address: the connection's, or, from a trusted proxy, the last one in X-Forwarded-For it did not add. */
export function visitorAddress(request: IncomingMessage, proxies: BlockList | undefined): string {
  let address = plain(request.socket.remoteAddress ?? 'unknown');
  if (!trusted(proxies, address)) return address;
  const header = request.headers['x-forwarded-for'];
  const hops = (Array.isArray(header) ? header.join(',') : (header ?? ''))
    .split(',')
    .map((hop) => plain(hop.trim()))
    .filter(Boolean);
  while (hops.length > 0 && trusted(proxies, address)) address = hops.pop()!;
  return address;
}

/** Counts attempts per visitor within a window: at most `max`. */
export class AttemptLimit {
  private readonly attempts = new Map<string, number[]>();

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
  ) {}

  private recent(key: string): number[] {
    const since = Date.now() - this.windowMs;
    const times = (this.attempts.get(key) ?? []).filter((time) => time > since);
    if (times.length > 0) this.attempts.set(key, times);
    else this.attempts.delete(key);
    return times;
  }

  /** When the visitor may try again, if they have used up their attempts. */
  blockedUntil(key: string): number | undefined {
    const times = this.recent(key);
    return times.length >= this.max ? times[times.length - this.max]! + this.windowMs : undefined;
  }

  record(key: string): void {
    this.attempts.set(key, [...this.recent(key), Date.now()]);
  }
}
