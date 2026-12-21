// ============================================================================
// Grimmory MCP Server — Tokens that confirm a large write
// ============================================================================
//
// A large write first answers with what it would change and a token; the same call with the token makes the
// change. The token names the tool, a digest of the exact arguments, whose call it was and when it expires, and is
// signed with a secret that the server draws when it starts, so a token from before a restart is not valid.

import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { CONFIRM_TTL_MS } from './constants.js';

const SECRET = randomBytes(32);

/**
 * Whose calls are served: over HTTP, the OAuth grant of the request, so that one account's preview does not confirm
 * another's call. Empty for the server's own account.
 */
export const caller = new AsyncLocalStorage<string>();

/** The argument that carries the token. */
export const CONFIRM_ARGUMENT = 'confirm';

/** JSON with the keys of every object sorted, so that equal arguments give equal text. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** A digest of the arguments, leaving out the token itself. */
function digest(args: Record<string, unknown>): string {
  const { [CONFIRM_ARGUMENT]: _token, ...rest } = args;
  return createHash('sha256').update(canonicalJson(rest)).digest('base64url');
}

function sign(payload: string): Buffer {
  return createHmac('sha256', SECRET).update(payload).digest();
}

interface Payload {
  tool: string;
  args: string;
  /** The caller, when it is not the server's own account. */
  by?: string;
  expires: number;
}

/** A token for this call of the tool, and when it expires (milliseconds since the epoch). */
export function issueToken(tool: string, args: Record<string, unknown>): { token: string; expires: number } {
  const expires = Date.now() + CONFIRM_TTL_MS;
  const by = caller.getStore();
  const payload: Payload = { tool, args: digest(args), ...(by ? { by } : {}), expires };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return { token: `${encoded}.${sign(encoded).toString('base64url')}`, expires };
}

/**
 * Whether the token confirms this call: `valid`; `expired`; `other-caller` when it was issued to another OAuth grant or
 * to the server's own account; `other-call` when it was issued for another tool or other
 * arguments; `invalid` when this server did not issue it, for example before a restart.
 */
export function checkToken(
  tool: string,
  args: Record<string, unknown>,
  token: string,
): 'valid' | 'expired' | 'other-caller' | 'other-call' | 'invalid' {
  const [encoded, signature, ...rest] = token.split('.');
  if (!encoded || !signature || rest.length > 0) return 'invalid';
  const expected = sign(encoded);
  const given = Buffer.from(signature, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return 'invalid';
  let payload: Payload;
  try {
    payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as Payload;
  } catch {
    return 'invalid';
  }
  if ((payload.by ?? '') !== (caller.getStore() ?? '')) return 'other-caller';
  if (payload.tool !== tool || payload.args !== digest(args)) return 'other-call';
  return Date.now() >= payload.expires ? 'expired' : 'valid';
}
