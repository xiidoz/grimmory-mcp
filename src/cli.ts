/**
 * Grimmory MCP Server - Commands
 *
 * `login` signs in once in a terminal and stores the session, so that the server needs no password in the MCP
 * client's configuration; `logout` deletes it; `status` shows how the server signs in; `token` makes a token for the
 * HTTP server; `grants` lists and ends OAuth clients' grants. Without a command, index.ts serves MCP over stdio, and with `http` over HTTP (see http.ts). Prompts
 * and errors go to stderr, results to stdout.
 */

import { createInterface, type Interface } from 'node:readline';
import { Writable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import {
  ConfigurationError,
  GrimmoryClient,
  decodeJWTPayload,
  mergeHeaders,
  normaliseBaseUrl,
  parseHeaders,
  readClientConfig,
  readHeaderSettings,
  type ApiResponse,
} from './services/grimmory-client.js';
import {
  SessionFileError,
  SessionStore,
  defaultSessionFile,
  findSession,
  sameAccount,
  type SessionSource,
  type StoredSession,
} from './services/session-store.js';
import { newToken } from './http.js';
import { describeClient } from './oauth/grants.js';
import { GrantFileError, GrantStore } from './services/grant-store.js';
import { DEFAULT_SSO_PORT, SsoError, signInWithSso } from './services/sso.js';
import { describeSignInStatus } from './tools/sign-in.js';
import { setLogging } from './utils.js';

export const COMMANDS = ['login', 'logout', 'status', 'token', 'grants', 'help'] as const;
/** Where login --sso listens for the provider's answer; the image sets every address (see the README). */
export const SSO_LISTEN_ENV = 'GRIMMORY_MCP_SSO_LISTEN_ADDRESS';

const USAGE = `Usage: grimmory-mcp [command]

Without a command, the server serves MCP over stdio: MCP clients start it that way.

Commands:
  http       Serve MCP over HTTP at /mcp, for clients that cannot start the server. Needs a token
             in GRIMMORY_MCP_HTTP_TOKEN or GRIMMORY_MCP_HTTP_TOKEN_FILE, or GRIMMORY_MCP_PUBLIC_URL
             for clients that sign in with OAuth.
  token      Print a new random token for GRIMMORY_MCP_HTTP_TOKEN.
  grants     List the grants of OAuth clients: which client may act as which account.
               revoke <id>             end a grant; its client has to sign in again
  login      Sign in to Grimmory and store the session, so that the server needs no password.
               --sso                   through Grimmory's single sign-on provider, in the browser
                 --port <port>         the port the provider sends the browser back to
                                       (default ${DEFAULT_SSO_PORT})
                 --no-browser          print the provider's address instead of opening it
               --refresh-token         with a refresh token copied from Grimmory's web app
               --header "Name: value"  a header for a proxy in front of Grimmory, stored with
                                       the session; repeatable
  logout     Delete the stored session.
               --everywhere            first sign the account out at Grimmory, which ends all
                                       its sessions: the web app's and other programs' too
  status     Show how the server signs in, and whether that works.
  help       Show this text.

The commands read the server's settings: GRIMMORY_URL (asked for when not set), GRIMMORY_USERNAME,
GRIMMORY_HEADERS, GRIMMORY_MCP_SESSION_FILE and GRIMMORY_MCP_GRANTS_FILE. See the README.
`;

export interface CommandIo {
  input: NodeJS.ReadableStream & { isTTY?: boolean };
  output: NodeJS.WritableStream;
  errors: NodeJS.WritableStream;
  env: NodeJS.ProcessEnv;
}

/** A failure the command reports in its own words. */
class CommandError extends Error {}

/** Asks questions on stderr and reads the answers line by line; hidden answers are not echoed. */
class Prompter {
  private muted = false;
  private readonly rl: Interface;
  private readonly lines: AsyncIterator<string>;

  constructor(private readonly io: CommandIo) {
    const terminal = io.input.isTTY === true;
    const echo = new Writable({
      write: (chunk: Buffer, _encoding, done) => {
        if (!this.muted) io.errors.write(chunk);
        done();
      },
    });
    this.rl = createInterface({ input: io.input, output: echo, terminal });
    this.rl.on('SIGINT', () => {
      io.errors.write('\n');
      process.exit(130);
    });
    // Buffers the lines that arrive before they are asked for, as they do from a pipe.
    this.lines = this.rl[Symbol.asyncIterator]();
  }

  async ask(question: string, hidden = false): Promise<string> {
    if (this.io.input.isTTY) {
      // Through readline, which writes the question again when it redraws the line.
      this.rl.setPrompt(question);
      this.rl.prompt();
    } else {
      // A pipe may have ended, and closed readline, while its lines wait to be read.
      this.io.errors.write(question);
    }
    this.muted = hidden;
    try {
      const next = await this.lines.next();
      if (next.done) throw new CommandError('The input ended before an answer came.');
      return next.value;
    } finally {
      this.muted = false;
      // A terminal shows the answer and its line break, except for a hidden one; a pipe shows neither.
      if (hidden || !this.io.input.isTTY) this.io.errors.write('\n');
    }
  }

  close(): void {
    this.rl.close();
  }
}

function say(io: CommandIo, text: string): void {
  io.output.write(`${text}\n`);
}

function when(seconds: number | undefined): string {
  return seconds ? new Date(seconds * 1000).toISOString() : 'an unknown time';
}

async function askUrl(io: CommandIo, prompter: Prompter): Promise<string> {
  const url = io.env.GRIMMORY_URL?.trim() || (await prompter.ask("Grimmory's address: ")).trim();
  if (!url) throw new CommandError('No address given.');
  return normaliseBaseUrl(url);
}

function failed(result: ApiResponse<unknown>): never {
  throw new CommandError(result.success ? 'Unexpected answer.' : result.error);
}

async function login(args: string[], io: CommandIo, prompter: Prompter): Promise<number> {
  const { values } = parseArgs({
    args,
    options: {
      sso: { type: 'boolean' },
      port: { type: 'string' },
      'no-browser': { type: 'boolean' },
      'refresh-token': { type: 'boolean' },
      header: { type: 'string', multiple: true },
    },
    strict: true,
    allowPositionals: false,
  });
  if (values.sso && values['refresh-token']) throw new CommandError('Use --sso or --refresh-token, not both.');
  if (!values.sso && (values.port !== undefined || values['no-browser'])) {
    throw new CommandError('--port and --no-browser go with --sso.');
  }
  const port = values.port === undefined ? DEFAULT_SSO_PORT : Number(values.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new CommandError(`--port must be a port number, not "${values.port}".`);
  const url = await askUrl(io, prompter);
  const given = values.header ? parseHeaders(values.header.join('\n'), '--header') : {};
  const headers = mergeHeaders(readHeaderSettings(io.env), given);
  const store = new SessionStore(defaultSessionFile(io.env));

  let tokens: { accessToken: string; refreshToken: string } | null;
  let source: SessionSource;
  if (values.sso) {
    tokens = await signInWithSso({
      baseUrl: url,
      headers,
      port,
      listenAddress: io.env[SSO_LISTEN_ENV]?.trim() || '127.0.0.1',
      openBrowser: !values['no-browser'],
      tell: (text) => io.errors.write(`${text}\n`),
      askForAddress: (question) =>
        prompter.ask(question).catch((error: unknown) => (error instanceof CommandError ? undefined : Promise.reject(error))),
    });
    // The question for a pasted address may still stand on its line.
    if (io.input.isTTY) io.errors.write('\n');
    source = 'oidc';
  } else if (values['refresh-token']) {
    const token = (await prompter.ask("Refresh token from Grimmory's web app (refreshToken_Internal): ", true)).trim();
    const payload = decodeJWTPayload(token);
    if (!payload) throw new CommandError('That is not a token from Grimmory.');
    if (payload.exp * 1000 <= Date.now()) throw new CommandError(`This refresh token ended at ${when(payload.exp)}.`);
    const notBefore = typeof payload.nbf === 'number' ? payload.nbf * 1000 : 0;
    if (notBefore > Date.now()) {
      const seconds = Math.ceil((notBefore - Date.now()) / 1000);
      io.errors.write(`Grimmory accepts this token from ${when(payload.nbf as number)}: waiting ${seconds} seconds...\n`);
      await delay(notBefore - Date.now() + 1000);
    }
    const client = new GrimmoryClient({ baseUrl: url, headers });
    const result = await client.signInWithRefreshToken(token);
    if (!result.success) failed(result);
    tokens = client.tokens;
    source = 'refresh-token';
  } else {
    const fallback = io.env.GRIMMORY_USERNAME?.trim() || io.env.GRIMMORY_EMAIL?.trim();
    const username = (await prompter.ask(fallback ? `Username [${fallback}]: ` : 'Username: ')).trim() || fallback;
    if (!username) throw new CommandError('No username given.');
    const password = await prompter.ask('Password: ', true);
    if (!password) throw new CommandError('No password given.');
    const client = new GrimmoryClient({ baseUrl: url, username, password, headers });
    const result = await client.authenticate();
    if (!result.success) failed(result);
    tokens = client.tokens;
    source = 'password';
  }

  const username = tokens ? decodeJWTPayload(tokens.accessToken)?.sub : undefined;
  if (!tokens || !username) throw new CommandError('Grimmory signed in, but sent tokens this server cannot read.');
  const session: StoredSession = {
    url,
    username,
    source,
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    headers: given,
    updated: new Date().toISOString(),
  };
  await store.update((sessions) => ({
    sessions: [...sessions.filter((stored) => !sameAccount(stored, session)), session],
    result: undefined,
  }));

  say(io, `Signed in to ${url} as ${username}. The session is stored in ${store.file}.`);
  say(
    io,
    `It lasts until ${when(decodeJWTPayload(tokens.refreshToken)?.exp)}, and the server renews it whenever it uses it, ` +
      'so it ends only after 30 days without use.',
  );
  if (io.env.GRIMMORY_PASSWORD || io.env.GRIMMORY_PASSWORD_FILE) {
    say(io, 'GRIMMORY_PASSWORD or GRIMMORY_PASSWORD_FILE is set here: a server with that setting signs in with the password instead.');
  }
  return 0;
}

async function logout(args: string[], io: CommandIo, prompter: Prompter): Promise<number> {
  const { values } = parseArgs({ args, options: { everywhere: { type: 'boolean' } }, strict: true, allowPositionals: false });
  const url = await askUrl(io, prompter);
  const store = new SessionStore(defaultSessionFile(io.env));
  const username = io.env.GRIMMORY_USERNAME?.trim() || io.env.GRIMMORY_EMAIL?.trim() || undefined;
  const session = findSession(await store.read(), url, username, store.file);
  if (!session) {
    throw new CommandError(`No session${username ? ` for ${username}` : ''} at ${url} is stored in ${store.file}.`);
  }

  if (values.everywhere) {
    const client = new GrimmoryClient({
      baseUrl: url,
      username: session.username,
      headers: readHeaderSettings(io.env),
      sessionFile: store.file,
    });
    const signedIn = await client.authenticate();
    const signedOut = signedIn.success ? await client.post('auth/logout') : signedIn;
    if (!signedOut.success) {
      throw new CommandError(
        `${signedOut.error}\nGrimmory did not sign the account out, and the stored session is kept. Sign out in ` +
          "Grimmory's web app instead, or run logout without --everywhere to delete the stored session.",
      );
    }
  }

  await store.update((sessions) => ({
    sessions: sessions.filter((stored) => !sameAccount(stored, session)),
    result: undefined,
  }));
  if (values.everywhere) {
    say(
      io,
      `Signed ${session.username} out of ${url} everywhere: the web app and every other program have to sign in ` +
        `again. The stored session is deleted from ${store.file}.`,
    );
  } else {
    say(
      io,
      `Deleted the session stored for ${session.username} at ${url} from ${store.file}. Its refresh token stays valid ` +
        `at Grimmory until ${when(decodeJWTPayload(session.refreshToken)?.exp)}, but nothing holds it any more. To end ` +
        "every session of the account, sign out in Grimmory's web app.",
    );
  }
  return 0;
}

function token(args: string[], io: CommandIo): number {
  parseArgs({ args, options: {}, strict: true, allowPositionals: false });
  say(io, newToken());
  return 0;
}

async function grants(args: string[], io: CommandIo): Promise<number> {
  const { positionals } = parseArgs({ args, options: {}, strict: true, allowPositionals: true });
  const store = new GrantStore(GrantStore.defaultFile(io.env));
  if (positionals.length === 0) {
    const { grants: stored } = await store.read();
    if (stored.length === 0) {
      say(io, `No OAuth client holds a grant in ${store.file}.`);
      return 0;
    }
    for (const grant of stored) {
      say(
        io,
        `${grant.id}  ${describeClient(grant.client)}\n` +
          `    acts as ${grant.username} at ${grant.url}, allowed ${grant.access === 'read' ? 'reading only' : 'reading and changes'}\n` +
          `    signed in with ${grant.signedInWith === 'oidc' ? 'single sign-on' : 'a password'} at ${grant.created}, ` +
          `last used at ${grant.lastUsed}; lasts until ${grant.refreshToken.expires} unless the client uses it before then`,
      );
    }
    return 0;
  }
  const [action, id, ...rest] = positionals;
  if (action !== 'revoke' || id === undefined || rest.length > 0) {
    throw new CommandError('Use `grimmory-mcp grants` to list the grants, and `grimmory-mcp grants revoke <id>` to end one.');
  }
  const ended = await store.update((content) => {
    const grant = content.grants.find((candidate) => candidate.id === id);
    if (!grant) return { result: undefined };
    content.grants = content.grants.filter((candidate) => candidate !== grant);
    return { content, result: grant };
  });
  if (!ended) throw new CommandError(`${store.file} holds no grant ${id}. \`grimmory-mcp grants\` lists them.`);
  say(
    io,
    `Ended grant ${id}: ${describeClient(ended.client)} no longer acts as ${ended.username}, and has to sign in again. ` +
      'A server that serves these grants closes the streams the client has open within 30 seconds.',
  );
  return 0;
}

async function status(args: string[], io: CommandIo): Promise<number> {
  parseArgs({ args, options: {}, strict: true, allowPositionals: false });
  let client: GrimmoryClient;
  try {
    client = new GrimmoryClient(readClientConfig(io.env));
  } catch (error) {
    if (error instanceof ConfigurationError) client = GrimmoryClient.unusable(error.message);
    else throw error;
  }
  const result = await client.signInStatus();
  say(io, describeSignInStatus(result));
  return result.signedInAs ? 0 : 1;
}

/** Run a command and return its exit code: 0 on success, 1 on failure. */
export async function runCommand(command: string, args: string[], io: CommandIo): Promise<number> {
  setLogging(false);
  if (command === 'help' || command === '--help' || command === '-h') {
    io.output.write(USAGE);
    return 0;
  }
  if (!(COMMANDS as readonly string[]).includes(command)) {
    io.errors.write(`Unknown command "${command}".\n\n${USAGE}`);
    return 1;
  }
  const prompter = new Prompter(io);
  try {
    if (command === 'login') return await login(args, io, prompter);
    if (command === 'logout') return await logout(args, io, prompter);
    if (command === 'token') return token(args, io);
    if (command === 'grants') return await grants(args, io);
    return await status(args, io);
  } catch (error) {
    const known =
      error instanceof CommandError ||
      error instanceof ConfigurationError ||
      error instanceof SessionFileError ||
      error instanceof GrantFileError ||
      error instanceof SsoError ||
      (error as { code?: unknown }).code?.toString().startsWith('ERR_PARSE_ARGS');
    io.errors.write(`${known ? (error as Error).message : `Unexpected error: ${String(error)}`}\n`);
    if ((error as { code?: unknown }).code?.toString().startsWith('ERR_PARSE_ARGS')) io.errors.write(`\n${USAGE}`);
    return 1;
  } finally {
    prompter.close();
  }
}
