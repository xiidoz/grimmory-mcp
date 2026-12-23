#!/usr/bin/env node
/**
 * Smoke test of the built server, end to end: starts dist/index.js, or a Docker image, against a small fake
 * Grimmory on 127.0.0.1 and talks MCP to it over stdio, and over HTTP with `http`. Exits 1 if a check fails. Uses
 * only Node built-ins.
 *
 *   npm run build && node scripts/smoke.mjs
 *   SMOKE_IMAGE=grimmory-mcp node scripts/smoke.mjs
 *     runs `docker run -i --rm --network host ... grimmory-mcp` instead of node (Linux)
 *   SMOKE_IMAGE=grimmory-mcp SMOKE_DOCKER_HOST=host.docker.internal node scripts/smoke.mjs
 *     for Docker Desktop, where --network host does not reach this computer's 127.0.0.1
 *
 * The expected tool list comes from dist/lib.js, so build first in either mode. GRIMMORY_* settings of the shell
 * are dropped: the servers under test get only those for the fake.
 */

import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer, get, request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

// Before anything loads dist/: should importing it start the server, it finds no real Grimmory to sign in to, and
// every process started from here inherits the clean environment. This script sends HTTP requests only with Node's
// own client, to the servers under test; they run as child processes, with their own fetch.
for (const key of Object.keys(process.env)) {
  if (key.toUpperCase().startsWith('GRIMMORY_')) delete process.env[key];
}
globalThis.fetch = () => Promise.reject(new Error('the smoke test talks only to its fake Grimmory'));

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PACKAGE = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const SERVER_ENTRY = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const LIBRARY_ENTRY = new URL('../dist/lib.js', import.meta.url).href;

const IMAGE = process.env.SMOKE_IMAGE?.trim() || undefined;
const DOCKER_HOST = process.env.SMOKE_DOCKER_HOST?.trim() || undefined;

/** The whole run: a hung server must not hang CI. */
const TOTAL_LIMIT_MS = 120_000;
/** One answer from the server, including the start of a container. */
const REPLY_LIMIT_MS = 20_000;
/** How soon the server must exit once stdin is closed or SIGTERM sent. */
const EXIT_LIMIT_MS = 5_000;
/** tools/list requests of the flush check: each answer is about 30 KB, together far more than a pipe holds. */
const FLUSH_REQUESTS = 16;

const USERNAME = 'smoke';
const SSO_STATE = 'smoke-state';
/**
 * The sessions of this run, so that no server under test reads those of whoever runs it: the servers keep them in
 * session.json here, or in the image's /config, where this folder is mounted. The image's node user writes to it.
 */
const SESSION_DIR = mkdtempSync(join(tmpdir(), 'grimmory-mcp-smoke-'));
chmodSync(SESSION_DIR, 0o777);
const SESSION_FILE = join(SESSION_DIR, 'session.json');
const PASSWORD = 'smoke-password';
const LIBRARY_NAME = 'Smoke Test Library';
const INITIALIZE = {
  protocolVersion: '2025-06-18',
  capabilities: {},
  clientInfo: { name: 'grimmory-mcp-smoke', version: PACKAGE.version },
};
/** The _meta envelope a client of protocol version 2026-07-28 sends with every request, in place of initialize. */
const ENVELOPE = {
  'io.modelcontextprotocol/protocolVersion': '2026-07-28',
  'io.modelcontextprotocol/clientCapabilities': {},
  'io.modelcontextprotocol/clientInfo': INITIALIZE.clientInfo,
};

/** The skills the server must serve, as skills/ holds them; the image has a copy of its own. */
const SKILLS = readdirSync(new URL('../skills', import.meta.url));

/** What dist/lib.js must export. */
const LIBRARY_EXPORTS = [
  'createGrimmoryServer',
  'SERVER_NAME',
  'SERVER_VERSION',
  'GrimmoryClient',
  'ConfigurationError',
  'readClientConfig',
  'loadServedSkills',
  'ResponseFormatter',
  'parseToolNames',
  'parseReadOnly',
  'DISABLE_TOOLS_ENV',
  'READ_ONLY_ENV',
  'TESTED_GRIMMORY_VERSIONS',
];

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

let passed = 0;
let failed = 0;
const children = new Set();
/** Containers that may still exist. Killing a docker run client does not stop its container. */
const containers = new Set();

/**
 * Synchronous, so that it works right before process.exit too. Bounded, because it blocks the overall time limit:
 * a Docker daemon that stopped answering must end the run, not hang it.
 */
function removeContainer(name) {
  spawnSync('docker', ['rm', '-f', name], { stdio: 'ignore', timeout: 10_000, killSignal: 'SIGKILL' });
  containers.delete(name);
}

/** Kill every process this script started and remove the containers that may still run. */
function killAll() {
  for (const child of children) child.kill('SIGKILL');
  for (const name of containers) removeContainer(name);
}

function report(status, name, detail) {
  console.log(`${status.padEnd(4)}  ${name}${detail ? `: ${detail}` : ''}`);
}

/** Run one check: `fn` returns a detail for the report, or throws. */
async function check(name, fn) {
  try {
    report('ok', name, await fn());
    passed += 1;
    return true;
  } catch (error) {
    report('FAIL', name, error instanceof Error ? error.message : String(error));
    failed += 1;
    return false;
  }
}

const overall = setTimeout(() => {
  report('FAIL', 'time limit', `the smoke test did not finish within ${TOTAL_LIMIT_MS / 1000} s`);
  killAll();
  process.exit(1);
}, TOTAL_LIMIT_MS);

/** Wait for `promise`, failing with `message` after `ms` milliseconds. */
async function within(promise, ms, message) {
  let timer;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  try {
    return await Promise.race([promise, limit]);
  } finally {
    clearTimeout(timer);
  }
}

function describeExit(exit) {
  if (exit.error) return `could not start: ${exit.error.message}`;
  return exit.signal ? `signal ${exit.signal}` : `code ${exit.code}`;
}

function excerpt(text) {
  return JSON.stringify(text.length > 200 ? `${text.slice(0, 200)}…` : text);
}

// ---------------------------------------------------------------------------
// Fake Grimmory
// ---------------------------------------------------------------------------

/**
 * A JWT whose exp claim lies `seconds` ahead: the server reads the token's expiry from it, with 30 s to spare. Its
 * subject is the username, as in Grimmory's.
 */
function jwt(seconds) {
  const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const exp = Math.floor(Date.now() / 1000) + seconds;
  return `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub: USERNAME, exp })}.smoke`;
}

function sendJson(response, status, body) {
  const text = JSON.stringify(body);
  response.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) });
  response.end(text);
}

/** Grimmory's error body. */
function apiError(status, message) {
  return { status, message, timestamp: new Date().toISOString() };
}

