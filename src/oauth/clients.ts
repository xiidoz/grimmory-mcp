/**
 * OAuth clients: those named by a Client ID Metadata Document, whose client ID is the https address of a JSON
 * document that describes them, and those that registered with the server (RFC 7591).
 *
 * The server reads a metadata document only over https, never from a private, loopback or link-local address, which
 * it checks on the address it connects to, without following redirects, within 5 seconds and 64 KiB. It keeps a
 * document as long as its cache headers allow, at least 5 minutes and at most 24 hours.
 */

import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import type { ClientAuthMethod } from '../services/grant-store.js';

const FETCH_TIMEOUT_MS = 5_000;
const MAX_DOCUMENT_BYTES = 64 * 1024;
const MIN_CACHE_MS = 5 * 60_000;
const MAX_CACHE_MS = 24 * 60 * 60_000;
const MAX_NAME_LENGTH = 100;

/** A client, as the authorization endpoints check it. */
export interface OAuthClient {
  id: string;
  name: string;
  source: 'metadata-document' | 'registered';
  redirectUris: string[];
  authMethod: ClientAuthMethod;
  secretHash?: string;
}

/** A client the server cannot use, with what to tell the user. */
export class ClientError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ClientError';
  }
}

/** Addresses a metadata document is never read from. */
const PRIVATE = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  PRIVATE.addSubnet(network, prefix, 'ipv4');
}
for (const [network, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const) {
  PRIVATE.addSubnet(network, prefix, 'ipv6');
}

/** Whether an address is private, loopback, link-local or otherwise not on the internet. */
export function isPrivateAddress(address: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped) return PRIVATE.check(mapped[1]!, 'ipv4');
  const family = isIP(address);
  if (family === 0) return true;
  return PRIVATE.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '[::1]', 'localhost']);

/** Why a client may not use this redirect address, if it may not: it has to be https, or http on the loopback. */
export function redirectProblem(uri: string): string | undefined {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return `${JSON.stringify(uri)} is not an address`;
  }
  if (url.hash) return `${uri} has a fragment`;
  if (url.username || url.password) return `${uri} holds credentials`;
  if (url.protocol === 'https:') return undefined;
  if (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname)) return undefined;
  return `${uri} is neither https nor http on the loopback address`;
}

/** A name to show, from what a client says about itself. */
function cleanName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  // eslint-disable-next-line no-control-regex
  const name = value.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!name) return undefined;
  return name.length > MAX_NAME_LENGTH ? `${name.slice(0, MAX_NAME_LENGTH - 1)}…` : name;
}

/** How long a response's cache headers allow it to be kept, within the server's bounds. */
function cacheFor(headers: IncomingMessage['headers']): number {
  const control = String(headers['cache-control'] ?? '');
  const maxAge = /(?:^|,)\s*max-age\s*=\s*"?(\d+)"?/i.exec(control);
  const seconds = /no-store|no-cache/i.test(control) || !maxAge ? 0 : Number(maxAge[1]);
  return Math.min(MAX_CACHE_MS, Math.max(MIN_CACHE_MS, seconds * 1000));
}

export interface ClientMetadataReaderOptions {
  /** For tests: read documents over http from the loopback address too. */
  allowLoopback?: boolean;
}

export class ClientMetadataReader {
  private readonly cache = new Map<string, { client: OAuthClient; until: number }>();

  constructor(private readonly options: ClientMetadataReaderOptions = {}) {}

  /** Whether a client ID is the address of a metadata document. */
  isDocumentId(id: string): boolean {
    return id.startsWith('https://') || (this.options.allowLoopback === true && /^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(id));
  }

  /** The client a metadata document describes; throws a ClientError that says what is wrong. */
  async read(id: string): Promise<OAuthClient> {
    const cached = this.cache.get(id);
    if (cached && cached.until > Date.now()) return cached.client;
    const where = `The client's metadata document ${id}`;
    let url: URL;
    try {
      url = new URL(id);
    } catch {
      throw new ClientError(`The client ID ${JSON.stringify(id)} is not an address.`);
    }
    // The ID has to be in the form the address parser gives it: with no dot segments or other ways to spell it.
    if (url.href !== id || url.hash || url.username || url.password || url.pathname === '/') {
      throw new ClientError(`The client ID ${id} is not a valid address of a metadata document.`);
    }
    const { status, headers, body } = await this.fetch(url).catch((error: Error) => {
      throw new ClientError(`${where} could not be read: ${error.message}`);
    });
    if (status !== 200) throw new ClientError(`${where} could not be read: it answered ${status}.`);
    let document: Record<string, unknown>;
    try {
      document = JSON.parse(body) as Record<string, unknown>;
    } catch {
      throw new ClientError(`${where} is not JSON.`);
    }
    if (typeof document !== 'object' || document === null || Array.isArray(document)) throw new ClientError(`${where} is not a JSON object.`);
    if (document.client_id !== id) throw new ClientError(`${where} names another client ID: ${JSON.stringify(document.client_id)}.`);
    const name = cleanName(document.client_name);
    if (!name) throw new ClientError(`${where} gives no client_name.`);
    const redirectUris = document.redirect_uris;
    if (!Array.isArray(redirectUris) || redirectUris.length === 0 || !redirectUris.every((uri) => typeof uri === 'string')) {
      throw new ClientError(`${where} gives no redirect_uris.`);
    }
    const problem = redirectUris.map(redirectProblem).find(Boolean);
    if (problem) throw new ClientError(`${where} names a redirect address this server does not accept: ${problem}.`);
    const method = document.token_endpoint_auth_method ?? 'none';
    if (method !== 'none') {
      throw new ClientError(`${where} asks for client authentication by ${JSON.stringify(method)}, which this server does not offer.`);
    }
    const client: OAuthClient = { id, name, source: 'metadata-document', redirectUris, authMethod: 'none' };
    this.cache.set(id, { client, until: Date.now() + cacheFor(headers) });
    return client;
  }

