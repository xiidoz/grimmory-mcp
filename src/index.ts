#!/usr/bin/env node
/**
 * Grimmory MCP Server - Command-line entry
 *
 * Signs in to Grimmory and serves MCP over stdio, or with `http` over HTTP (see http.ts). Everything this process
 * logs goes to stderr: over stdio, stdout carries the protocol. Programs that embed the server import lib.ts instead.
 * With another command, such as `login`, it runs that instead (see cli.ts).
 *
 * The server starts even when its settings are wrong or Grimmory refuses the sign-in: its tools then answer with the
 * reason, which the assistant can pass on, while a client shows little more than a stopped server.
 */

import { constants } from 'node:os';
import { PassThrough } from 'node:stream';
import { parseArgs } from 'node:util';
import type { McpServer } from '@modelcontextprotocol/server';
import { serveStdio, StdioServerTransport, type StdioServerHandle } from '@modelcontextprotocol/server/stdio';
import { runCommand } from './cli.js';
import { DISABLE_TOOLS_ENV, ENABLE_TOOLS_ENV, READ_ONLY_ENV, TESTED_GRIMMORY } from './constants.js';
import { readHttpSettings, startHttpServer, type HttpServer, type HttpSettings } from './http.js';
import { createGrimmoryServer } from './server.js';
import { ConfigurationError, GrimmoryClient, readClientConfig, type GrimmoryClientConfig } from './services/grimmory-client.js';
import { loadServedSkills } from './skills.js';
import { parseReadOnly, parseToolNames } from './tools/common.js';
import { logError, logInfo } from './utils.js';

/** How long shutdown waits for the MCP connection to close; the HTTP server gives running requests 5 seconds. */
const SHUTDOWN_TIMEOUT_MS = 2_000;
const HTTP_SHUTDOWN_TIMEOUT_MS = 7_000;

let connection: StdioServerHandle | undefined;
let httpServer: HttpServer | undefined;
let stopping = false;

/**
 * Close the connection, or the HTTP server, and exit 0, within the time limit. Closing aborts the signals of the
 * requests still running, and with them their requests to Grimmory; their answers are dropped. Answers already
 * written are sent first: on Linux and macOS, Node writes to a pipe asynchronously, and exiting would cut them off.
 */
function shutdown(reason: string): void {
  if (stopping) return;
  stopping = true;
  logInfo(`Shutting down: ${reason}`);
  const closed = (httpServer?.close() ?? connection?.close())?.catch((error: unknown) => {
    logError(`Closing the server failed: ${error instanceof Error ? error.message : String(error)}`);
  });
  const flushed = Promise.resolve(closed).then(() =>
    process.stdout.writableLength > 0
      ? new Promise<void>((resolve) => process.stdout.write('', () => resolve()))
      : undefined,
  );
  const timeLimit = new Promise<void>((resolve) => setTimeout(resolve, httpServer ? HTTP_SHUTDOWN_TIMEOUT_MS : SHUTDOWN_TIMEOUT_MS));
  void Promise.race([flushed, timeLimit]).then(() => process.exit(0));
}

/** The first SIGTERM or SIGINT shuts down; a second one exits at once, with the code the signal alone would give. */
function onSignal(signal: 'SIGTERM' | 'SIGINT'): void {
  if (stopping) process.exit(128 + constants.signals[signal]);
  shutdown(`received ${signal}`);
}

/**
 * Read stdin from the start, so that its end is noticed even during sign-in, before the SDK's stdio transport exists.
 * The transport reads the returned stream, which keeps what the client sends meanwhile.
 */
function watchStdin(): PassThrough {
  const input = new PassThrough();
  process.stdin.on('end', () => shutdown('stdin closed'));
  process.stdin.on('close', () => shutdown('stdin closed'));
  process.stdin.on('error', (error) => shutdown(`stdin failed: ${error.message}`));
  process.stdin.pipe(input);
  return input;
}