/**
 * A fake Grimmory on 127.0.0.1 and a random port. It answers the sign-in the server sends at start (POST
 * /api/v1/auth/login with the username and password), GET /api/v1/users/me, which the server reads after it, and
 * GET /api/v1/libraries; everything else gets a JSON 404.
 *
 * @param {'accept' | 'refuse' | 'hold' | 'hold-libraries' | 'no-permissions'} mode accept the sign-in, answer it with
 *   401, or never answer it; hold-libraries accepts it and never answers GET /api/v1/libraries; no-permissions
 *   accepts it for an account without permissions, where the others sign in an admin
 */
async function startFake(mode) {
  const accessToken = jwt(7200);
  const requests = [];
  const listeners = new Set();
  const http = createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
      const body = Buffer.concat(chunks).toString('utf8');
      const recorded = { method: request.method, path, headers: request.headers, body };
      requests.push(recorded);
      for (const listener of listeners) listener(recorded);

      if (request.method === 'POST' && path === '/api/v1/auth/login') {
        if (mode === 'accept' || mode === 'hold-libraries' || mode === 'no-permissions') {
          // `expires` is what Grimmory sends; the server goes by the token's exp claim.
          sendJson(response, 200, { accessToken, refreshToken: jwt(86_400), expires: 7200, isDefaultPassword: false });
        } else if (mode === 'refuse') {
          sendJson(response, 401, apiError(401, 'Invalid username or password'));
        }
      } else if (request.method === 'GET' && path === '/api/v1/public-settings') {
        // Single sign-on, with the fake as its own provider, at the address the server reached it by.
        const issuerUri = `http://${request.headers.host}/dex`;
        sendJson(response, 200, { oidcEnabled: true, oidcProviderDetails: { providerName: 'Smoke', clientId: 'smoke', issuerUri } });
      } else if (request.method === 'GET' && path === '/dex/.well-known/openid-configuration') {
        sendJson(response, 200, { authorization_endpoint: `http://${request.headers.host}/dex/auth` });
      } else if (request.method === 'GET' && path === '/api/v1/auth/oidc/state') {
        sendJson(response, 200, { state: SSO_STATE });
      } else if (request.method === 'POST' && path === '/api/v1/auth/oidc/callback') {
        const { redirectUri } = JSON.parse(body);
        if (request.headers.origin && redirectUri.startsWith(`${request.headers.origin}/`)) {
          sendJson(response, 200, { accessToken, refreshToken: jwt(86_400), expires: 7200, isDefaultPassword: false });
        } else {
          sendJson(response, 400, apiError(400, 'Invalid redirect URI'));
        }
      } else if (request.method === 'GET' && path === '/api/v1/users/me') {
        sendJson(response, 200, {
          id: 1,
          username: USERNAME,
          permissions: { admin: mode !== 'no-permissions' },
          assignedLibraries: [{ id: 1, name: LIBRARY_NAME }],
        });
      } else if (request.method === 'GET' && path === '/api/v1/libraries') {
        if (mode !== 'hold-libraries') {
          sendJson(response, 200, [{ id: 1, name: LIBRARY_NAME, paths: [{ id: 1, path: '/books' }] }]);
        }
      } else {
        sendJson(response, 404, apiError(404, 'Resource not found.'));
      }
    });
  });
  await new Promise((resolve, reject) => {
    http.once('error', reject);
    http.listen(0, '127.0.0.1', resolve);
  });

  return {
    port: http.address().port,
    accessToken,
    requests,
    /** Resolves with the first request, past or future, that passes `test`. */
    waitFor(test) {
      const seen = requests.find(test);
      if (seen) return Promise.resolve(seen);
      return new Promise((resolve) => {
        const listener = (request) => {
          if (!test(request)) return;
          listeners.delete(listener);
          resolve(request);
        };
        listeners.add(listener);
      });
    },
    close() {
      http.closeAllConnections();
      return new Promise((resolve) => http.close(() => resolve()));
    },
  };
}

// ---------------------------------------------------------------------------
// The server under test, with a minimal JSON-RPC client on its stdio
// ---------------------------------------------------------------------------

function isJsonRpc(message) {
  if (!message || typeof message !== 'object' || Array.isArray(message) || message.jsonrpc !== '2.0') return false;
  if (typeof message.method === 'string') return true;
  const id = message.id;
  const validId = typeof id === 'number' || typeof id === 'string' || id === null;
  return validId && ('result' in message || 'error' in message);
}

/** Names the containers of this run. The pid alone may repeat: run in a container, this script may be pid 1. */
const RUN_ID = `${process.pid}-${randomBytes(4).toString('hex')}`;
let containerCount = 0;

class ServerProcess {
  /**
   * @param extraEnv further GRIMMORY_* settings for this server, such as GRIMMORY_MCP_READ_ONLY.
   * @param commandArgs a command, such as login, in place of serving MCP.
   * @param dockerArgs further options for docker run, such as a published port.
   */
  constructor(fake, extraEnv = {}, commandArgs = [], dockerArgs = []) {
    const host = IMAGE && DOCKER_HOST ? DOCKER_HOST : '127.0.0.1';
    // The only GRIMMORY_* settings: those of this shell are gone (see the top), and GRIMMORY_MCP_READ_ONLY and the
    // like would change the tool list.
    const env = {
      ...process.env,
      GRIMMORY_URL: `http://${host}:${fake.port}`,
      GRIMMORY_USERNAME: USERNAME,
      GRIMMORY_PASSWORD: PASSWORD,
      ...(IMAGE ? {} : { GRIMMORY_MCP_SESSION_FILE: SESSION_FILE }),
      ...extraEnv,
    };
    // Named, so that it can be removed: killing the docker run client leaves the container running.
    this.container = IMAGE ? `grimmory-mcp-smoke-${RUN_ID}-${++containerCount}` : undefined;
    const [command, args] = IMAGE
      ? [
          'docker',
          [
            'run',
            '-i',
            '--rm',
            ...(DOCKER_HOST ? [] : ['--network', 'host']),
            '-e',
            'GRIMMORY_URL',
            '-e',
            'GRIMMORY_USERNAME',
            '-e',
            'GRIMMORY_PASSWORD',
            ...Object.keys(extraEnv).flatMap((name) => ['-e', name]),
            '-v',
            `${SESSION_DIR}:/config`,
            ...dockerArgs,
            '--name',
            this.container,
            IMAGE,
            ...commandArgs,
          ],
        ]
      : [process.execPath, [SERVER_ENTRY, ...commandArgs]];

    this.child = spawn(command, args, { cwd: ROOT, env, stdio: 'pipe' });
    children.add(this.child);
    if (this.container) containers.add(this.container);
    this.stdout = '';
    this.stderr = '';
    this.lines = 0;
    this.invalid = [];
    this.unfinished = '';
    this.waiting = new Map();
    /** Every answer by its id. */
    this.answers = new Map();
    this.nextId = 1;

    this.exited = new Promise((resolve) => {
      this.child.once('exit', (code, signal) => resolve({ code, signal, at: Date.now() }));
      this.child.once('error', (error) => resolve({ code: null, signal: null, error, at: Date.now() }));
    });
    // A docker run client that ends without a signal leaves no container: it stopped, or never started.
    if (this.container) {
      void this.exited.then((exit) => exit.signal === null && containers.delete(this.container));
    }
    this.closed = new Promise((resolve) => {
      this.child.once('close', resolve);
      this.child.once('error', resolve);
    }).then(() => children.delete(this.child));

    this.child.stdin.on('error', () => {
      // The server may exit before it reads everything.
    });
    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', (text) => this.onStdout(text));
    this.child.stderr.setEncoding('utf8');
    this.child.stderr.on('data', (text) => {
      this.stderr += text;
    });
  }

