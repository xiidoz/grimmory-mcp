#!/usr/bin/env node
/**
 * Grimmory MCP Server - Command-line entry
 *
 * Signs in to Grimmory and serves MCP over stdio. Everything this process logs goes to stderr: stdout carries the
 * protocol. Programs that embed the server import lib.ts instead.
 */

import { constants } from 'node:os';
import { PassThrough } from 'node:stream';
import type { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { DISABLE_TOOLS_ENV, ENABLE_TOOLS_ENV, READ_ONLY_ENV, TESTED_GRIMMORY_VERSION } from './constants.js';
import { createGrimmoryServer } from './server.js';
import { ConfigurationError, GrimmoryClient } from './services/grimmory-client.js';
import { parseReadOnly, parseToolNames } from './tools/common.js';
import { logError, logInfo } from './utils.js';

/** How long shutdown waits for the MCP server to close. */
const SHUTDOWN_TIMEOUT_MS = 2_000;

let server: McpServer | undefined;
let stopping = false;

/**
 * Close the server and exit 0, within SHUTDOWN_TIMEOUT_MS. Closing aborts the signals of the requests still running,
 * and with them their requests to Grimmory; their answers are dropped. Answers already written are sent first: on
 * Linux and macOS, Node writes to a pipe asynchronously, and exiting would cut them off.
 */
function shutdown(reason: string): void {
  if (stopping) return;
  stopping = true;
  logInfo(`Shutting down: ${reason}`);
  const closed = server?.close().catch((error: unknown) => {
    logError(`Closing the server failed: ${error instanceof Error ? error.message : String(error)}`);
  });
  const flushed = Promise.resolve(closed).then(() =>
    process.stdout.writableLength > 0
      ? new Promise<void>((resolve) => process.stdout.write('', () => resolve()))
      : undefined,
  );
  const timeLimit = new Promise<void>((resolve) => setTimeout(resolve, SHUTDOWN_TIMEOUT_MS));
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

async function main() {
  // Before the sign-in, so that a client that leaves during it ends the process too.
  process.on('SIGTERM', () => onSignal('SIGTERM'));
  process.on('SIGINT', () => onSignal('SIGINT'));
  process.stdout.on('error', (error: Error) => shutdown(`stdout failed: ${error.message}`));
  // Logging is best effort: a client that closed stderr must not turn a log line into a crash.
  process.stderr.on('error', () => undefined);
  const input = watchStdin();

  let client: GrimmoryClient;
  let readOnly: boolean;
  try {
    client = new GrimmoryClient();
    readOnly = parseReadOnly(process.env[READ_ONLY_ENV]);
  } catch (error) {
    if (error instanceof ConfigurationError) {
      logError(error.message);
      process.exit(1);
    }
    throw error;
  }

  const disabled = parseToolNames(process.env[DISABLE_TOOLS_ENV]);
  if (process.env[ENABLE_TOOLS_ENV]?.trim()) {
    logInfo(
      `${ENABLE_TOOLS_ENV} has no effect any more: every tool is on. Turn tools off by name with ` +
        `${DISABLE_TOOLS_ENV}, or all write tools with ${READ_ONLY_ENV}=true.`,
    );
  }

  const authResult = await client.authenticate();
  if (stopping) return;
  if (!authResult.success) {
    logError(authResult.error);
    process.exit(1);
  }

  const created = createGrimmoryServer(client, { readOnly, disabled });
  const { tools } = created;
  const unknown = [...disabled].filter((name) => !tools.registered.includes(name));
  if (unknown.length > 0) logInfo(`${DISABLE_TOOLS_ENV} ignores ${unknown.join(', ')}: there is no such tool.`);
  const active = tools.registered.length - tools.disabled.length;
  const by = [readOnly && READ_ONLY_ENV, disabled.size > 0 && DISABLE_TOOLS_ENV].filter(Boolean).join(' and ');
  logInfo(
    `${active} tools registered` +
      (tools.disabled.length ? `; ${tools.disabled.length} turned off by ${by}` : '') +
      `. Tested with Grimmory v${TESTED_GRIMMORY_VERSION}.`,
  );

  server = created.server;
  await server.connect(new StdioServerTransport(input, process.stdout));

  logInfo('Server connected and ready');
}

main().catch((error) => {
  logError(`Fatal error: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