/** Serve MCP over stdio, or over HTTP with `http`: `args` are the command's, which takes none. */
async function main(transport: 'stdio' | 'http', args: string[] = []) {
  // Before the sign-in, so that a client that leaves during it ends the process too.
  process.on('SIGTERM', () => onSignal('SIGTERM'));
  process.on('SIGINT', () => onSignal('SIGINT'));
  // Logging is best effort: a client that closed stderr must not turn a log line into a crash.
  process.stderr.on('error', () => undefined);
  let input: PassThrough | undefined;
  let httpSettings: HttpSettings | undefined;
  if (transport === 'stdio') {
    process.stdout.on('error', (error: Error) => shutdown(`stdout failed: ${error.message}`));
    input = watchStdin();
  } else {
    // Unlike stdio, HTTP does not start without its token: a person or Docker starts it, and reads the log.
    parseArgs({ args, options: {}, strict: true, allowPositionals: false });
    httpSettings = readHttpSettings();
  }

  // Wrong settings do not end the server: every tool answers with them instead. A misspelt read-only switch leaves
  // only the read tools listed.
  const problems: string[] = [];
  const setting = <T>(read: () => T, fallback: T): T => {
    try {
      return read();
    } catch (error) {
      if (!(error instanceof ConfigurationError)) throw error;
      logError(error.message);
      problems.push(error.message);
      return fallback;
    }
  };
  const config = setting<GrimmoryClientConfig | undefined>(() => readClientConfig(), undefined);
  const readOnly = setting(() => parseReadOnly(process.env[READ_ONLY_ENV]), true);
  const client = config && problems.length === 0 ? new GrimmoryClient(config) : GrimmoryClient.unusable(problems.join(' '));

  const disabled = parseToolNames(process.env[DISABLE_TOOLS_ENV]);
  if (process.env[ENABLE_TOOLS_ENV]?.trim()) {
    logInfo(
      `${ENABLE_TOOLS_ENV} has no effect any more: every tool is on. Turn tools off by name with ` +
        `${DISABLE_TOOLS_ENV}, or all write tools with ${READ_ONLY_ENV}=true.`,
    );
  }

  if (problems.length > 0) {
    logInfo('The server starts anyway: every tool answers with the reason, until the settings are fixed and the server restarted.');
  } else if (httpSettings && httpSettings.token === undefined) {
    // Without a token of its own, every client signs in with OAuth, and acts as the account it signed in with.
    logInfo('No account of its own: without a token, only clients that signed in with OAuth get in.');
  } else {
    const authResult = await client.authenticate();
    if (stopping) return;
    // The client has logged why. A refused password waits out its pause; otherwise the next tool call tries again.
    if (!authResult.success) logInfo('The server starts anyway: its tools answer with the reason until a sign-in works.');
  }

  const skills = await loadServedSkills();

  // Over stdio, the SDK builds a server when the client's first message arrives, and builds a second one when a client
  // asks server/discover and then opens with initialize after all. The first one is built here, for the log line; over
  // HTTP, every request gets one of its own.
  const created = createGrimmoryServer(client, { readOnly, disabled, skills });
  const { tools } = created;
  const unknown = [...disabled].filter((name) => !tools.registered.includes(name));
  if (unknown.length > 0) logInfo(`${DISABLE_TOOLS_ENV} ignores ${unknown.join(', ')}: there is no such tool.`);
  const active = tools.registered.length - tools.disabled.length - tools.unpermitted.length;
  const by = [readOnly && READ_ONLY_ENV, disabled.size > 0 && DISABLE_TOOLS_ENV].filter(Boolean).join(' and ');
  logInfo(
    `${active} tools registered` +
      (tools.disabled.length ? `; ${tools.disabled.length} turned off by ${by}` : '') +
      (tools.unpermitted.length ? `; ${tools.unpermitted.length} left out, since the account lacks their permissions` : '') +
      `. Tested with Grimmory ${TESTED_GRIMMORY}.`,
  );

  if (httpSettings) {
    httpServer = await startHttpServer({ client, readOnly, disabled, skills, settings: httpSettings });
    logInfo(`Serving MCP at ${httpServer.url}`);
    return;
  }

  let unused: McpServer | undefined = created.server;
  const nextServer = (): McpServer => {
    const server = unused ?? createGrimmoryServer(client, { readOnly, disabled, skills }).server;
    unused = undefined;
    return server;
  };
  connection = serveStdio(nextServer, {
    transport: new StdioServerTransport(input, process.stdout),
    onerror: (error) => logError(`MCP connection: ${error.message}`),
  });

  logInfo('Server ready');
}

const [command, ...commandArgs] = process.argv.slice(2);
if (command === undefined || command === 'http') {
  main(command === 'http' ? 'http' : 'stdio', commandArgs).catch((error) => {
    const known = error instanceof ConfigurationError || (error as { code?: unknown }).code?.toString().startsWith('ERR_PARSE_ARGS');
    logError(known ? (error as Error).message : `Fatal error: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
} else {
  const io = { input: process.stdin, output: process.stdout, errors: process.stderr, env: process.env };
  void runCommand(command, commandArgs, io).then((code) => {
    // Exits once the output is written: idle connections to Grimmory would keep the process up for seconds.
    process.stdout.write('', () => process.exit(code));
  });
}