  onStdout(text) {
    this.stdout += text;
    this.unfinished += text;
    let end;
    while ((end = this.unfinished.indexOf('\n')) !== -1) {
      const line = this.unfinished.slice(0, end).replace(/\r$/, '');
      this.unfinished = this.unfinished.slice(end + 1);
      this.onLine(line);
    }
  }

  onLine(line) {
    this.lines += 1;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      message = undefined;
    }
    if (!isJsonRpc(message)) {
      this.invalid.push(line);
      return;
    }
    if (typeof message.method === 'string') return;
    this.answers.set(message.id, message);
    if (this.waiting.has(message.id)) {
      this.waiting.get(message.id)(message);
      this.waiting.delete(message.id);
    }
  }

  send(message) {
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  /** Send a request and wait for its answer; an error answer throws. */
  async request(method, params) {
    const id = this.nextId++;
    const answer = new Promise((resolve) => this.waiting.set(id, resolve));
    this.send({ jsonrpc: '2.0', id, method, params });
    const message = await within(
      Promise.race([answer, this.exited.then((exit) => ({ exit }))]),
      REPLY_LIMIT_MS,
      `no answer to ${method} within ${REPLY_LIMIT_MS / 1000} s`,
    );
    if (message.exit) throw new Error(`the server exited (${describeExit(message.exit)}) before it answered ${method}`);
    if (message.error) throw new Error(`${method} answered with error ${message.error.code}: ${message.error.message}`);
    return message.result;
  }

  closeStdin() {
    this.child.stdin.end();
  }

  kill() {
    if (this.child.exitCode !== null || this.child.signalCode !== null) return;
    this.child.kill('SIGKILL');
    if (this.container && containers.has(this.container)) removeContainer(this.container);
  }

  /** Wait at most `ms` for the exit, then for the output to end; kills the process if it does not exit. */
  async waitExit(ms, since = Date.now()) {
    let timer;
    const exit = await Promise.race([
      this.exited,
      new Promise((resolve) => {
        timer = setTimeout(resolve, ms, null);
      }),
    ]);
    clearTimeout(timer);
    if (!exit) {
      this.kill();
      throw new Error(`still running ${ms / 1000} s later`);
    }
    if (exit.error) throw new Error(describeExit(exit));
    await within(this.closed, ms, 'its output did not end after it exited');
    return { ...exit, ms: exit.at - since };
  }

  /** Why stdout is not purely JSON-RPC 2.0 messages, one per line, or undefined. */
  stdoutProblem() {
    if (this.invalid.length > 0) return `a line that is not a JSON-RPC 2.0 message: ${excerpt(this.invalid[0])}`;
    if (this.unfinished) return `an unfinished last line: ${excerpt(this.unfinished)}`;
    return undefined;
  }

  showStderr() {
    const lines = this.stderr.trimEnd().split(/\r?\n/).filter(Boolean).slice(-20);
    if (lines.length > 0) console.log(lines.map((line) => `      | ${line}`).join('\n'));
  }
}

/** Start a fake Grimmory and the server, run `body`, and clean up; on a failure, show the server's stderr. */
async function withServer(mode, body, extraEnv) {
  const fake = await startFake(mode);
  const server = new ServerProcess(fake, extraEnv);
  const failedBefore = failed;
  try {
    await body(server, fake);
  } finally {
    server.kill();
    await server.closed;
    await fake.close();
    if (failed > failedBefore) server.showStderr();
  }
}

// ---------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------

/**
 * Every tool dist/lib.js registers, all on by default, those left on with GRIMMORY_MCP_READ_ONLY, and those that an
 * account without permissions is offered.
 */
async function expectedTools() {
  const lib = await import(LIBRARY_ENTRY);
  // Registration only keeps the client; it sends nothing.
  const client = new lib.GrimmoryClient({ baseUrl: 'http://127.0.0.1', username: USERNAME, password: PASSWORD });
  const { registered, permissions } = lib.createGrimmoryServer(client).tools;
  const { disabled } = lib.createGrimmoryServer(client, { readOnly: true }).tools;
  if (disabled.length === 0) throw new Error('read-only mode turns off no tool');
  if (permissions.size === 0) throw new Error('no tool needs a permission');
  return {
    all: registered,
    readOnly: registered.filter((name) => !disabled.includes(name)),
    withoutPermissions: registered.filter((name) => !permissions.has(name)),
  };
}

/** Every tool name tools/list returns, all pages. `params` go with each request, such as the 2026-07-28 envelope. */
async function listToolNames(server, params = {}) {
  const names = [];
  let cursor;
  do {
    const page = await server.request('tools/list', cursor === undefined ? params : { ...params, cursor });
    names.push(...page.tools.map((tool) => tool.name));
    cursor = page.nextCursor;
  } while (cursor !== undefined);
  return names;
}

/** Throw unless `names` holds each of `expected` exactly once and nothing else. */
function expectNames(names, expected) {
  const missing = expected.filter((name) => !names.includes(name));
  const extra = names.filter((name) => !expected.includes(name));
  const twice = names.filter((name, index) => names.indexOf(name) !== index);
  if (missing.length > 0 || extra.length > 0 || twice.length > 0) {
    const parts = [
      missing.length > 0 && `missing ${missing.join(', ')}`,
      extra.length > 0 && `not expected ${extra.join(', ')}`,
      twice.length > 0 && `listed twice ${twice.join(', ')}`,
    ];
    throw new Error(parts.filter(Boolean).join('; '));
  }
}

/** Throw unless the server lists every skill and hands out its file. `ask` sends a request and gives its result. */
async function expectSkills(ask) {
  const { skills } = await ask('skills/list', {});
  expectNames(skills.map((skill) => skill.frontmatter.name), SKILLS);
  for (const { uri, frontmatter } of skills) {
    const { contents } = await ask('resources/read', { uri });
    const file = readFileSync(new URL(`../skills/${frontmatter.name}/SKILL.md`, import.meta.url), 'utf8');
    if (contents?.[0]?.text !== file) throw new Error(`${uri} is not the file in skills/: ${excerpt(contents?.[0]?.text ?? '')}`);
  }
  return `all ${skills.length} skills, each as in skills/`;
}