  /** GET a document: no redirects, no private addresses, within the time and size limits. */
  private fetch(url: URL): Promise<{ status: number; headers: IncomingMessage['headers']; body: string }> {
    const loopback = this.options.allowLoopback === true && url.protocol === 'http:';
    if (!loopback && url.protocol !== 'https:') return Promise.reject(new Error('it is not an https address'));
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (!loopback && isIP(host) && isPrivateAddress(host)) return Promise.reject(new Error(`${host} is not an address on the internet`));
    const lookup: LookupFunction = (hostname, options, callback) => {
      dnsLookup(hostname, { all: true, family: options.family ?? 0 }, (error, addresses: LookupAddress[]) => {
        if (error) return callback(error, '', 0);
        const refused = loopback ? undefined : addresses.find((address) => isPrivateAddress(address.address));
        if (refused) return callback(new Error(`${hostname} resolves to ${refused.address}, which is not an address on the internet`), '', 0);
        if (options.all) return (callback as unknown as (error: null, addresses: LookupAddress[]) => void)(null, addresses);
        callback(null, addresses[0]!.address, addresses[0]!.family);
      });
    };
    const send = loopback ? httpRequest : httpsRequest;
    return new Promise((resolve, reject) => {
      const request = send(url, { method: 'GET', headers: { Accept: 'application/json' }, lookup, agent: false }, (response) => {
        const chunks: Buffer[] = [];
        let size = 0;
        response.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_DOCUMENT_BYTES) {
            request.destroy(new Error(`it is larger than ${MAX_DOCUMENT_BYTES / 1024} KiB`));
            return;
          }
          chunks.push(chunk);
        });
        response.on('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks).toString('utf8') }));
        response.on('error', reject);
      });
      const timer = setTimeout(() => request.destroy(new Error(`it did not answer within ${FETCH_TIMEOUT_MS / 1000} seconds`)), FETCH_TIMEOUT_MS);
      request.on('close', () => clearTimeout(timer));
      request.on('error', reject);
      request.end();
    });
  }
}

/** What a client asks for when it registers (RFC 7591), checked; throws a ClientError for invalid_client_metadata. */
export function readRegistration(body: unknown): { name: string; redirectUris: string[]; authMethod: ClientAuthMethod } {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new ClientError('The registration is not a JSON object.');
  const request = body as Record<string, unknown>;
  const redirectUris = request.redirect_uris;
  if (!Array.isArray(redirectUris) || redirectUris.length === 0 || !redirectUris.every((uri) => typeof uri === 'string')) {
    throw new ClientError('redirect_uris must list at least one address.');
  }
  const problem = redirectUris.map(redirectProblem).find(Boolean);
  if (problem) throw new ClientError(`This server accepts only https redirect addresses and http on the loopback address: ${problem}.`);
  const method = request.token_endpoint_auth_method ?? 'none';
  if (method !== 'none' && method !== 'client_secret_basic' && method !== 'client_secret_post') {
    throw new ClientError(`token_endpoint_auth_method ${JSON.stringify(method)} is not one this server offers: none, client_secret_basic, client_secret_post.`);
  }
  const grantTypes = request.grant_types ?? ['authorization_code'];
  if (!Array.isArray(grantTypes) || !grantTypes.includes('authorization_code') || grantTypes.some((type) => type !== 'authorization_code' && type !== 'refresh_token')) {
    throw new ClientError('grant_types must hold authorization_code, and may hold refresh_token; nothing else.');
  }
  const responseTypes = request.response_types ?? ['code'];
  if (!Array.isArray(responseTypes) || responseTypes.some((type) => type !== 'code')) throw new ClientError('response_types may hold only code.');
  return { name: cleanName(request.client_name) ?? 'Unnamed client', redirectUris, authMethod: method };
}