/** Throw unless a grimmory_list_libraries result names the fake library. */
function expectLibraryListed(result) {
  const text = (result?.content ?? []).map((part) => part.text ?? '').join('\n');
  if (result?.isError) throw new Error(`the tool answered with an error: ${excerpt(text)}`);
  if (!text.includes(LIBRARY_NAME)) throw new Error(`the answer lacks the fake library: ${excerpt(text)}`);
}

/**
 * dist/lib.js prints nothing and starts nothing on import, and exports the API. Returns whether the import in a child
 * process passed: only then may this process import it.
 */
async function checkLibrary() {
  let imported = false;
  await check('library entry', async () => {
    const args = ['--input-type=module', '-e', 'await import(process.argv[1]);', LIBRARY_ENTRY];
    const child = spawn(process.execPath, args, { cwd: ROOT, stdio: 'pipe' });
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    const exit = await within(
      new Promise((resolve) => {
        child.once('close', (code, signal) => resolve({ code, signal }));
        child.once('error', (error) => resolve({ error }));
      }),
      REPLY_LIMIT_MS,
      'importing dist/lib.js keeps the process running',
    ).finally(() => child.kill('SIGKILL'));
    if (exit.code !== 0) throw new Error(`importing dist/lib.js failed (${describeExit(exit)}): ${excerpt(output)}`);
    if (output) throw new Error(`importing dist/lib.js printed ${excerpt(output)}`);
    imported = true;

    const lib = await import(LIBRARY_ENTRY);
    const missing = LIBRARY_EXPORTS.filter((name) => lib[name] === undefined);
    if (missing.length > 0) throw new Error(`dist/lib.js does not export ${missing.join(', ')}`);
    if (lib.SERVER_VERSION !== PACKAGE.version) {
      throw new Error(`SERVER_VERSION is ${lib.SERVER_VERSION}, package.json has ${PACKAGE.version}`);
    }
    return 'exports the API; the import prints nothing and leaves nothing running';
  });
  return imported;
}

async function checkCommandLineEntry() {
  await check('command-line entry', async () => {
    const first = readFileSync(SERVER_ENTRY, 'utf8').split(/\r?\n/, 1)[0];
    if (first !== '#!/usr/bin/env node') throw new Error(`dist/index.js starts with ${excerpt(first)}`);
    return 'dist/index.js starts with #!/usr/bin/env node';
  });
}

/** initialize, tools/list and tools/call, then closing stdin; stdout must hold only JSON-RPC 2.0 messages. */
async function checkSession(tools) {
  await withServer('accept', async (server, fake) => {
    // Sent at once: the server keeps what arrives during its sign-in and answers once it is connected.
    let answered = false;
    await check('initialize', async () => {
      const info = (await server.request('initialize', INITIALIZE))?.serverInfo ?? {};
      answered = true;
      if (info.name !== PACKAGE.name || info.version !== PACKAGE.version) {
        const expected = `${PACKAGE.name} ${PACKAGE.version}`;
        throw new Error(`serverInfo is ${info.name} ${info.version}, package.json has ${expected}`);
      }
      return `${info.name} ${info.version}`;
    });
    if (answered) {
      server.send({ jsonrpc: '2.0', method: 'notifications/initialized' });

      await check('tools/list', async () => {
        if (tools instanceof Error) throw new Error(`no expected tool list: ${tools.message}`);
        const names = await listToolNames(server);
        expectNames(names, tools.all);
        return `all ${names.length} tools`;
      });

      await check('skills/list and resources/read', () => expectSkills((method, params) => server.request(method, params)));

      await check('tools/call grimmory_list_libraries', async () => {
        expectLibraryListed(await server.request('tools/call', { name: 'grimmory_list_libraries', arguments: {} }));
        return 'lists the fake library';
      });

      await check('sign-in', async () => {
        const login = fake.requests.find((r) => r.method === 'POST' && r.path === '/api/v1/auth/login');
        if (!login) throw new Error('the server never signed in');
        let body;
        try {
          body = JSON.parse(login.body);
        } catch {
          body = undefined;
        }
        if (body?.username !== USERNAME || body?.password !== PASSWORD) {
          throw new Error(`the sign-in sent ${excerpt(login.body)}`);
        }
        const libraries = fake.requests.find((r) => r.method === 'GET' && r.path === '/api/v1/libraries');
        if (libraries?.headers.authorization !== `Bearer ${fake.accessToken}`) {
          throw new Error('GET /api/v1/libraries did not carry the access token');
        }
        return 'username and password to /api/v1/auth/login, then the access token';
      });

      await check('stdin closed', async () => {
        const since = Date.now();
        server.closeStdin();
        const exit = await server.waitExit(EXIT_LIMIT_MS, since);
        if (exit.code !== 0) throw new Error(`exited with ${describeExit(exit)}`);
        return `exit 0 after ${exit.ms} ms`;
      });
    }

    await check('stdout', async () => {
      server.kill();
      await server.closed;
      const problem = server.stdoutProblem();
      if (problem) throw new Error(problem);
      return `${server.lines} lines, each a JSON-RPC 2.0 message`;
    });
  });
}

/**
 * A client of protocol version 2026-07-28: server/discover, then tools/list and tools/call, each with the envelope.
 * The SDK's client opens only the 2025 way, so the messages are written out here.
 */
async function checkModernSession(tools) {
  await withServer('accept', async (server) => {
    let answered = false;
    await check('server/discover (2026-07-28)', async () => {
      const result = await server.request('server/discover', { _meta: ENVELOPE });
      answered = true;
      const versions = result?.supportedVersions;
      if (!versions?.includes('2026-07-28')) throw new Error(`supportedVersions is ${JSON.stringify(versions)}`);
      const info = result._meta?.['io.modelcontextprotocol/serverInfo'] ?? {};
      if (info.name !== PACKAGE.name || info.version !== PACKAGE.version) {
        const expected = `${PACKAGE.name} ${PACKAGE.version}`;
        throw new Error(`serverInfo is ${info.name} ${info.version}, package.json has ${expected}`);
      }
      return `${info.name} ${info.version}, versions ${versions.join(', ')}`;
    });
    if (!answered) return;
    await check('tools/list and tools/call (2026-07-28)', async () => {
      if (tools instanceof Error) throw new Error(`no expected tool list: ${tools.message}`);
      const names = await listToolNames(server, { _meta: ENVELOPE });
      expectNames(names, tools.all);
      const params = { name: 'grimmory_list_libraries', arguments: {}, _meta: ENVELOPE };
      expectLibraryListed(await server.request('tools/call', params));
      return `all ${names.length} tools; grimmory_list_libraries lists the fake library`;
    });
    await check('skills/list and resources/read (2026-07-28)', () =>
      expectSkills((method, params) => server.request(method, { ...params, _meta: ENVELOPE })),
    );
  });
}

/**
 * A client that asks server/discover and then opens with initialize after all gets a 2025 session. The SDK then
 * builds a second server, which must not log the tool count again.
 */
async function checkDiscoverThenInitialize() {
  await withServer('accept', async (server) => {
    await check('server/discover, then initialize', async () => {
      await server.request('server/discover', { _meta: ENVELOPE });
      const result = await server.request('initialize', INITIALIZE);
      if (result?.protocolVersion !== INITIALIZE.protocolVersion) {
        throw new Error(`initialize agreed on ${result?.protocolVersion}, not ${INITIALIZE.protocolVersion}`);
      }
      server.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
      expectLibraryListed(await server.request('tools/call', { name: 'grimmory_list_libraries', arguments: {} }));
      const logged = server.stderr.match(/tools registered/g)?.length ?? 0;
      if (logged !== 1) throw new Error(`the tool count was logged ${logged} times`);
      return `a ${result.protocolVersion} session; the tool count logged once`;
    });
  });
}

/**
 * GRIMMORY_MCP_READ_ONLY leaves only the read tools, and GRIMMORY_MCP_ENABLE_TOOLS, which no longer has an effect,
 * gets a note on stderr. Both are read by the command line only, so only this check sees them work end to end.
 */
async function checkReadOnly(tools) {
  const env = { GRIMMORY_MCP_READ_ONLY: 'true', GRIMMORY_MCP_ENABLE_TOOLS: 'update_rating' };
  await withServer(
    'accept',
    async (server) => {
      await check('read-only mode', async () => {
        if (tools instanceof Error) throw new Error(`no expected tool list: ${tools.message}`);
        await server.request('initialize', INITIALIZE);
        server.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
        const names = await listToolNames(server);
        expectNames(names, tools.readOnly);
        if (!server.stderr.includes('GRIMMORY_MCP_ENABLE_TOOLS has no effect any more')) {
          throw new Error('stderr has no note that GRIMMORY_MCP_ENABLE_TOOLS has no effect');
        }
        return `the ${names.length} read tools; a note on GRIMMORY_MCP_ENABLE_TOOLS`;
      });
    },
    env,
  );
}

/** The server signs in before it serves, so an account without permissions never sees the tools that need some. */
async function checkPermissions(tools) {
  await withServer('no-permissions', async (server) => {
    await check('tools by permissions', async () => {
      if (tools instanceof Error) throw new Error(`no expected tool list: ${tools.message}`);
      await server.request('initialize', INITIALIZE);
      server.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
      const names = await listToolNames(server);
      expectNames(names, tools.withoutPermissions);
      if (!server.stderr.includes('left out, since the account lacks their permissions')) {
        throw new Error('stderr does not say that tools were left out');
      }
      return `the ${names.length} tools that need no permission, from the first tools/list on`;
    });
  });
}

/**
 * Answers already written must arrive although the client closes stdin right away. On Linux and macOS Node writes to
 * a pipe asynchronously: while nothing reads them, the answers wait in the server's memory, and an exit that does not
 * wait for them cuts them off. On Windows pipe writes are synchronous, so this passes there either way.
 */
async function checkAnswersAtExit() {
  await withServer('accept', async (server) => {
    await check('answers written before stdin closed', async () => {
      await server.request('initialize', INITIALIZE);
      server.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
      const ids = [];
      for (let n = 0; n < FLUSH_REQUESTS; n += 1) {
        const id = server.nextId++;
        ids.push(id);
        server.send({ jsonrpc: '2.0', id, method: 'tools/list', params: {} });
      }
      // Deliberate pauses: the server writes its answers while nothing reads them, then stdin ends.
      server.child.stdout.pause();
      await delay(500);
      const since = Date.now();
      server.closeStdin();
      await delay(300);
      server.child.stdout.resume();
      const exit = await server.waitExit(EXIT_LIMIT_MS, since);
      const lost = ids.filter((id) => !server.answers.has(id));
      if (lost.length > 0) throw new Error(`${lost.length} of ${ids.length} tools/list answers did not arrive`);
      const wrong = ids.find((id) => !Array.isArray(server.answers.get(id).result?.tools));
      if (wrong !== undefined) {
        throw new Error(`tools/list answered ${excerpt(JSON.stringify(server.answers.get(wrong)))}`);
      }
      if (exit.code !== 0) throw new Error(`exited with ${describeExit(exit)}`);
      const problem = server.stdoutProblem();
      if (problem) throw new Error(`stdout has ${problem}`);
      const kilobytes = Math.round(Buffer.byteLength(server.stdout) / 1024);
      return `initialize and ${ids.length} tools/list answers, ${kilobytes} KB; exit 0 after ${exit.ms} ms`;
    });
  });
}

async function checkSigterm() {
  if (process.platform === 'win32') {
    report('skip', 'SIGTERM', 'Node cannot deliver SIGTERM gracefully on Windows');
    return;
  }
  await withServer('accept', async (server) => {
    await check('SIGTERM', async () => {
      // Once initialize is answered, the server is connected and its signal handlers are in place.
      await server.request('initialize', INITIALIZE);
      const since = Date.now();
      server.child.kill('SIGTERM');
      const exit = await server.waitExit(EXIT_LIMIT_MS, since);
      if (exit.code !== 0) throw new Error(`exited with ${describeExit(exit)}`);
      const problem = server.stdoutProblem();
      if (problem) throw new Error(`stdout has ${problem}`);
      return `exit 0 after ${exit.ms} ms`;
    });
  });
}

async function checkLeavingDuringSignIn() {
  await withServer('hold', async (server, fake) => {
    await check('stdin closed during sign-in', async () => {
      const signIn = await within(
        Promise.race([
          fake.waitFor((r) => r.method === 'POST' && r.path === '/api/v1/auth/login'),
          server.exited.then((exit) => ({ exit })),
        ]),
        REPLY_LIMIT_MS,
        `no sign-in within ${REPLY_LIMIT_MS / 1000} s`,
      );
      if (signIn.exit) throw new Error(`the server exited (${describeExit(signIn.exit)}) before it signed in`);
      const since = Date.now();
      server.closeStdin();
      const exit = await server.waitExit(EXIT_LIMIT_MS, since);
      if (exit.code !== 0) throw new Error(`exited with ${describeExit(exit)}`);
      if (server.stdout) throw new Error(`wrote to stdout: ${excerpt(server.stdout)}`);
      return `exit 0 after ${exit.ms} ms`;
    });
  });
}

/**
 * An idle server may exit by itself once stdin ends. This one waits for Grimmory, so only its stdin handlers end it.
 */
async function checkLeavingDuringToolCall() {
  await withServer('hold-libraries', async (server, fake) => {
    await check('stdin closed during a tool call', async () => {
      await server.request('initialize', INITIALIZE);
      server.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
      // Not server.request: the answer should never come.
      const id = server.nextId++;
      const answer = new Promise((resolve) => server.waiting.set(id, resolve));
      const params = { name: 'grimmory_list_libraries', arguments: {} };
      server.send({ jsonrpc: '2.0', id, method: 'tools/call', params });
      const call = await within(
        Promise.race([
          fake.waitFor((r) => r.method === 'GET' && r.path === '/api/v1/libraries'),
          server.exited.then((exit) => ({ exit })),
          answer.then((message) => ({ answer: message })),
        ]),
        REPLY_LIMIT_MS,
        `no GET /api/v1/libraries within ${REPLY_LIMIT_MS / 1000} s`,
      );
      if (call.exit) throw new Error(`the server exited (${describeExit(call.exit)}) before it called Grimmory`);
      if (call.answer) {
        throw new Error(`tools/call was answered before it reached Grimmory: ${excerpt(JSON.stringify(call.answer))}`);
      }
      const since = Date.now();
      server.closeStdin();
      const exit = await server.waitExit(EXIT_LIMIT_MS, since);
      if (exit.code !== 0) throw new Error(`exited with ${describeExit(exit)}`);
      const problem = server.stdoutProblem();
      if (problem) throw new Error(`stdout has ${problem}`);
      return `exit 0 after ${exit.ms} ms`;
    });
  });
}

/** Calls `name` without arguments and returns its text, which must be an error. */
async function expectToolError(server, name) {
  const result = await server.request('tools/call', { name, arguments: {} });
  const text = (result?.content ?? []).map((part) => part.text ?? '').join('\n');
  if (!result?.isError) throw new Error(`${name} answered without an error: ${excerpt(text)}`);
  return text;
}

/** A refused sign-in does not end the server: its tools answer with the reason, and it does not sign in again. */
async function checkRefusedSignIn() {
  await withServer('refuse', async (server, fake) => {
    await check('sign-in refused (401)', async () => {
      await server.request('initialize', INITIALIZE);
      server.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
      const first = await expectToolError(server, 'grimmory_list_libraries');
      if (!first.includes('Sign-in failed (401)')) throw new Error(`the tool does not give the reason: ${excerpt(first)}`);
      const second = await expectToolError(server, 'grimmory_list_libraries');
      if (!second.includes('at the earliest')) throw new Error(`the second call does not name the pause: ${excerpt(second)}`);
      const logins = fake.requests.filter((r) => r.method === 'POST' && r.path === '/api/v1/auth/login').length;
      if (logins !== 1) throw new Error(`${logins} sign-ins, not 1`);
      if (!server.stderr.includes('Sign-in failed (401)')) throw new Error('stderr does not give the reason');
      return 'the server stays up; its tools give the reason, and it signs in once';
    });
  });
}

/** Wrong settings do not end the server either: its tools name them, and it sends nothing. */
async function checkWrongSettings() {
  await withServer(
    'accept',
    async (server, fake) => {
      await check('settings wrong (no GRIMMORY_URL)', async () => {
        await server.request('initialize', INITIALIZE);
        server.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
        const text = await expectToolError(server, 'grimmory_list_libraries');
        if (!text.includes('GRIMMORY_URL')) throw new Error(`the tool does not name the setting: ${excerpt(text)}`);
        if (fake.requests.length > 0) throw new Error(`the server sent ${fake.requests.length} request(s) to Grimmory`);
        if (!server.stderr.includes('Missing required environment variables: GRIMMORY_URL')) {
          throw new Error('stderr does not name the setting');
        }
        return 'the server stays up; its tools name the setting, and it sends nothing';
      });
    },
    { GRIMMORY_URL: '' },
  );
}

/** login stores a session; a server without a password signs in with it; logout deletes it. */
async function checkStoredSession() {
  const fake = await startFake('accept');
  const started = [];
  const start = (command) => {
    const server = new ServerProcess(fake, { GRIMMORY_USERNAME: '', GRIMMORY_PASSWORD: '' }, command);
    started.push(server);
    return server;
  };
  const run = async (command, input) => {
    const server = start(command);
    server.child.stdin.end(input);
    const exit = await server.waitExit(REPLY_LIMIT_MS);
    if (exit.code !== 0) throw new Error(`${command[0]} exited with ${describeExit(exit)}: ${excerpt(server.stderr)}`);
    return server;
  };
  const logins = () => fake.requests.filter((r) => r.method === 'POST' && r.path === '/api/v1/auth/login').length;
  const failedBefore = failed;
  try {
    await check('login, then a server without a password, then logout', async () => {
      const login = await run(['login'], `${USERNAME}\n${PASSWORD}\n`);
      if (!login.stdout.includes(`as ${USERNAME}`)) throw new Error(`login printed ${excerpt(login.stdout)}`);
      if (!existsSync(SESSION_FILE)) throw new Error('login stored no session');

      const server = start([]);
      await server.request('initialize', INITIALIZE);
      server.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
      const result = await server.request('tools/call', { name: 'grimmory_list_libraries', arguments: {} });
      if (result.isError) throw new Error(`the tool failed: ${excerpt(result.content?.[0]?.text ?? '')}`);
      if (logins() !== 1) throw new Error('the server signed in itself instead of using the stored session');
      server.closeStdin();
      await server.waitExit(EXIT_LIMIT_MS);

      await run(['logout'], '');
      if (existsSync(SESSION_FILE)) throw new Error('logout left the session');
      return 'login stores the session; the server signs in with it; logout deletes it';
    });
  } finally {
    for (const server of started) {
      server.kill();
      await server.closed;
    }
    await fake.close();
    if (failed > failedBefore) for (const server of started) server.showStderr();
  }
}

/** A port no one listens on now. */
async function freePort() {
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

/** A GET with Node's own client: this script's fetch talks to nothing. */
function visit(url) {
  return new Promise((resolve, reject) => {
    get(url, (response) => {
      response.resume();
      response.on('end', () => resolve(response.statusCode));
    }).on('error', reject);
  });
}

/** login --sso: the provider's answer reaches the command's listener, in the image through a published port. */
async function checkSingleSignOn() {
  const fake = await startFake('accept');
  const port = await freePort();
  // On the host network, the container's listener is on the host already.
  const publish = IMAGE && DOCKER_HOST ? ['-p', `127.0.0.1:${port}:${port}`] : [];
  const login = new ServerProcess(fake, { GRIMMORY_USERNAME: '', GRIMMORY_PASSWORD: '' }, ['login', '--sso', '--no-browser', '--port', String(port)], publish);
  const failedBefore = failed;
  try {
    await check('login --sso', async () => {
      const address = await within(
        new Promise((resolve) => {
          const look = () => {
            const match = /^(http:\/\/\S+\/dex\/auth\?\S+)$/m.exec(login.stderr);
            if (match) resolve(new URL(match[1]));
            else setTimeout(look, 50);
          };
          look();
        }),
        REPLY_LIMIT_MS,
        `login printed no sign-in address: ${excerpt(login.stderr)}`,
      );
      const back = new URL(address.searchParams.get('redirect_uri'));
      if (back.href !== `http://127.0.0.1:${port}/oauth2-callback`) throw new Error(`the redirect address is ${back.href}`);
      back.searchParams.set('code', 'smoke-code');
      back.searchParams.set('state', SSO_STATE);
      const status = await visit(back.href);
      if (status !== 200) throw new Error(`the listener answered ${status}`);
      login.closeStdin();
      const exit = await login.waitExit(REPLY_LIMIT_MS);
      if (exit.code !== 0) throw new Error(`login --sso exited with ${describeExit(exit)}: ${excerpt(login.stderr)}`);
      if (!existsSync(SESSION_FILE)) throw new Error('login --sso stored no session');
      return `the provider's answer reached the listener on port ${port}, and the session is stored`;
    });
  } finally {
    login.kill();
    await login.closed;
    await fake.close();
    if (failed > failedBefore) login.showStderr();
  }
}

/** A request with Node's own client; resolves with the status, the headers and the body. */
function send(url, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const sent = httpRequest(url, { method, headers }, (response) => {
      let text = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => (text += chunk));
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: text }));
    });
    sent.on('error', reject);
    sent.end(body);
  });
}

/** The JSON-RPC answer in an HTTP answer: a JSON body, or the event of a stream that carries it. */
function rpcAnswer(answer, id) {
  if (!String(answer.headers['content-type']).startsWith('text/event-stream')) return JSON.parse(answer.body);
  for (const line of answer.body.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    const message = JSON.parse(line.slice(5));
    if (message.id === id) return message;
  }
  throw new Error(`no answer in the stream: ${excerpt(answer.body)}`);
}

/** `grimmory-mcp http` without a token does not start, and says how to make one. */
async function checkHttpWithoutToken() {
  const fake = await startFake('accept');
  const server = new ServerProcess(fake, {}, ['http']);
  try {
    await check('http without a token', async () => {
      const exit = await server.waitExit(REPLY_LIMIT_MS);
      if (exit.code !== 1) throw new Error(`exited with ${describeExit(exit)}`);
      if (!server.stderr.includes('grimmory-mcp token')) throw new Error(`stderr does not say how to make one: ${excerpt(server.stderr)}`);
      if (fake.requests.length > 0) throw new Error(`the server sent ${fake.requests.length} request(s) to Grimmory`);
      return 'exit 1 before signing in, naming `grimmory-mcp token`';
    });
  } finally {
    server.kill();
    await server.closed;
    await fake.close();
  }
}

/**
 * `grimmory-mcp http`, in the image through a published port: the health check, the token, a client of 2026-07-28
 * and one of 2025, and SIGTERM.
 */
async function checkHttp(tools) {
  const fake = await startFake('accept');
  const port = await freePort();
  const token = randomBytes(32).toString('base64url');
  // On the host network, the container listens on the host already.
  const publish = IMAGE && DOCKER_HOST ? ['-p', `127.0.0.1:${port}:${port}`] : [];
  const env = { GRIMMORY_MCP_HTTP_TOKEN: token, GRIMMORY_MCP_HTTP_PORT: String(port) };
  const server = new ServerProcess(fake, env, ['http'], publish);
  const base = `http://127.0.0.1:${port}`;
  let nextId = 1;
  const rpc = async (method, params, headers = {}) => {
    const id = nextId++;
    const answer = await send(`${base}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}`, ...headers },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    });
    if (answer.status !== 200) throw new Error(`${method} answered HTTP ${answer.status}: ${excerpt(answer.body)}`);
    const message = rpcAnswer(answer, id);
    if (message.error) throw new Error(`${method} answered with error ${message.error.code}: ${message.error.message}`);
    return message.result;
  };
  const modern = (method, params = {}) =>
    rpc(method, { ...params, _meta: ENVELOPE }, { 'Mcp-Protocol-Version': '2026-07-28', 'Mcp-Method': method, ...((params.name ?? params.uri) ? { 'Mcp-Name': params.name ?? params.uri } : {}) });
  const failedBefore = failed;
  try {
    let serving = false;
    await check('http: start and /health', async () => {
      await within(
        new Promise((resolve) => {
          const look = () => (/Serving MCP at /.test(server.stderr) ? resolve() : setTimeout(look, 50));
          look();
        }),
        REPLY_LIMIT_MS,
        `the server did not say where it serves: ${excerpt(server.stderr)}`,
      );
      const health = await send(`${base}/health`);
      if (health.status !== 200) throw new Error(`/health answered ${health.status}`);
      serving = true;
      return `serving on port ${port}; /health answers 200 without a token`;
    });
    if (!serving) return;
    await check('http: the token', async () => {
      const body = JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'initialize', params: INITIALIZE });
      const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
      const missing = await send(`${base}/mcp`, { method: 'POST', headers, body });
      const wrong = await send(`${base}/mcp`, { method: 'POST', headers: { ...headers, Authorization: 'Bearer wrong-token-0123456789-0123456789' }, body });
      if (missing.status !== 401 || wrong.status !== 401) throw new Error(`answered ${missing.status} without and ${wrong.status} with a wrong token`);
      if (!String(missing.headers['www-authenticate']).startsWith('Bearer')) throw new Error('no WWW-Authenticate: Bearer');
      if (server.stderr.includes(token)) throw new Error('the token is in the log');
      return '401 without the token and with a wrong one; the token is not logged';
    });
    await check('http: tools/list and tools/call (2026-07-28)', async () => {
      if (tools instanceof Error) throw new Error(`no expected tool list: ${tools.message}`);
      const discovered = await modern('server/discover');
      if (!discovered?.supportedVersions?.includes('2026-07-28')) throw new Error(`supportedVersions is ${JSON.stringify(discovered?.supportedVersions)}`);
      const names = [];
      let cursor;
      do {
        const page = await modern('tools/list', cursor === undefined ? {} : { cursor });
        names.push(...page.tools.map((tool) => tool.name));
        cursor = page.nextCursor;
      } while (cursor !== undefined);
      expectNames(names, tools.all);
      expectLibraryListed(await modern('tools/call', { name: 'grimmory_list_libraries', arguments: {} }));
      return `all ${names.length} tools; grimmory_list_libraries lists the fake library`;
    });
    await check('http: skills/list and resources/read (2026-07-28)', () => expectSkills(modern));
    await check('http: initialize and tools/call (2025)', async () => {
      const result = await rpc('initialize', INITIALIZE);
      if (result?.protocolVersion !== INITIALIZE.protocolVersion) throw new Error(`initialize agreed on ${result?.protocolVersion}`);
      const headers = { 'Mcp-Protocol-Version': INITIALIZE.protocolVersion };
      expectLibraryListed(await rpc('tools/call', { name: 'grimmory_list_libraries', arguments: {} }, headers));
      return `a ${result.protocolVersion} client without a session`;
    });
    if (process.platform === 'win32') {
      report('skip', 'http: SIGTERM', 'Node cannot deliver SIGTERM gracefully on Windows');
      return;
    }
    await check('http: SIGTERM', async () => {
      const since = Date.now();
      server.child.kill('SIGTERM');
      const exit = await server.waitExit(EXIT_LIMIT_MS, since);
      if (exit.code !== 0) throw new Error(`exited with ${describeExit(exit)}`);
      return `exit 0 after ${exit.ms} ms`;
    });
  } finally {
    server.kill();
    await server.closed;
    await fake.close();
    if (failed > failedBefore) server.showStderr();
  }
}

/**
 * `grimmory-mcp http` with OAuth and without a token: it starts without signing in, describes itself as an
 * authorization server, registers a client in the grants file, which the image keeps in /config, and shows the
 * sign-in page.
 */
async function checkHttpOAuth() {
  const fake = await startFake('accept');
  const port = await freePort();
  const publish = IMAGE && DOCKER_HOST ? ['-p', `127.0.0.1:${port}:${port}`] : [];
  const base = `http://127.0.0.1:${port}`;
  const server = new ServerProcess(fake, { GRIMMORY_MCP_PUBLIC_URL: base, GRIMMORY_MCP_HTTP_PORT: String(port) }, ['http'], publish);
  const failedBefore = failed;
  try {
    await check('http with OAuth: metadata, registration, the sign-in page and single sign-on', async () => {
      await within(
        new Promise((resolve) => {
          const look = () => (/Serving MCP at /.test(server.stderr) ? resolve() : setTimeout(look, 50));
          look();
        }),
        REPLY_LIMIT_MS,
        `the server did not say where it serves: ${excerpt(server.stderr)}`,
      );
      if (fake.requests.length > 0) throw new Error(`the server sent ${fake.requests.length} request(s) to Grimmory before any client signed in`);
      const metadata = JSON.parse((await send(`${base}/.well-known/oauth-authorization-server/mcp`)).body);
      if (metadata.issuer !== `${base}/mcp` || metadata.client_id_metadata_document_supported !== true) {
        throw new Error(`the metadata is ${excerpt(JSON.stringify(metadata))}`);
      }
      const resource = JSON.parse((await send(`${base}/.well-known/oauth-protected-resource/mcp`)).body);
      if (resource.resource !== `${base}/mcp`) throw new Error(`the resource metadata is ${excerpt(JSON.stringify(resource))}`);
      const refused = await send(`${base}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      if (refused.status !== 401 || !String(refused.headers['www-authenticate']).includes('resource_metadata=')) {
        throw new Error(`/mcp without a token answered ${refused.status}, ${refused.headers['www-authenticate']}`);
      }
      const registered = await send(`${base}/mcp/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ client_name: 'Smoke Client', redirect_uris: ['http://127.0.0.1:1/callback'] }),
      });
      if (registered.status !== 201) throw new Error(`registering answered ${registered.status}: ${excerpt(registered.body)}`);
      const clientId = JSON.parse(registered.body).client_id;
      const query = new URLSearchParams({
        response_type: 'code',
        client_id: clientId,
        redirect_uri: 'http://127.0.0.1:1/callback',
        code_challenge: randomBytes(32).toString('base64url'),
        code_challenge_method: 'S256',
      });
      const page = await send(`${base}/mcp/authorize?${query}`);
      if (page.status !== 200 || !page.body.includes('Smoke Client') || !page.body.includes('name="password"') || !page.body.includes('With Smoke')) {
        throw new Error(`the sign-in page answered ${page.status}: ${excerpt(page.body)}`);
      }
      // Single sign-on, with the fake as Grimmory's provider: the page sends the browser there, and the provider's
      // answer comes back to the callback in the same browser.
      const cookie = String(page.headers['set-cookie']?.[0] ?? '').split(';')[0];
      const field = (name) => new RegExp(`name="${name}" value="([^"]*)"`).exec(page.body)?.[1] ?? '';
      const started = await send(`${base}/mcp/authorize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookie, Origin: base },
        body: new URLSearchParams({ request: field('request'), csrf: field('csrf'), method: 'sso', access: 'read' }).toString(),
      });
      const provider = URL.parse(String(started.headers.location ?? ''));
      if (started.status !== 303 || provider?.pathname !== '/dex/auth' || provider.searchParams.get('redirect_uri') !== `${base}/mcp/oauth2-callback`) {
        throw new Error(`single sign-on answered ${started.status}, to ${started.headers.location}: ${excerpt(started.body)}`);
      }
      const back = await send(`${base}/mcp/oauth2-callback?${new URLSearchParams({ code: 'smoke-code', state: SSO_STATE })}`, { headers: { Cookie: cookie } });
      if (back.status !== 303 || !URL.parse(String(back.headers.location ?? ''))?.searchParams.get('code')) {
        throw new Error(`the provider's answer got ${back.status}: ${excerpt(back.body)}`);
      }
      return (
        'no sign-in at start; both metadata documents; 401 names the resource metadata; a client registers and gets its ' +
        'sign-in page; single sign-on through the provider and back'
      );
    });
  } finally {
    server.kill();
    await server.closed;
    await fake.close();
    if (failed > failedBefore) server.showStderr();
  }
}

// ---------------------------------------------------------------------------

const target = IMAGE
  ? `Docker image ${IMAGE}, ${DOCKER_HOST ? `Grimmory at ${DOCKER_HOST}` : 'with --network host'}`
  : `node dist/index.js on Node ${process.version}`;
console.log(`smoke: ${target}`);
try {
  // Imported into this process only once a child process has shown that the import starts nothing.
  const tools = (await checkLibrary())
    ? await expectedTools().catch((error) => (error instanceof Error ? error : new Error(String(error))))
    : new Error('dist/lib.js failed the library check');
  await checkCommandLineEntry();
  await checkSession(tools);
  await checkModernSession(tools);
  await checkDiscoverThenInitialize();
  await checkReadOnly(tools);
  await checkPermissions(tools);
  await checkAnswersAtExit();
  await checkSigterm();
  await checkLeavingDuringSignIn();
  await checkLeavingDuringToolCall();
  await checkRefusedSignIn();
  await checkWrongSettings();
  await checkStoredSession();
  await checkSingleSignOn();
  await checkHttpWithoutToken();
  await checkHttp(tools);
  await checkHttpOAuth();
} catch (error) {
  report('FAIL', 'smoke test', error instanceof Error ? (error.stack ?? error.message) : String(error));
  failed += 1;
} finally {
  clearTimeout(overall);
  killAll();
  rmSync(SESSION_DIR, { recursive: true, force: true });
}
console.log(failed > 0 ? `smoke: ${failed} of ${passed + failed} checks failed` : `smoke: all ${passed} checks passed`);
process.exit(failed > 0 ? 1 : 0);
